import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
import { chat, decideBatch } from '../server/chat.mjs'
import { noteWriteIntent } from '../server/chat-notes.mjs'
import { CodexError } from '../server/codex.mjs'
import { tx, one } from '../server/db.mjs'
import { manageWorkspaceDir } from '../server/workspaces.mjs'
import { manageNotes } from '../server/notes.mjs'

const request = '把XiLin下的学习目录全都整理并复制到笔记里。文件结构你重构一下。'
async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const root = await mkdtemp(join(tmpdir(), 'ss-study-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '学习/外语'), { recursive: true })
  const write = (path, text) => writeFile(join(root, '学习', path), text)
  const { item } = await tx(pool, (db) => manageWorkspaceDir(db, { op: 'add', label: 'XiLin', path: root }))
  const send = async (options = {}) => {
    let calls = 0
    const fail = async () => {
      calls++
      throw new CodexError('timeout', 'doubao')
    }
    const turn = await chat(pool, { text: request, ...options }, fail, undefined, fail)
    const { rows } = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [
      turn.id,
    ])
    assert.equal(calls, 0, (turn.error || turn.summary) + '，提案 ' + rows.length + ' 条')
    return { turn, rows }
  }
  const batch = (rows, decision = 'approve') => decideBatch(pool, { ids: rows.map((p) => p.id), decision })
  return { pool, root, write, item, send, batch }
}

test('目录复制在本机准备提案，即使豆包超时也不丢失原文', async (t) => {
  const { pool, root, write, send, batch } = await setup(t)
  await write('课表.md', '# 周一\n')
  await write('外语/阅读.md', '# 阅读\n')
  const { turn, rows } = await send()
  assert.equal(turn.status, 'ready', turn.error)
  assert.deepEqual(rows.map((p) => p.changes.markdown).sort(), ['# 周一\n', '# 阅读\n'])
  assert.deepEqual(rows.map((p) => p.changes.path).sort(), ['学习/学习计划/课表', '学习/外语/阅读'].sort())
  assert.equal((await pool.query('SELECT id FROM note_pages')).rowCount, 0)
  const options = { threadId: turn.threadId }
  assert.equal((await send(options)).rows.length, 0, '重复请求不应增加相同的待审批提案')
  await write('课表.md', '修改后的原文')
  await batch(rows)
  assert.equal(
    (await one(pool, "SELECT markdown FROM note_pages WHERE path='学习/学习计划/课表'")).markdown,
    '# 周一\n',
  )
  assert.equal(await readFile(join(root, '学习/课表.md'), 'utf8'), '修改后的原文')
  const fresh = await send(options)
  assert.equal(fresh.rows.length, 1)
  assert.equal(fresh.rows[0].changes.path, '学习/学习计划/课表 (2)')
  assert.match(fresh.turn.summary, /跳过 1 份/)
})

test('仅明确要求复制目录才提取范围，不把单个文件、问题、否定和附件扩大为目录', () => {
  for (const text of [
    '把学习文件夹里的所有文件复制到笔记库',
    '导入「学习」目录到笔记',
    '把本地的学习目录复制到笔记里',
  ]) {
    assert.equal(noteWriteIntent(text)?.directory?.folder, '学习', text)
  }
  assert.equal(noteWriteIntent('把XiLin目录下的学习文件夹的全部文件导入到笔记')?.directory?.mount, 'XiLin')
  assert.equal(noteWriteIntent('把「学习」文件夹复制到笔记库的「读书」')?.directory?.target, '读书')
  for (const text of [
    '把学习目录里的课表.md复制到笔记',
    '把《学习目录》复制到笔记',
    '请问如何复制学习目录到笔记？',
    '不要把学习目录复制到笔记里',
    '把学习目录翻译后复制到笔记',
    '把学习目录复制到笔记可以吗？',
    '只读分析，把学习目录复制到笔记',
    '提醒我把学习目录复制到笔记里',
    '把学习目录追加到笔记 [[笔记]]',
  ]) {
    assert.equal(noteWriteIntent(text)?.directory, undefined, text)
  }
  assert.equal(noteWriteIntent(request, true)?.directory, undefined)
})

test('批量私密提案跳过空白、敏感、超限、非法路径和库内同名项，挂载失效不能批准', async (t) => {
  const { pool, item, send, write, batch } = await setup(t)
  await write('阅读.md', '第一份')
  await write('阅读.txt', '第二份')
  await write('空.md', '\n')
  await write('标#题.md', '无效路径')
  await write('密文.md', '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----')
  await write('较大.md', 'z'.repeat(1024 * 1024 + 1))
  await write('插图.png', 'image')
  await tx(pool, (db) => manageNotes(db, { op: 'create', path: '学习/阅读', markdown: '已有' }))
  const { turn, rows } = await send({ text: '把学习目录复制到笔记里' })
  assert.equal(turn.status, 'ready', turn.error)
  assert.deepEqual(rows.map((p) => p.changes.path).sort(), ['学习/阅读 (2)', '学习/阅读 (3)'])
  assert.match(turn.summary, /排除 1 个/)
  assert.match(turn.summary, /跳过 4 份/)
  assert.doesNotMatch(JSON.stringify({ turn, rows }), /PRIVATE KEY|密文|标#题/)
  await tx(pool, (db) => manageWorkspaceDir(db, { op: 'delete', id: item.id }))
  await batch(rows)
  assert.equal((await pool.query('SELECT id FROM note_pages')).rowCount, 1)
})

test('整个目录一次提交和审批，跨过旧数量和总字节限制，不生成分页或重复项', async (t) => {
  const { pool, write, send, batch } = await setup(t)
  const content = '笔记'.repeat(4400)
  for (let i = 1; i <= 103; i++) await write(i + '.md', content + i)
  const { turn, rows } = await send()
  assert.equal(turn.status, 'ready', turn.error)
  assert.equal(rows.length, 103)
  assert.equal(turn.noteBatch, null)
  assert.doesNotMatch(turn.summary, /本批|下一批|剩余/)
  assert.equal(rows.at(-1).guards.noteSource.path, '学习/103.md')
  assert.equal(rows.at(-1).changes.markdown, content + 103)
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM note_pages')).n, 0)
  assert.equal((await send({ threadId: turn.threadId })).rows.length, 0)
  const result = await batch(rows)
  assert.equal(result.results.filter((r) => r.status === 'executed').length, 103)
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM note_pages WHERE NOT "agentAllowed"')).n, 103)
  assert.equal((await send({ threadId: turn.threadId })).rows.length, 0)
})

test('空白或无效文档不阻断其后的文件，原对话不能伪造续传', async (t) => {
  const { write, send } = await setup(t)
  for (let i = 1; i <= 81; i++) await write(i + '.md', '')
  await write('82.md', '最后一篇')
  const { turn, rows } = await send()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].changes.markdown, '最后一篇')
  assert.match(turn.summary, /跳过 81 份/)
  assert.equal(turn.noteBatch, null)
  const fake = await send({ threadId: turn.threadId, noteBatchFrom: turn.id })
  assert.equal(fake.turn.status, 'failed')
  assert.equal(fake.rows.length, 0)
})

test('大正文合计超过 2 MiB 也一次完成，工作助手也只使用本地原文，保留换行和 BOM', async (t) => {
  const { pool, write, send } = await setup(t)
  const text = '\ufeff\r\n' + '中'.repeat(270000) + '\r\n'
  for (let i = 1; i <= 3; i++) await write(i + '.md', text)
  const thread = await one(
    pool,
    `INSERT INTO chat_threads("agentMode") VALUES('work') RETURNING id,"agentEpoch"`,
  )
  const { turn, rows } = await send({ threadId: thread.id, agentMode: 'work', agentEpoch: thread.agentEpoch })
  assert.equal(rows.length, 3, turn.error)
  assert.ok(rows.every((p) => p.status === 'pending' && p.changes.markdown === text))
  assert.equal(turn.noteBatch, null)
})

test('旧版未处理完的目录可一次续完全部剩余项，校验目录变化并防止重复消费', async (t) => {
  const { pool, write, send, batch, root, item } = await setup(t)
  await write('1.md', '已处理')
  const { turn, rows } = await send()
  const paths = Array.from({ length: 91 }, (_, i) => '学习/' + (i + 1) + '.md')
  for (let i = 2; i <= 91; i++) await write(i + '.md', '第 ' + i + ' 份')
  const { agentEpoch, noteEpoch } = rows[0].guards
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([item.id, '学习', paths]))
    .digest('hex')
  await pool.query('UPDATE conversations SET "noteBatch"=$2 WHERE id=$1', [
    turn.id,
    { next: 1, total: 91, agentEpoch, noteEpoch, fingerprint },
  ])
  const next = { threadId: turn.threadId, noteBatchFrom: turn.id }
  assert.match((await send(next)).turn.error, /上一批/)
  await batch(rows, 'reject')
  await write('0.md', '目录有变')
  assert.match((await send(next)).turn.error, /文件列表已变化/)
  await rm(join(root, '学习/0.md'))
  const rest = await send(next)
  assert.equal(rest.rows.length, 90, rest.turn.error)
  assert.equal(rest.rows[0].guards.noteSource.path, '学习/2.md')
  assert.equal(rest.turn.noteBatch, null)
  assert.equal(
    (await one(pool, 'SELECT "noteBatch" FROM conversations WHERE id=$1', [turn.id])).noteBatch,
    null,
  )
  assert.equal((await send(next)).rows.length, 0)
})
