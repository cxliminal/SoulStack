import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { tx, migrate, one } from '../server/db.mjs'
import { manageNotes, getNote, libraryIndex, noteHistory, searchNotes, noteToTask } from '../server/notes.mjs'
async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const run = (body) => tx(pool, (db) => manageNotes(db, body))
  const create = async (path, markdown = '', props = {}) =>
    (await run({ op: 'create', path, markdown, ...props })).note
  const change = async (note, changes = {}, op = 'update') =>
    (await run({ op, id: note.id, version: note.version, ...changes })).note
  const index = () => tx(pool, (db) => libraryIndex(db), false)
  return { pool, run, create, change, index }
}
const conflict = (error) => error.status === 409
test('本机笔记独立存放，正文不塞进目录。保存支持断线重试，旧版本不能覆盖，历史可回退', async (t) => {
  const { pool, run, create, change, index } = await setup(t)
  const id = randomUUID()
  const a = await create('文档/原文', '初稿', { id })
  assert.equal((await create('文档/原文', '初稿', { id })).id, a.id)
  await assert.rejects(create('文档/原文', '不同', { id }), conflict)
  assert.equal(a.agentAllowed, true)
  const first = await index()
  assert.equal(first.pages.length, 1)
  assert.equal('markdown' in first.pages[0], false)
  const updated = await change(a, { markdown: '## 任务\n- [ ] 联系李老师\n#项目 #项目/本地' })
  assert.deepEqual(updated.tags, ['项目', '项目/本地'])
  assert.equal(updated.openTasks, 1)
  assert.equal((await change(a, { markdown: updated.markdown })).version, updated.version)
  await assert.rejects(change(a, { markdown: '我要覆盖' }), conflict)
  assert.notEqual(first.revision, (await index()).revision)
  const history = await noteHistory(pool, a.id)
  assert.equal(history[0].version, 1)
  assert.equal('markdown' in history[0], false)
  const restored = await change(updated, { historyVersion: 1 }, 'restoreVersion')
  assert.equal(restored.markdown, '初稿')
  assert.equal((await noteHistory(pool, id, updated.version)).markdown, updated.markdown)
  await migrate(pool)
  assert.equal((await getNote(pool, id)).markdown, restored.markdown)
})
test('重名和不安全路径被拒绝，改名更新双链和相对链接，跨目录移动与回收不误伤其他笔记', async (t) => {
  const { pool, create, change, index, run } = await setup(t)
  const target = await create('甲/计划', '正文')
  for (const name of ['甲/计划.md', '甲/计划']) await assert.rejects(create(name), conflict)
  for (const name of ['../外部', 'A/../B', '/根目录', 'A#项目', '空//白'])
    await assert.rejects(create(name), (e) => e.status === 400)
  const source = await create('甲/周会', '前文 [[计划#章节|排期]]\n[看](计划.md) `[[计划]]`')
  const untouched = await create('乙/计划', '另一份')
  const other = await create('乙/周会', '[[计划]]')
  const renamed = await change(target, { path: '归档/确定版' })
  assert.equal(
    (await getNote(pool, source.id)).markdown,
    '前文 [[归档/确定版#章节|排期]]\n[看](../归档/确定版.md) `[[计划]]`',
  )
  assert.equal((await getNote(pool, other.id)).version, other.version)
  await assert.rejects(change(source, { markdown: '丢失改名' }), conflict)
  const removed = await change(renamed, {}, 'trash')
  assert.ok(removed.deletedAt)
  assert.deepEqual(
    (await searchNotes(pool, '确定版')).map((row) => row.id),
    [source.id],
  )
  await assert.rejects(change(removed, { markdown: '回收时修改' }), conflict)
  const collision = await create('归档/确定版', '保留')
  await assert.rejects(change(removed, {}, 'restore'), conflict)
  const back = await change(removed, { path: '归档/确定版-恢复' }, 'restore')
  assert.equal(back.markdown, '正文')
  assert.equal((await getNote(pool, collision.id)).markdown, '保留')
  const folder = await index()
  await run({ op: 'moveFolder', from: '乙', to: '资料/乙组', revision: folder.revision })
  assert.equal((await getNote(pool, untouched.id)).path, '资料/乙组/计划')
  await assert.rejects(
    run({ op: 'moveFolder', from: '资料', to: '移动', revision: folder.revision }),
    conflict,
  )
})
test('本地全文检索可用别名、标签、正文；Agent 不读私密、凭据、注释和回收站，开关立即生效', async (t) => {
  const { pool, run, create, change, index } = await setup(t)
  const safe = await create(
    '研究/路线',
    '---\naliases: [计划 A]\ntags: [调研]\n---\n项目费用 3900 元\n%%仅我可见%%',
  )
  await create('私有资料', '项目费用 9000 元', { agentAllowed: false })
  await create('凭据', '项目费用\nAPI_KEY=demo_dummy_value_12345678')
  await change(await create('废弃', '项目费用'), {}, 'trash')
  assert.equal((await searchNotes(pool, '项目 费用')).length, 3)
  assert.equal((await searchNotes(pool, '"计划 A" #调研'))[0].id, safe.id)
  const visible = await searchNotes(pool, '项目 费用', { agent: true })
  assert.equal(visible.length, 1)
  assert.equal(visible[0].line, 5)
  assert.doesNotMatch(JSON.stringify(visible), /仅我可见|私有资料|9000|凭据/)
  assert.deepEqual(await searchNotes(pool, '仅我可见', { agent: true }), [])
  await run({ op: 'settings', revision: (await index()).revision, agentEnabled: false })
  assert.deepEqual(await searchNotes(pool, '费用', { agent: true }), [])
  assert.equal((await searchNotes(pool, '费用')).length, 3)
})
test('日记按北京时间每日复用，勾选项转成真实待办和回链，重试不多建', async (t) => {
  const { pool, run, create } = await setup(t)
  const daily = () => tx(pool, (db) => manageNotes(db, { op: 'daily' }, new Date('2026-12-31T16:05Z')))
  const [a, b] = await Promise.all([daily(), daily()])
  assert.equal(a.note.id, b.note.id)
  assert.equal(a.note.path, '日记/2027-01-01')
  const source = await create('访谈', '- [ ] 确认日期\n- [x] 整理原始资料')
  const request = { id: source.id, version: source.version, line: 1 }
  const convert = () => tx(pool, (db) => noteToTask(db, request))
  const [first, retry] = await Promise.all([convert(), convert()])
  assert.equal(first.taskId, retry.taskId)
  assert.equal((await one(pool, 'SELECT COUNT(*)::int n FROM tasks')).n, 1)
  assert.match((await getNote(pool, source.id)).markdown, /\[打开待办\]/)
  assert.match((await one(pool, 'SELECT description FROM tasks')).description, new RegExp(source.id))
  await assert.rejects(tx(pool, (db) => noteToTask(db, { ...request, line: 2, version: first.note.version })))
})

test('跨多批的常见词优先精确笔记标题，大小写、中文层级标签、全角和跨行短语均可查，修改后不会命中旧正文', async (t) => {
  const { pool, create, change } = await setup(t)
  const goal = await create('目录/ÉCOLE', '序言\n大家  一起\n读书 #主题/读书')
  await tx(pool, async (db) => {
    for (let i = 0; i < 125; i++)
      await manageNotes(db, { op: 'create', path: '样本' + i, markdown: '讨论 École #主题/参考' })
  })
  assert.equal((await searchNotes(pool, 'école #主题', { limit: 1 }))[0].id, goal.id)
  assert.equal((await searchNotes(pool, '"大家 一起 读书"'))[0].line, 2)
  await change(goal, { markdown: '进度 ＡＢＣ' })
  assert.deepEqual(await searchNotes(pool, '一起'), [])
  assert.equal((await searchNotes(pool, 'abc'))[0].id, goal.id)
  assert.equal((await searchNotes(pool, 'École', { limit: 2 })).length, 2)
  await assert.rejects(searchNotes(pool, '坏\0值'), (e) => e.status === 400)
})
test('以同名标题摘录时自动区分，重试幂等，始终默认私密', async (t) => {
  const { run, create, index } = await setup(t)
  await create('对话/摘录', '原稿')
  const body = { op: 'clip', id: randomUUID(), path: '对话/摘录', markdown: '引用' }
  const a = await run(body),
    b = await run(body)
  assert.equal(a.note.id, b.note.id)
  assert.equal(a.note.path, '对话/摘录 (2)')
  assert.equal(a.note.agentAllowed, false)
  assert.equal((await index()).pages.length, 2)
})
test('敏感内容触发后保持私密，清理凭据也不会自动重新开放。批量授权需核对目录版本，不跨回收站和受保护项', async (t) => {
  const { pool, run, create, change, index } = await setup(t)
  const secret = await create('应用配置', 'API_KEY=not_real_sample_secret_93457')
  assert.equal(secret.sensitive, true)
  assert.equal(secret.agentAllowed, false)
  const safe = await change(secret, { markdown: '接口说明' })
  assert.equal(safe.agentAllowed, false)
  const privatePage = await create('项目/导入', '资料文字', { agentAllowed: false })
  const other = await create('不在选择中', '其他资料', { agentAllowed: false })
  const grant = (revision, ids, agentAllowed = true) =>
    run({ op: 'batchAccess', revision, ids, agentAllowed })
  const before = await index()
  const risky = await change(other, { markdown: 'API_KEY=mock_sample_text_test_token_34567' })
  await assert.rejects(grant(before.revision, [privatePage.id]), conflict)
  const latest = await index()
  await assert.rejects(grant(latest.revision, [privatePage.id, risky.id]), conflict)
  assert.equal((await getNote(pool, privatePage.id)).agentAllowed, false)
  const changed = await grant(latest.revision, [privatePage.id, safe.id])
  assert.equal(changed.affected, 2)
  assert.equal((await getNote(pool, privatePage.id)).agentAllowed, true)
  assert.equal((await getNote(pool, risky.id)).agentAllowed, false)
  await grant((await index()).revision, [safe.id], false)
  assert.equal((await getNote(pool, safe.id)).agentAllowed, false)
  const removed = await change(await getNote(pool, privatePage.id), {}, 'trash')
  await assert.rejects(grant((await index()).revision, [removed.id]), conflict)
})
