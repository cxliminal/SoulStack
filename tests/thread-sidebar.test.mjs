import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { migrate, one, tx } from '../server/db.mjs'
import { manageThreadSidebar, threadSidebar } from '../server/thread-sidebar.mjs'
import { createThread, getThread, manageThread } from '../server/threads.mjs'

async function sidebar(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const change = (body) => tx(pool, (db) => manageThreadSidebar(db, body))
  const project = (title) => one(pool, 'INSERT INTO projects (title) VALUES ($1) RETURNING id', [title])
  return {
    pool,
    change,
    project,
    read: () => tx(pool, threadSidebar, false),
    token: async () => (await one(pool, 'SELECT token FROM workspace_revision WHERE singleton')).token,
    section: (title) => change({ op: 'createSection', title }),
    thread: (options) => tx(pool, (db) => createThread(db, options)),
    order: (kind, ids) => change({ op: 'order', kind, ids }),
    archive: (id, op = 'archive') => tx(pool, (db) => manageThread(db, id, { op })),
  }
}

test('分区与真实项目可独立调整，移动和置顶不改变会话权限、资料目录或活动时间', async (t) => {
  const { pool, change, project, read, token, section, thread } = await sidebar(t)
  assert.deepEqual(await read(), { sections: [], projectIds: [], threadIds: [] })
  const before = await token()
  const s = await section('   本月   重点  ')
  assert.equal(s.title, '本月 重点')
  assert.notEqual(await token(), before)
  const p = await project('复盘')
  const a = await thread({
    title: '周会',
    projectId: p.id,
    sectionId: s.id,
    agentMode: 'work',
    workspaceDirIds: [],
  })
  const b = await thread({ title: '下周日程' })
  assert.equal(a.sectionId, s.id)
  assert.equal(a.projectId, p.id)
  assert.deepEqual((await read()).projectIds, [p.id])
  await change({ op: 'addProject', id: p.id })
  assert.deepEqual((await read()).projectIds, [p.id])
  await pool.query(
    `UPDATE chat_threads SET "cliSessionId"='active', "cliSessions"='{"codex":"active"}' WHERE id=$1`,
    [a.id],
  )
  const old = await getThread(pool, a.id)
  await change({ op: 'place', ids: [a.id, b.id], pinned: true, projectId: p.id })
  const pinned = await getThread(pool, a.id)
  assert.ok(pinned.pinnedAt)
  assert.deepEqual({ ...pinned, pinnedAt: null }, old)
  assert.equal((await getThread(pool, b.id)).projectId, p.id)
  await change({ op: 'place', id: a.id, sectionId: null })
  assert.deepEqual(await getThread(pool, a.id), { ...pinned, sectionId: null })
  await change({ op: 'place', ids: [a.id], pinned: false })
  assert.deepEqual(await getThread(pool, a.id), { ...old, sectionId: null })
  await assert.rejects(change({ op: 'removeProject', id: p.id }), { status: 409 })
  await change({ op: 'place', ids: [a.id, b.id], projectId: null })
  await change({ op: 'removeProject', id: p.id })
  assert.deepEqual((await read()).projectIds, [])
  assert.equal((await one(pool, 'SELECT title FROM projects WHERE id=$1', [p.id])).title, '复盘')
})

test('分区删除仅解除对话关联，归档期间也生效，项目回收站和恢复保留原关联', async (t) => {
  const { pool, change, project, read, section, thread, archive } = await sidebar(t)
  const p = await project('新品上市')
  const s = await section('外部对接')
  const a = await thread({ title: '话术', projectId: p.id, sectionId: s.id })
  const b = await thread({ title: '投放', sectionId: s.id })
  await archive(a.id)
  await assert.rejects(change({ op: 'removeProject', id: p.id }), { status: 409, message: /归档.*恢复/ })
  await change({ op: 'removeSection', id: s.id })
  assert.equal((await getThread(pool, b.id)).sectionId, null)
  await pool.query('UPDATE projects SET "deletedAt"=now() WHERE id=$1', [p.id])
  assert.deepEqual((await read()).projectIds, [])
  await archive(a.id, 'restore')
  const restored = await getThread(pool, a.id)
  assert.equal(restored.projectId, p.id)
  assert.equal(restored.sectionId, null)
  await assert.rejects(change({ op: 'place', id: b.id, projectId: p.id }), { status: 404 })
  await assert.rejects(thread({ projectId: p.id }), { status: 404 })
  await pool.query('UPDATE projects SET "deletedAt"=NULL WHERE id=$1', [p.id])
  assert.deepEqual((await read()).projectIds, [p.id])
  await pool.query('DELETE FROM projects WHERE id=$1', [p.id])
  assert.deepEqual((await read()).projectIds, [])
  assert.equal((await getThread(pool, a.id)).projectId, null)
})

test('排序只重排选中位置，未展示或已归档的对话顺序不丢失，新分区和新加入的项目排在前面', async (t) => {
  const { pool, change, project, read, token, section, thread, order, archive } = await sidebar(t)
  const a = await section('一')
  const b = await section('二')
  await order('sections', [a.id, b.id])
  const c = await section('三')
  const renamed = await change({ op: 'renameSection', id: b.id, title: '  第二  ' })
  assert.deepEqual((await read()).sections, [c, a, { id: b.id, title: '第二' }])
  assert.equal(renamed.title, '第二')
  const p = await project('春')
  const q = await project('夏')
  const r = await project('秋')
  await change({ op: 'addProject', id: p.id })
  await change({ op: 'addProject', id: q.id })
  await order('projects', [p.id, q.id])
  const before = await token()
  await change({ op: 'addProject', id: r.id })
  assert.notEqual(await token(), before)
  assert.deepEqual((await read()).projectIds, [r.id, p.id, q.id])
  const one = await thread({ sectionId: a.id })
  const two = await thread({ sectionId: b.id })
  const three = await thread({ sectionId: a.id })
  const four = await thread()
  const init = [one.id, two.id, three.id, four.id]
  await order('threads', init)
  assert.deepEqual((await read()).threadIds, init)
  await archive(two.id)
  await order('threads', [three.id, one.id])
  assert.deepEqual((await read()).threadIds, [three.id, one.id, four.id])
  await archive(two.id, 'restore')
  const five = await thread()
  const ordered = await read()
  assert.deepEqual(ordered.threadIds, [three.id, two.id, one.id, four.id, five.id])
  await migrate(pool)
  assert.deepEqual(await read(), ordered)
})

test('拒绝空白或重复名称，无效及过期批量操作不会产生局部移动或创建侧栏项目', async (t) => {
  const { pool, change, project, read, section, thread, order, archive } = await sidebar(t)
  const a = await section('AI 研发')
  const b = await section('运营')
  await assert.rejects(section('  \t  '), { status: 400 })
  await assert.rejects(section('长'.repeat(61)), { status: 400 })
  await assert.rejects(section('ai  研发'), { status: 409 })
  await assert.rejects(change({ op: 'renameSection', id: b.id, title: a.title }), { status: 409 })
  await assert.rejects(change({ op: 'removeSection', id: randomUUID() }), { status: 404 })
  const p = await project('活动')
  const first = await thread()
  const second = await thread()
  await archive(second.id)
  const before = await read()
  await assert.rejects(thread({ projectId: p.id, sectionId: randomUUID() }), { status: 404 })
  await assert.rejects(change({ op: 'place', id: first.id, sectionId: 'bad' }), { status: 400 })
  await assert.rejects(change({ op: 'place', id: first.id }), { status: 400 })
  await assert.rejects(change({ op: 'place', id: first.id, ids: [second.id], pinned: true }), { status: 400 })
  await assert.rejects(change({ op: 'place', ids: [first.id, second.id], projectId: p.id }), { status: 409 })
  await assert.rejects(change({ op: 'place', id: first.id, pinned: 'false' }), { status: 400 })
  await assert.rejects(order('threads', [first.id, second.id]), { status: 409 })
  await assert.rejects(order('sections', [a.id, a.id]), { status: 400 })
  await assert.rejects(order('projects', [p.id]), { status: 409 })
  await assert.rejects(order('other', [p.id]), { status: 400 })
  assert.deepEqual(await read(), before)
  assert.deepEqual(await getThread(pool, first.id), first)
})
