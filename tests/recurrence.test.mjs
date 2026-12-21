import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { local, zone, migrate, one, tx } from '../server/db.mjs'
import { mutate, get, list } from '../server/store.mjs'
import { tick } from '../server/worker.mjs'
import { nextDate, validRule } from '../shared/recurrence.mjs'

const start = local().startOf('week').plus({ weeks: 2 })
const day = (n) => start.plus({ days: n }).toISODate()
const time = (n, h = 9) => start.plus({ days: n, hours: h }).toJSDate()
const scope = (task, repeatScope = 'once') => ({ repeatScope, seriesVersion: task.seriesVersion })
async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const write = async (item, op, changes = {}, extra = {}) =>
    (await tx(pool, (db) => mutate(db, { kind: 'task', ...item, op, changes, ...extra }))).record
  const add = (rule = 'weekly', changes = {}, extra) =>
    write(
      {},
      'create',
      { title: '统计展品', planDate: day(0), remindAt: day(0) + 'T09:00', repeatRule: rule, ...changes },
      extra,
    )
  const tasks = async () => (await list(pool, 'task')).toSorted((a, b) => a.seriesIndex - b.seriesIndex)
  const pending = async () =>
    (await pool.query('SELECT * FROM reminders WHERE status=\'pending\' ORDER BY "scheduledAt"')).rows
  const messages = []
  const run = (n, h) => tick(pool, async (m) => messages.push(m), time(n, h))
  return { pool, write, add, tasks, pending, run, messages }
}

test('每月按原日历日计算，闰年和短月不漂移，工作日跳过周末', () => {
  for (const [origin, base, expected] of [
    ['2027-01-31', '2027-01-31', '2027-02-28'],
    ['2027-01-31', '2027-02-28', '2027-03-31'],
    ['2028-01-31', '2028-01-31', '2028-02-29'],
    ['2028-01-31', '2028-02-29', '2028-03-31'],
    ['2028-12-30', '2028-12-30', '2029-01-30'],
  ])
    assert.equal(nextDate('monthly', origin, base), expected)
  assert.equal(nextDate('weekdays', day(0), day(4)), day(7))
  assert.equal(nextDate('weekly', day(0), day(1)), day(7))
  assert.equal(nextDate('daily', day(0), day(6)), day(7))
  for (const rule of [null, 'after:0', 'after:366', 'after:3.5', 'after:2e1', 'sometimes', 'constructor'])
    assert.equal(validRule(rule), false)
})

test('严格检查首次日期、重复规则和修改范围，普通待办可以转为重复待办', async (t) => {
  const { write, add, tasks } = await setup(t)
  await assert.rejects(add('daily', { planDate: null }), /计划日期/)
  await assert.rejects(add('weekdays', { planDate: day(6) }), /周一/)
  await assert.rejects(add('after:0'), /格式/)
  const plain = await write({}, 'create', { title: '浇水', planDate: day(0) })
  const first = await write(plain, 'update', { repeatRule: 'daily' })
  assert.equal(first.id, plain.id)
  assert.equal(first.seriesIndex, 1)
  await assert.rejects(write(first, 'update', { title: '覆盖' }), /整个系列/)
  await assert.rejects(write(first, 'cancel'), /整个系列/)
  await assert.rejects(write(first, 'update', { ...scope(first), repeatRule: 'monthly' }), /整个系列/)
  await assert.rejects(write(first, 'update', { ...scope(first), planDate: null }), /计划日期/)
  await assert.rejects(write(first, 'update', { ...scope(first, 'series'), status: 'completed' }), /当前待办/)
  assert.deepEqual(await tasks(), [first])
})

test('单次推迟、提前完成、并发点击不改变下次原定日期和提醒，附件只留本次', async (t) => {
  const { pool, write, add, tasks, pending } = await setup(t)
  const project = await write({ kind: 'project' }, 'create', { title: '纸船展' })
  const file = { path: '本次清单.txt', bytes: Buffer.from('123'), size: 3 }
  const task = await add(
    'weekly',
    { projectId: project.id, dueDate: day(2), priority: 'high', description: '清点数量' },
    { files: [file] },
  )
  const moved = await write(task, 'update', {
    ...scope(task),
    planDate: day(1),
    remindAt: day(1) + 'T21:00',
    title: '临时改名',
    dueDate: day(3),
  })
  const results = await Promise.allSettled([write(moved, 'complete'), write(moved, 'complete')])
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1)
  const [done, next] = await tasks()
  assert.equal(done.title, '临时改名')
  assert.ok(done.completedAt)
  assert.equal(done.occurrenceDate, day(0))
  assert.equal(next.title, task.title)
  assert.equal(next.planDate, day(7))
  assert.equal(next.dueDate, day(9))
  assert.equal(next.remindAt, day(7) + 'T09:00')
  assert.equal(next.description, task.description)
  assert.equal(next.priority, task.priority)
  assert.equal(next.projectId, project.id)
  assert.deepEqual(
    (await pending()).map((r) => r.id),
    [next.reminder.id],
  )
  assert.equal((await one(pool, 'SELECT actor FROM receipts WHERE "targetId"=$1', [next.id])).actor, 'system')
  assert.equal((await pool.query('SELECT * FROM task_uploads WHERE "taskId"=$1', [next.id])).rowCount, 0)
  assert.equal((await pool.query('SELECT * FROM task_uploads WHERE "taskId"=$1', [task.id])).rowCount, 1)
})

test('完成后隔三天按实际北京时间计算，未完成不会自动滚动，历史重新完成不重复生成', async (t) => {
  const { pool, write, add, tasks, run } = await setup(t)
  const task = await add('after:3', { remindAt: null })
  await run(50)
  assert.equal((await tasks()).length, 1)
  const done = await write(task, 'complete')
  await migrate(pool)
  const [first, next] = await tasks()
  assert.equal(next.planDate, DateTime.fromISO(done.completedAt, { zone }).plus({ days: 3 }).toISODate())
  assert.equal(next.remindAt, null)
  const reopened = await write(first, 'update', { status: 'active' })
  await write(reopened, 'complete')
  assert.equal((await tasks()).length, 2)
})

test('未完成时仍按固定计划继续，关页、重启和并发调度只生成投递一次，完成旧项不重复推进', async (t) => {
  const { pool, add, write, tasks, messages, run } = await setup(t)
  const task = await add()
  await run(0)
  await migrate(pool)
  await Promise.all([run(7), run(7)])
  assert.equal(messages.length, 2)
  const [first, next] = await tasks()
  assert.equal(first.status, 'active')
  assert.equal(next.reminder.status, 'sent')
  assert.equal(new Set(messages.map((m) => m.id)).size, 2)
  await write(task, 'complete')
  await run(7, 10)
  assert.equal((await tasks()).length, 2)
  assert.equal(messages.length, 2)
  await run(14, 11)
  assert.equal(messages.length, 3)
  assert.match(messages[2].body, /延迟补发/)
})

test('提前一天提醒会在下一次计划日前生成，停机超过 24 小时沿用错过规则', async (t) => {
  const { add, run, tasks, messages } = await setup(t)
  await add('weekly', { planDate: day(1) })
  await run(0)
  assert.equal((await tasks()).length, 1)
  await run(7, 9)
  const [, second] = await tasks()
  assert.equal(second.planDate, day(8))
  assert.equal(second.remindAt, day(7) + 'T09:00')
  assert.equal(messages.length, 2)
  assert.equal((await run(16, 10)).status, 'missed')
  assert.equal(messages.length, 2)
})

test('系列作用到当前和后续，旧版本冲突不覆盖另一期，取消整个系列后保留已完成的回执和时间', async (t) => {
  const { write, add, tasks, pending, run } = await setup(t)
  const done = await write(await add(), 'complete')
  await run(14, 0)
  const [, older, later] = await tasks()
  const changed = await write(later, 'update', { ...scope(later), description: '这一次说明' })
  await assert.rejects(write(older, 'update', { ...scope(older, 'series'), title: '过时标题' }), {
    status: 409,
  })
  const current = (await tasks())[1]
  const fresh = await write(current, 'update', {
    ...scope(current, 'series'),
    title: '新标题',
    planDate: day(8),
    remindAt: day(8) + 'T17:00',
    repeatRule: 'daily',
  })
  const [history, first, second] = await tasks()
  assert.equal(first.title, second.title)
  assert.equal(first.seriesAnchor, day(8))
  assert.equal(second.planDate, day(9))
  assert.equal(second.description, changed.description)
  assert.equal(second.remindAt, day(9) + 'T17:00')
  assert.equal(history.completedAt, done.completedAt)
  assert.equal(history.repeatRule, 'weekly')
  await write(fresh, 'cancel', scope(fresh, 'series'))
  await run(90)
  const all = await tasks()
  assert.deepEqual(
    all.map((x) => x.status),
    ['completed', 'cancelled', 'cancelled'],
  )
  assert.ok(all.every((x) => !x.seriesActive))
  assert.deepEqual(await pending(), [])
})

test('跳过和删除都只处理本次，恢复后不再次派生，停止重复保留当前待办', async (t) => {
  const { write, add, tasks, run, pending } = await setup(t)
  const first = await add()
  await write(first, 'cancel', scope(first))
  const second = (await tasks())[1]
  const deleted = await write(second, 'delete')
  const restored = await write(deleted, 'restore')
  assert.equal(restored.remindAt, second.remindAt)
  await write(restored, 'complete')
  const rows = await tasks()
  assert.equal(rows.length, 3)
  const third = rows.at(-1)
  const stopped = await write(third, 'update', { ...scope(third, 'series'), repeatRule: null })
  assert.equal(stopped.status, 'active')
  assert.equal(stopped.seriesActive, false)
  assert.equal((await pending()).length, 1)
  await write(stopped, 'complete')
  await run(60)
  assert.equal((await tasks()).length, 3)
  assert.deepEqual(await pending(), [])
})

test('生成下一期失败时，完成、原提醒、系列进度和回执在同一事务回滚', async (t) => {
  const { pool, add, write, tasks, pending } = await setup(t)
  const first = await add()
  await pool.query(`ALTER TABLE tasks ADD CONSTRAINT reject_next CHECK("seriesIndex" < 2)`)
  await assert.rejects(write(first, 'complete'), /reject_next/)
  const [unchanged] = await tasks()
  assert.equal(unchanged.seriesVersion, first.seriesVersion)
  assert.equal(unchanged.status, 'active')
  assert.equal((await pending())[0].id, first.reminder.id)
  assert.equal((await pool.query('SELECT id FROM receipts')).rowCount, 1)
})

test('批量调整提醒只算一次主动操作，随后分别改时才产生习惯建议', async (t) => {
  const { pool, add, tasks, run, write } = await setup(t)
  const { observationState } = await import('../server/observations.mjs')
  const read = () => observationState(pool, local().plus({ seconds: 1 }))
  await add('daily', { title: '读书' })
  await run(2, 0)
  const [first] = await tasks()
  await write(first, 'update', { ...scope(first, 'series'), remindAt: day(0) + 'T20:00' })
  assert.deepEqual(
    (await tasks()).map((r) => r.remindAt.slice(-5)),
    ['20:00', '20:00', '20:00'],
  )
  assert.deepEqual((await read()).pending, [])
  for (let i = 0; i < 3; i++) {
    const row = (await tasks())[i]
    await write(row, 'update', { ...scope(row), remindAt: day(i) + 'T19:30' })
  }
  const {
    pending: [pattern],
  } = await read()
  assert.equal(pattern.evidence.length, 3)
  assert.equal(pattern.time, '19:30')
})

test('修改整个系列的提醒后下次沿用新时刻，单次异常不会被同步到模板', async (t) => {
  const { add, write, tasks } = await setup(t)
  const initial = await add('weekly')
  const exception = await write(initial, 'update', { ...scope(initial), title: '临时清点' })
  const updated = await write(exception, 'update', {
    ...scope(exception, 'series'),
    remindAt: day(0) + 'T15:30',
  })
  await write(updated, 'complete')
  const [, next] = await tasks()
  assert.equal(next.title, initial.title)
  assert.equal(next.remindAt, day(7) + 'T15:30')
})

test('旧待办改成重复时不继承已经送达的提醒，不会提前成批生成下一期', async (t) => {
  const { pool, write, tasks, pending } = await setup(t)
  const task = await write({}, 'create', { title: '整理成片', planDate: day(0), remindAt: day(0) + 'T09:00' })
  await pool.query(
    `UPDATE reminders SET status='sent',"scheduledAt"=now()-interval '100 days',"sentAt"=now()-interval '100 days' WHERE id=$1`,
    [task.reminder.id],
  )
  const first = await write(task, 'update', { repeatRule: 'daily' })
  await tick(pool, async () => assert.fail('旧提醒不能再送达'))
  assert.equal((await tasks()).length, 1)
  await write(first, 'complete')
  assert.equal((await tasks())[1].remindAt, null)
  assert.equal((await pending()).length, 0)
})

test('重排系列不追发调整前的时刻，真实漏发仍由调度器补发', async (t) => {
  const { pool, add, write, tasks, pending } = await setup(t)
  const first = await add('daily', { remindAt: day(0) + 'T00:00' })
  const now = local()
  await write(first, 'update', { ...scope(first, 'series'), planDate: now.minus({ days: 1 }).toISODate() })
  const sent = []
  await tick(pool, async (m) => sent.push(m), local().toJSDate())
  const [, today] = await tasks()
  assert.equal(today.reminder.status, 'missed')
  assert.equal(sent.length, 0)
  // This midnight series needs tomorrow's occurrence today for the 23:45 lead.
  // Its original first reminder was independent of the plan date and stays put.
  const next = (await tasks())[2]
  assert.equal(next.planDate, now.plus({ days: 1 }).toISODate())
  assert.deepEqual((await pending()).map((r) => r.id), [next.reminder.id, first.reminder.id])
})

test('系列顺延时保留另一期单独改过的计划日与提醒', async (t) => {
  const { add, write, run, tasks } = await setup(t)
  await add('daily')
  await run(1, 0)
  const later = (await tasks())[1]
  const special = await write(later, 'update', {
    ...scope(later),
    planDate: day(5),
    remindAt: day(5) + 'T18:00',
  })
  const first = (await tasks())[0]
  await write(first, 'update', { ...scope(first, 'series'), repeatRule: 'weekly' })
  const [, result] = await tasks()
  assert.equal(result.occurrenceDate, day(7))
  assert.equal(result.planDate, special.planDate)
  assert.equal(result.reminder.id, special.reminder.id)
})

test('一条异常系列不会阻塞同一次调度中的其他系列', async (t) => {
  const { pool, add, run, tasks } = await setup(t)
  const first = await add('daily', { title: '异常系列', remindAt: null })
  await add('daily', { title: '正常系列', remindAt: null })
  await pool.query(
    `ALTER TABLE tasks ADD CONSTRAINT reject_one CHECK (title <> '异常系列' OR "seriesIndex" = 1)`,
  )
  const log = t.mock.method(console, 'error', () => {})
  await run(1)
  assert.equal(log.mock.callCount(), 1)
  assert.equal(log.mock.calls[0].arguments[1], first.seriesId)
  assert.deepEqual(
    (await tasks()).filter((x) => x.seriesIndex === 2).map((x) => x.title),
    ['正常系列'],
  )
  await pool.query('ALTER TABLE tasks DROP CONSTRAINT reject_one')
  await run(1)
  assert.equal((await tasks()).length, 4)
})

test('重复待办继承标签、预估和指定通道，单次例外不污染模板，整系列改动对后续生效', async (t) => {
  const { add, write, tasks, run, messages } = await setup(t)
  const first = await add('weekly', {
    tags: ['周会', '复盘'],
    estimateMinutes: 45,
    notifyChannelIds: ['macos-native'],
  })
  const exception = await write(first, 'update', {
    ...scope(first), tags: ['特例'], estimateMinutes: 90, notifyChannelIds: null,
  })
  await write(exception, 'complete')
  const [, second] = await tasks()
  assert.deepEqual(second.tags, first.tags)
  assert.equal(second.estimateMinutes, 45)
  assert.deepEqual(second.notifyChannelIds, ['macos-native'])
  await run(7)
  assert.deepEqual(messages[0].channelIds, ['macos-native'])
  const adjusted = await write(second, 'update', {
    ...scope(second, 'series'), tags: ['例会'], estimateMinutes: 30, notifyChannelIds: null,
  })
  await write(adjusted, 'complete')
  const [, , third] = await tasks()
  assert.deepEqual(third.tags, ['例会'])
  assert.equal(third.estimateMinutes, 30)
  assert.equal(third.notifyChannelIds, null)
})

test('列表、右键与详情快捷操作限定本期，保留整个系列的显式选择及版本保护', async () => {
  const { scopeTaskEdit } = await import('../shared/recurrence.mjs')
  const task = { kind: 'task', seriesId: 's', seriesActive: true, status: 'active', seriesVersion: 5 }
  assert.deepEqual(scopeTaskEdit(task, 'update', { priority: 'low' }), {
    priority: 'low', repeatScope: 'once', seriesVersion: 5,
  })
  assert.deepEqual(scopeTaskEdit(task, 'cancel', {}), { repeatScope: 'once', seriesVersion: 5 })
  const edits = { title: '周末', repeatScope: 'series', seriesVersion: 3 }
  assert.deepEqual(scopeTaskEdit(task, 'update', edits), edits)
  assert.deepEqual(scopeTaskEdit(task, 'update', { repeatRule: 'daily', repeatScope: 'series' }), {
    repeatRule: 'daily', repeatScope: 'series', seriesVersion: 5,
  })
  for (const op of ['complete', 'delete', 'restore', 'create']) {
    assert.deepEqual(scopeTaskEdit(task, op, {}), {})
  }
  for (const item of [{ ...task, seriesActive: false }, { ...task, status: 'completed' }, { kind: 'project' }]) {
    assert.deepEqual(scopeTaskEdit(item, 'update', { status: 'active' }), { status: 'active' })
  }
})
