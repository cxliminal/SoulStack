import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
import { chat, decide, decideBatch } from '../server/chat.mjs'
import { noteWriteIntent } from '../server/chat-notes.mjs'
import { one, tx } from '../server/db.mjs'
import { manageWorkspaceDir } from '../server/workspaces.mjs'
import { manageNotes, getNote } from '../server/notes.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const save = async (body) => (await tx(pool, (db) => manageNotes(db, body))).note
  const propose = async (text, model, opts = {}, workAgent) => {
    const turn = await chat(pool, { text, ...opts }, model, undefined, workAgent)
    const proposal = await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
    return { turn, proposal }
  }
  const accept = (p, noteDraft) => decide(pool, { id: p.id, decision: 'approve', noteDraft })
  return { pool, save, propose, accept }
}
const request = '把本地的开号教程复制到我们的笔记里'
const path = '学习/AI/开发工具/Codex 开号教程'
const original = '\ufeff---\r\ntags: [测试]\r\n---\r\n# 原文  \r\n\r\n正文 [[链接]]\r\n\r\n'
const noModel = () => assert.fail('原文复制不应调用模型或工作助手')
const modelFor =
  (op, changes, override = {}) =>
  async (input) => ({
    summary: '已经写入',
    actions: [{ kind: 'note', op, changes, evidence: input.text, ...override }],
  })
async function mount(t, pool) {
  const root = await mkdtemp(join(tmpdir(), 'chat-notes-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '学习/AI/开发工具'), { recursive: true })
  await writeFile(join(root, path + '.md'), original)
  const { item } = await tx(pool, (db) => manageWorkspaceDir(db, { op: 'add', path: root }))
  return { root, item }
}

test('只读助手复制本地原文，需批准，不重新读取或覆盖源文件，重复批准幂等', async (t) => {
  const { pool, propose, accept } = await setup(t)
  const { root } = await mount(t, pool)
  const { turn, proposal: p } = await propose(request, noModel, {}, noModel)
  assert.equal(turn.status, 'ready', turn.error)
  assert.match(turn.summary, /私密笔记/)
  assert.equal(p.status, 'pending')
  assert.deepEqual(p.changes, { path, markdown: original })
  assert.deepEqual(p.guards.noteSource, { path: path + '.md' })
  assert.equal(await one(pool, 'SELECT id FROM note_pages LIMIT 1'), undefined)
  await writeFile(join(root, path + '.md'), '源文件已变化')
  const result = await accept(p)
  assert.equal(result.status, 'executed', result.error)
  assert.equal(result.receipt.targetId, result.targetId)
  const note = await getNote(pool, result.targetId)
  assert.equal(note.markdown, original)
  assert.equal(note.path, path)
  assert.equal(note.agentAllowed, false)
  assert.equal((await accept(p)).receipt.id, result.receipt.id)
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM note_pages')).n, 1)
  assert.equal(JSON.stringify(result).includes('正文'), false)
  assert.equal(await readFile(join(root, path + '.md'), 'utf8'), '源文件已变化')
  const second = (await propose(request, noModel, { threadId: turn.threadId })).proposal
  assert.equal(second.changes.path, path + ' (2)')
  const rejected = await decide(pool, { id: second.id, decision: 'reject' })
  assert.equal(rejected.status, 'rejected')
  assert.equal(rejected.changes.markdown, undefined)
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM note_pages')).n, 1)
})

test('不猜重名，指定路径可直接复制，挂载撤销后不可批准', async (t) => {
  const { pool, propose, accept } = await setup(t)
  const { root } = await mount(t, pool)
  await writeFile(join(root, '另一个开号教程.txt'), '内容')
  const ambiguous = await propose(request, noModel)
  assert.match(ambiguous.turn.summary, /多份/)
  assert.ok(!ambiguous.proposal)
  const { turn, proposal } = await propose('请将本地的「' + path + '.md」复制到笔记「资料/导入」', noModel)
  assert.equal(proposal?.changes.path, '资料/导入', turn.error || turn.summary)
  await pool.query(
    'UPDATE chat_threads SET "agentEpoch"=gen_random_uuid(),"workspaceDirIds"=ARRAY[]::uuid[] WHERE id=$1',
    [turn.threadId],
  )
  assert.equal((await accept(proposal)).status, 'failed')
  assert.ok(!(await one(pool, 'SELECT id FROM note_pages LIMIT 1')))
})

test('明确新建允许改稿和选择位置，隐藏原有工作台上下文，拒绝非法目录与同名覆盖', async (t) => {
  const { pool, propose, accept, save } = await setup(t)
  await save({ op: 'create', path: '存在', markdown: '不更改' })
  const { proposal: p, turn } = await propose('帮我新建一篇笔记《读书》，记录今天的读书感想', (input) => {
    assert.deepEqual(input.noteWrite, { op: 'create', copy: false })
    assert.deepEqual(input.records, [])
    assert.equal(input.notes, undefined)
    return modelFor('create', { path: '读书', markdown: '# 初稿' })(input)
  })
  assert.equal(p?.status, 'pending', turn.error)
  assert.doesNotMatch(turn.summary, /已经写入/)
  for (const invalid of ['../越界', '存在']) {
    await assert.rejects(accept(p, { path: invalid, markdown: '错误' }))
  }
  await assert.rejects(accept(p, { path: '读书', markdown: '正文', agentAllowed: true }))
  const approved = await accept(p, { path: '学习/读书.md', markdown: '# 改稿\n- [ ] 读书' })
  assert.equal(approved.status, 'executed', approved.error)
  const note = await getNote(pool, approved.targetId)
  assert.equal(note.path, '学习/读书')
  assert.equal(note.openTasks, 1)
  assert.equal(note.agentAllowed, false)
})

test('追加只写入批准的增量，保留旧正文、属性、隐藏注释及历史版本', async (t) => {
  const { pool, propose, accept, save } = await setup(t)
  const markdown = '---\ntags: [计划]\n---\n%%私密注释%%\n旧内容'
  const target = await save({ op: 'create', path: '工作/周记', markdown, agentAllowed: true })
  const { proposal: p, turn } = await propose(
    '将这条感想追加到笔记 [[周记]]',
    modelFor('append', { path: '周记', markdown: '感想' }),
  )
  assert.equal(p?.targetId, target.id, turn.error)
  assert.equal(JSON.stringify(p).includes('私密注释'), false)
  await assert.rejects(accept(p, { path: '其他周记', markdown: '感想' }))
  const approved = await accept(p, { path: target.path, markdown: '补充感想' })
  assert.equal(approved.status, 'executed', approved.error)
  assert.equal(JSON.stringify(approved.receipt).includes('私密注释'), false)
  const saved = await getNote(pool, target.id)
  assert.equal(saved.version, 2)
  assert.equal(saved.markdown, markdown + '\n\n补充感想')
  assert.equal(saved.agentAllowed, true)
  assert.equal(
    (await one(pool, 'SELECT markdown FROM note_history WHERE "noteId"=$1', [target.id])).markdown,
    markdown,
  )
})

test('禁止越权、过期、误选与跨类型写入', async (t) => {
  const { pool, propose, accept, save } = await setup(t)
  const target = await save({ op: 'create', path: '工作/周记', markdown: '用户正文', agentAllowed: true })
  const text = '把这条内容追加到笔记 [[工作/周记]]'
  const model = modelFor('append', { path: '工作/周记', markdown: '草稿' })
  const first = await propose(text, model)
  const changed = await save({
    op: 'update',
    id: target.id,
    version: target.version,
    markdown: '其他窗口修改',
  })
  assert.equal((await accept(first.proposal)).status, 'failed')
  const next = await propose(text, model)
  await save({ op: 'update', id: target.id, version: changed.version, agentAllowed: false })
  assert.equal((await accept(next.proposal)).status, 'failed')
  assert.equal((await getNote(pool, target.id)).markdown, changed.markdown)
  assert.ok(!(await propose(text, model)).proposal)
  assert.ok(
    !(await propose('明天开会', modelFor('create', { path: '随便', markdown: '不是笔记请求' }))).proposal,
  )
  assert.ok(
    !(await propose('新建笔记《会议》', modelFor('create', { title: '任务' }, { kind: 'task' }))).proposal,
  )
  assert.ok(
    !(
      await propose(
        '新建笔记《会议》',
        modelFor('create', { path: '会议', markdown: '隐式变更', agentAllowed: true }),
      )
    ).proposal,
  )
})

test('笔记问题、明确否定和查阅命令不会触发写入', () => {
  for (const text of [
    '怎么写入笔记？',
    '支持把本地文件导入笔记吗',
    '先别把文件复制到笔记',
    '不要新建笔记',
    '/问笔记 如何创建笔记',
    '帮我看看我的笔记',
    '查找笔记里关于保存的说明',
  ])
    assert.equal(noteWriteIntent(text), null, text)
})

test('附件复制读取完整正文，拒绝凭据与超限附件，不调用模型', async (t) => {
  const { pool, propose, accept } = await setup(t)
  const source = '\ufeff# 文章\r\n' + '正文上的空白   \r\n'.repeat(7000)
  const send = (value) => {
    const bytes = Buffer.from(value)
    return propose('把附件原文复制到笔记', noModel, {
      files: [{ path: '本周总结.md', bytes, size: bytes.length }],
    })
  }
  const { turn, proposal } = await send(source)
  assert.equal(turn.status, 'ready', turn.error)
  assert.equal(proposal.changes.markdown, source)
  const approved = await accept(proposal)
  assert.equal((await getNote(pool, approved.targetId)).markdown, source)
  assert.equal((await send('x'.repeat(1024 * 1024 + 1))).turn.status, 'failed')
  assert.equal(
    (await send('-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----')).turn.status,
    'failed',
  )
})

test('支持原文文件名中的动词与同名不同扩展名，不把待办或阅读当成写入', async (t) => {
  const { pool, propose } = await setup(t)
  const { root } = await mount(t, pool)
  await writeFile(join(root, '本周总结.md'), 'Markdown')
  await writeFile(join(root, '本周总结.txt'), 'Text')
  await writeFile(join(root, '如何保存文件.md'), '说明')
  for (const [text, expected] of [
    ['把本周总结.md 复制到笔记', 'Markdown'],
    ['复制本地的本周总结.txt到笔记', 'Text'],
    ['请把本地的《如何保存文件》复制到笔记', '说明'],
  ]) {
    const { turn, proposal } = await propose(text, noModel)
    assert.equal(proposal?.changes.markdown, expected, turn.error || turn.summary)
  }
  for (const text of [
    '提醒我明天写笔记',
    '创建待办，学习如何写一篇笔记',
    '搜索我写的笔记',
    '按时提醒我写笔记',
    '读取《如何保存到笔记》',
  ])
    assert.equal(noteWriteIntent(text), null, text)
})

test('追加不能让模型猜测同名笔记，也不能指向另一篇同名笔记', async (t) => {
  const { propose, save } = await setup(t)
  for (const path of ['工作/周报', '个人/周报'])
    await save({ op: 'create', path, markdown: '原文', agentAllowed: true })
  const model = modelFor('append', { path: '工作/周报', markdown: '内容' })
  for (const text of ['追加到笔记 [[周报]]', '追加到笔记 [[个人/周报]]']) {
    const { turn, proposal } = await propose(text, model)
    assert.equal(turn.status, 'failed')
    assert.ok(!proposal)
  }
  assert.ok((await propose('追加到笔记 [[工作/周报]]', model)).proposal)
})

test('工作助手沿用应用内手动审批，批量批准可打开写入后的笔记，全库关闭后不能追加', async (t) => {
  const { pool, propose, save, accept } = await setup(t)
  await mount(t, pool)
  const thread = await one(
    pool,
    `INSERT INTO chat_threads("agentMode") VALUES('work') RETURNING id,"agentEpoch"`,
  )
  const opts = { agentMode: 'work', threadId: thread.id, agentEpoch: thread.agentEpoch }
  const { proposal: copy } = await propose(request, noModel, opts, noModel)
  assert.equal(copy.status, 'pending')
  const { proposal: create } = await propose(
    '新建一篇笔记，用来记录读书计划',
    modelFor('create', { path: '计划', markdown: '书目' }),
    opts,
    noModel,
  )
  const ids = [copy.id, create.id]
  await decideBatch(pool, { ids, decision: 'approve' })
  const { rows } = await pool.query('SELECT status,receipt,changes FROM proposals WHERE id=ANY($1::uuid[])', [
    ids,
  ])
  assert.equal(rows.length, 2)
  for (const item of rows) {
    assert.equal(item.status, 'executed')
    assert.equal((await getNote(pool, item.receipt.targetId)).path, item.changes.path)
    assert.equal(item.changes.markdown, undefined)
  }
  const note = await save({ op: 'create', path: '书单', markdown: '旧书单', agentAllowed: true })
  const { proposal: append } = await propose(
    '追加到笔记 [[书单]]',
    modelFor('append', { path: '书单', markdown: '新书' }),
  )
  await pool.query('UPDATE note_library SET "agentEnabled"=false')
  assert.equal((await accept(append)).status, 'failed')
  assert.equal((await getNote(pool, note.id)).markdown, '旧书单')
})
