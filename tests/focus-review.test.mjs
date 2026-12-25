import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { createBackup, restoreBackup } from '../server/backup.mjs'
import { tx, one, migrate } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { exportReadable } from '../server/readable-export.mjs'
import { startFocus, controlFocus, focusState } from '../server/focus.mjs'
import { taskDetails } from '../server/task-details.mjs'
import { computePlanSummary } from '../shared/learning.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  const app = appFor(pool)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await app.locals.closeAgents?.()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
    await close()
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  const record = async (kind, changes) =>
    (await tx(pool, (db) => mutate(db, { kind, op: 'create', changes }))).record
  const begin = async (links = {}) =>
    tx(pool, (db) => startFocus(db, { mode: 'stopwatch', ...links }, new Date('2027-01-03T15:45:00Z')))
  const end = async (s, seconds = 1500, action = 'finish') =>
    tx(pool, (db) =>
      controlFocus(
        db,
        { id: s.id, version: s.version, action },
        new Date(Date.parse(s.startedAt) + seconds * 1000),
      ),
    )
  const review = async (id, code = 200) => {
    const response = await fetch(base + 'focus/review/' + id)
    assert.equal(response.status, code)
    return (await response.json()).review
  }
  const save = async (payload, code = 200, file) => {
    const headers = { 'X-Soul-Stack': 'local' }
    let body
    if (file) {
      body = new FormData()
      body.append('payload', JSON.stringify({ ...payload, paths: ['资料/小结.txt'] }))
      body.append('files', new Blob([file]), 'part-0')
    } else {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(payload)
    }
    const response = await fetch(base + 'focus/review', { method: 'POST', headers, body })
    const result = await response.json()
    assert.equal(response.status, code, JSON.stringify(result))
    return result
  }
  return { base, pool, begin, end, record, review, save }
}

test('普通待办自动保留项目和计时，不默认关联学习；单独复盘可回看、修改、随导出保留', async (t) => {
  const { pool, begin, end, record, review, save, base } = await setup(t)
  await record('learningPlan', { title: '无关学习计划' })
  const project = await record('project', { title: '路演' })
  const task = await record('task', { title: 'PPT 美化', projectId: project.id })
  const s = await begin({ taskId: task.id })
  assert.equal(s.projectId, project.id)
  await save({ id: s.id, title: task.title, version: 0 }, 409)
  await end(s)
  assert.equal(await review(s.id), null)
  const result = await save(
    {
      id: s.id,
      version: 0,
      title: task.title,
      evidenceText: '做完前三页',
      reflection: '沉浸',
      nextStep: '动效',
    },
    200,
    '文件内容',
  )
  assert.equal(result.entryId, null)
  const { review: r } = result
  assert.equal(r.version, 1)
  assert.equal(r.nextStep, '动效')
  assert.equal(await (await fetch(base + 'attachments/' + r.attachments[0].id)).text(), '文件内容')
  assert.deepEqual(await review(s.id), r)
  await save({ id: s.id, title: '过期窗口', version: 0 }, 409)
  const other = await record('task', { title: '其他待办' })
  await save({ id: s.id, title: '错配', version: 1, taskId: other.id }, 409)
  await save({ id: s.id, title: '无关附件', version: 1, removeAttachmentIds: [randomUUID()] }, 409)
  await save({ id: s.id, title: '不安全链接', version: 1, evidenceUrl: 'javascript:noop()' }, 400)
  await save({ id: s.id, title: '无计划', version: 1, syncLearning: true }, 409)
  await migrate(pool)
  const {
    recent: [row],
  } = await focusState(pool)
  assert.equal(row.reviewTitle, task.title)
  assert.equal(row.reviewVersion, 1)
  assert.equal(row.reflection, undefined)
  assert.equal(row.planId, null)
  assert.equal(row.taskId, task.id)
  assert.equal((await taskDetails(pool, task.id)).totalFocusSeconds, 1500)
  assert.equal((await one(pool, 'SELECT status FROM tasks WHERE id=$1', [task.id])).status, 'active')
  assert.equal(await one(pool, 'SELECT id FROM learning_entries LIMIT 1'), undefined)
  const data = JSON.parse((await exportReadable(pool, 'json')).body)
  assert.equal(data.focusSessions[0].review.nextStep, '动效')
  assert.equal(data.attachmentsMeta[0].id, r.attachments[0].id)
  assert.match((await exportReadable(pool, 'markdown')).body, /做完前三页/)
  const changed = await save({
    id: s.id,
    version: 1,
    title: '修改复盘',
    removeAttachmentIds: [r.attachments[0].id],
  })
  assert.equal(changed.review.version, 2)
  assert.equal(changed.review.attachments.length, 0)
  assert.equal((await fetch(base + 'attachments/' + r.attachments[0].id)).status, 404)
})

test('自由专注与项目专注可独立复盘或补挂待办，已删除来源不阻断保存，取消计时不可写', async (t) => {
  const { pool, begin, end, record, save, review } = await setup(t)
  const project = await record('project', { title: '工作' })
  const other = await record('project', { title: '无关项目' })
  const task = await record('task', { title: '设计评审', projectId: project.id })
  await assert.rejects(begin({ projectId: other.id, taskId: task.id }), { status: 409 })
  const free = await end(await begin(), 23)
  await save({ id: free.id, version: 0, title: '构思' })
  await save({ id: free.id, version: 1, title: '构思', taskId: task.id })
  const row = await one(pool, 'SELECT * FROM focus_sessions WHERE id=$1', [free.id])
  assert.equal(row.projectId, project.id)
  assert.equal(row.taskId, task.id)
  assert.equal(row.elapsedSeconds, 23)
  const projectSession = await end(await begin({ projectId: other.id }))
  await save({ id: projectSession.id, version: 0, title: '产品计划', taskId: task.id }, 409)
  await save({ id: projectSession.id, version: 0, title: '产品计划' })
  await pool.query('UPDATE tasks SET "deletedAt"=now() WHERE id=$1', [task.id])
  await save({ id: free.id, title: '补充', version: 2, taskId: task.id })
  const cancelled = await end(await begin(), 40, 'abandon')
  await save({ id: cancelled.id, title: '已取消', version: 0 }, 409)
  await review(randomUUID(), 404)
})

test('学习专注可只存专注复盘，另存学习记录保留原件，时长和复制操作不会重复', async (t) => {
  const { pool, begin, end, record, save, base } = await setup(t)
  const plan = await record('learningPlan', { title: '英语' })
  const stage = await record('learningStage', { title: '阅读', planId: plan.id })
  const task = await record('task', { title: '第二章', learningStageId: stage.id })
  const other = await record('learningPlan', { title: '日语' })
  await assert.rejects(begin({ taskId: task.id, planId: other.id }), { status: 409 })
  const s = await end(await begin({ taskId: task.id }))
  assert.equal(s.planId, plan.id)
  assert.equal(s.stageId, stage.id)
  const first = await save({ id: s.id, version: 0, title: '阅读进展' }, 200, '我的资料')
  assert.equal(first.entryId, null)
  const snapshot = { id: s.id, version: 1, title: '完成阅读', syncLearning: true }
  const second = await save(snapshot)
  await save(snapshot, 409)
  await save({ ...snapshot, version: 2 }, 409)
  const attachment = first.review.attachments[0].id
  await save({ id: s.id, version: 2, title: '修订', removeAttachmentIds: [attachment] })
  const entries = (await pool.query('SELECT * FROM learning_entries')).rows
  assert.equal(entries.length, 1)
  assert.equal(entries[0].id, second.entryId)
  const { after } = await one(pool, 'SELECT after FROM receipts WHERE "targetId"=$1 AND op=\'create\'', [
    second.entryId,
  ])
  assert.equal(after.attachments[0].id, attachment)
  assert.equal(entries[0].title, '完成阅读')
  assert.equal(entries[0].stageId, stage.id)
  assert.equal(entries[0].taskId, task.id)
  assert.equal(entries[0].durationMinutes, 25)
  assert.equal(entries[0].studiedOn, '2027-01-04')
  assert.equal(await (await fetch(base + 'attachments/' + attachment)).text(), '我的资料')
  const { recent } = await focusState(pool)
  assert.equal(recent[0].loggedEntryId, second.entryId)
  assert.equal(computePlanSummary(plan, [stage], [task], entries, recent, '2027-01-04').totalMinutes, 25)
})

test('恢复工作区时保留独立专注复盘及附件，旧窗口不能误覆盖', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ss-focus-review-backup-'))
  for (const key of ['SOULSTACK_BACKUP_DIR', 'SOULSTACK_MEETING_AUDIO_DIR']) {
    const previous = process.env[key]
    process.env[key] = join(dir, key)
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { pool, base, begin, end, save, review } = await setup(t)
  const { id } = await end(await begin())
  const { review: prior } = await save(
    { id, version: 0, title: '设计小结', nextStep: '校对图纸' },
    200,
    '备份原件',
  )
  const backup = await createBackup(pool, { trigger: 'manual' })
  const { review: recent } = await save({
    id,
    version: prior.version,
    title: '新内容',
    removeAttachmentIds: [prior.attachments[0].id],
  })
  await restoreBackup(pool, backup.id, { confirmFilename: backup.filename })
  const restored = await review(id)
  assert.equal(restored.title, prior.title)
  assert.equal(restored.nextStep, prior.nextStep)
  assert.equal(await (await fetch(base + 'attachments/' + restored.attachments[0].id)).text(), '备份原件')
  assert.ok(restored.version > recent.version)
  await save({ id, version: recent.version, title: '过期更改' }, 409)
})

test('迁移回填历史项目一次，重新分配待办不会篡改历史；较早会话补记可更新摘要与缓存', async (t) => {
  const { pool, base, record, begin, end, save } = await setup(t)
  const a = await record('project', { title: '原项目' })
  const b = await record('project', { title: '新项目' })
  const task = await record('task', { title: '绘图', projectId: a.id })
  const s = await end(await begin({ taskId: task.id }))
  await pool.query('ALTER TABLE focus_sessions DROP COLUMN "projectId"')
  await migrate(pool)
  await pool.query('UPDATE tasks SET "projectId"=$1 WHERE id=$2', [b.id, task.id])
  await migrate(pool)
  await pool.query(`INSERT INTO focus_sessions(mode,status,"startedAt","endedAt")
   SELECT 'stopwatch','completed','2028-01-03','2028-01-04' FROM generate_series(1,41)`)
  const first = await fetch(base + 'state')
  const tag = first.headers.get('etag')
  const row = (await first.json()).focus.older.find((v) => v.id === s.id)
  assert.equal(row.projectId, a.id)
  assert.equal(row.reviewVersion, 0)
  const body = { id: s.id, title: '历史补记', version: 0 }
  const requests = await Promise.all(
    ['窗口 A', '窗口 B'].map((reflection) =>
      fetch(base + 'focus/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: JSON.stringify({ ...body, reflection }),
      }),
    ),
  )
  assert.deepEqual(requests.map((r) => r.status).sort(), [200, 409])
  const changed = await fetch(base + 'state', { headers: { 'If-None-Match': tag } })
  assert.equal(changed.status, 200)
  const old = (await changed.json()).focus.older.find((v) => v.id === s.id)
  assert.equal(old.reviewTitle, '历史补记')
  assert.equal(old.reviewVersion, 1)
  assert.equal(old.projectId, a.id)
  assert.equal(old.reflection, undefined)
  await save({ id: s.id, version: 1, title: '试图篡改', projectId: b.id }, 409)
})
