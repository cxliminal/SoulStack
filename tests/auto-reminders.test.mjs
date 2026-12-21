import test from 'node:test'
import assert from 'node:assert/strict'
import { autoReminderPlan } from '../shared/auto-reminders.mjs'
import { local, tx } from '../server/db.mjs'
import { generateRecurringTasks, get, list, mutate } from '../server/store.mjs'
import { tick } from '../server/worker.mjs'
import { fixture } from './fixture.mjs'

// Keep the real creation time earlier than every test alarm. Only the worker
// clock advances and it always receives a local stub, never the OS sender.
const start = local().plus({ days: 14 }).startOf('day').plus({ hours: 12 })
const day = (days = 0) => start.plus({ days }).toISODate()
const at = (offset = {}) => start.plus(offset).toJSDate()
const times = (record) => record.autoReminders.map((r) => r.time)
const ids = (record) => record.autoReminders.map((r) => r.id)
const statuses = (record) => record.autoReminders.map((r) => r.status)
const scheduled = { planDate: day(), planTime: '12:00' }

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const save = async ({ kind, id, version }, op, changes = {}) =>
    (await tx(pool, (db) => mutate(db, { kind, id, version, op, changes }))).record
  const create = (changes = scheduled, kind = 'task') =>
    save({ kind }, 'create', { title: '校对清单', ...changes })
  const read = (row) => get(pool, row.kind, row.id)
  const messages = []
  const run = (
    offset,
    send = async (message) => {
      messages.push(message)
    },
  ) => tick(pool, send, at(offset))
  return { pool, save, create, read, run, messages }
}

test('北京时间排程按类别选择提前量，明确时刻优先于日期默认值', () => {
  const plan = (changes = {}, block) => autoReminderPlan({ kind: 'task', ...changes }, { block })
  for (const [item, clock, leads] of [
    [{ planDate: day() }, '09:00', [1440, 15]],
    [{ dueDate: day() }, '18:00', [1440, 15]],
    [{ remindAt: day() + 'T16:20' }, '16:20', [1440, 15]],
    [{ title: '小林生日', planDate: day() }, '08:00', [10080, 1440]],
    [{ tags: ['生日祝福'], ...scheduled }, '12:00', [10080, 1440]],
    [{ title: '设计评审会', ...scheduled }, '12:00', [60, 10]],
    [{ tags: ['预约'], ...scheduled }, '12:00', [60, 10]],
    [{ kind: 'block', date: day(), start: '10:05' }, '10:05', [60, 10]],
    [{ learningPlanId: 'course', ...scheduled }, '12:00', [30, 5]],
    [{ repeatRule: 'daily', ...scheduled }, '12:00', [15]],
    [{ repeatRule: 'weekly', ...scheduled }, '12:00', [1440, 15]],
    [{ kind: 'project', dueDate: day() }, '09:00', [4320, 1440]],
    [{ kind: 'milestone', dueDate: day() }, '09:00', [4320, 1440]],
  ]) {
    const rows = plan(item)
    assert.deepEqual(
      rows.map((r) => r.minutes),
      leads,
      JSON.stringify(item),
    )
    assert.ok(rows.every((r) => r.eventAt === day() + 'T' + clock))
  }
  const explicit = { ...scheduled, remindAt: day() + 'T16:20' }
  assert.equal(plan(explicit, { start: '08:10' })[0].eventAt, day() + 'T08:10')
  assert.equal(plan(explicit)[0].eventAt, day() + 'T12:00')
  assert.equal(plan({ ...explicit, planTime: null })[0].eventAt, day() + 'T16:20')
  assert.equal(plan({ planDate: day(), remindAt: day(-1) + 'T13:00' })[0].eventAt, day() + 'T09:00')
  assert.deepEqual(
    plan({ ...scheduled, planTime: '00:05' }).map((r) => r.time),
    [day(-1) + 'T00:05', day(-1) + 'T23:50'],
  )
  for (const changes of [
    {},
    { autoRemind: false, ...scheduled },
    { ...scheduled, status: 'completed' },
    { ...scheduled, status: 'cancelled' },
    { ...scheduled, deletedAt: 'deleted' },
  ])
    assert.deepEqual(plan(changes), [])
})

test('错过提前点只保留未来时刻，临近开始兜底一次，不重复已有手动提醒', () => {
  const preview = (minutes, changes = {}) =>
    autoReminderPlan({ kind: 'task', ...scheduled, ...changes }, { now: at({ minutes }) }).map((r) => r.time)
  assert.deepEqual(preview(-1440), [day() + 'T11:45'])
  assert.deepEqual(preview(-5), [day() + 'T12:00'])
  assert.deepEqual(preview(-5, { remindAt: day() + 'T12:00' }), [])
  assert.deepEqual(preview(-5, { remindAt: day() + 'T11:58' }), [])
  assert.deepEqual(preview(0), [])
  assert.deepEqual(preview(1), [])
})

test('手动与自动提醒分别开关，同一时刻只发一次，普通编辑保留提醒编号', async (t) => {
  const { create, save, run, messages } = await setup(t)
  const initial = await create({ ...scheduled, remindAt: day(-1) + 'T12:00' })
  assert.equal(initial.autoRemind, true)
  assert.deepEqual(times(initial), [day() + 'T11:45'])
  const edited = await save(initial, 'update', { priority: 'high' })
  assert.deepEqual(ids(edited), ids(initial))
  const disabled = await save(edited, 'update', { autoRemind: false })
  assert.deepEqual(times(disabled), [])
  assert.equal(disabled.reminder.id, initial.reminder.id)
  const enabled = await save(disabled, 'update', { autoRemind: true })
  assert.deepEqual(times(enabled), [day() + 'T11:45'])
  assert.equal((await run({ days: -1 })).id, initial.reminder.id)
  assert.equal(await run({ days: -1 }), null)
  assert.equal((await run({ minutes: -15 })).id, ids(enabled)[0])
  assert.equal(messages.length, 2)
})

test('改期、清除日期、完成、取消、删除、恢复只保留有效提醒', async (t) => {
  const { create, save, run, messages } = await setup(t)
  const initial = await create()
  const moved = await save(initial, 'update', { planDate: day(2), planTime: '07:00' })
  assert.deepEqual(times(moved), [day(1) + 'T07:00', day(2) + 'T06:45'])
  assert.equal(moved.remindAt, null)
  const cleared = await save(moved, 'update', { planDate: null })
  assert.equal(cleared.planTime, null)
  assert.deepEqual(times(cleared), [])
  for (const op of ['complete', 'cancel', 'delete']) {
    const ended = await save(await create(), op)
    assert.deepEqual(times(ended), [])
  }
  const restored = await save(await save(await create(), 'delete'), 'restore')
  assert.deepEqual(times(restored), times(initial))
  const cancelled = await save(restored, 'cancel')
  assert.deepEqual(times(await save(await save(cancelled, 'delete'), 'restore')), [])
  assert.equal(await run({ days: -1 }), null)
  assert.equal(await run({ minutes: -15 }), null)
  assert.equal(await run({ days: 1, hours: -5 }), null)
  assert.deepEqual(messages, [])
})

test('并发领取仅发送一次，投递中阻止撤销，已发出的提醒不会因改标题或重新启用而重发', async (t) => {
  const { create, read, save, run } = await setup(t)
  const task = await create({ ...scheduled, notifyChannelIds: ['macos-native'] })
  const sent = []
  async function deliver(message) {
    sent.push(message)
    assert.deepEqual(statuses(await read(task)), ['sending', 'pending'])
    await assert.rejects(save(task, 'cancel'), /正在投递/)
  }
  assert.equal(await run({ days: -1, seconds: -1 }, deliver), null)
  const results = await Promise.all([run({ days: -1 }, deliver), run({ days: -1 }, deliver)])
  assert.deepEqual(
    results.filter(Boolean).map((r) => r.status),
    ['sent'],
  )
  assert.equal(sent.length, 1)
  assert.equal(sent[0].id, ids(task)[0])
  assert.equal(sent[0].scenario, 'task')
  assert.equal(sent[0].url.split('#')[1], 'task/' + task.id)
  assert.deepEqual(sent[0].channelIds, ['macos-native'])
  assert.match(sent[0].body, /12:00.*提前 24 小时/)
  const edited = await save(task, 'update', { title: '重新核对' })
  assert.deepEqual(ids(edited), ids(task))
  assert.deepEqual(statuses(edited), ['sent', 'pending'])
  assert.ok(edited.autoReminders[0].sentAt)
  const enabled = await save(await save(edited, 'update', { autoRemind: false }), 'update', {
    autoRemind: true,
  })
  assert.equal(enabled.autoReminders[0].status, 'sent')
  assert.equal(await run({ days: -1 }, deliver), null)
  assert.equal(sent.length, 1)
})

test('睡眠唤醒时只补发最近仍有用的提醒，已过期或即将手动提醒则跳过', async (t) => {
  const { create, run, read, messages } = await setup(t)
  const task = await create()
  const result = await run({ minutes: -10 })
  assert.equal(result.id, ids(task)[1])
  assert.equal(result.delayed, true)
  assert.match(messages[0].body, /延迟补发.*11:45/)
  assert.deepEqual(statuses(await read(task)), ['missed', 'sent'])
  assert.equal(await run({ minutes: -10 }), null)
  const manual = await create({ ...scheduled, remindAt: day() + 'T12:00' })
  assert.equal(await run({ minutes: -1 }), null)
  assert.deepEqual(statuses(await read(manual)), ['missed', 'missed'])
  assert.equal((await run({})).id, manual.reminder.id)
  const late = await create()
  assert.equal(await run({ seconds: 1 }), null)
  assert.deepEqual(statuses(await read(late)), ['missed', 'missed'])
  assert.equal(messages.length, 2)
})

test('投递中断、未确认、失败和免打扰都有各自状态，不自动重试', async (t) => {
  const { pool, create, run, read } = await setup(t)
  const interrupted = await create()
  await pool.query(`UPDATE auto_reminders SET status='sending',"claimedAt"=$1 WHERE id=$2`, [
    at({ days: -1 }),
    ids(interrupted)[0],
  ])
  assert.equal(await run({ days: -1, seconds: 61 }), null)
  assert.deepEqual(statuses(await read(interrupted)), ['unknown', 'pending'])
  for (const [status, reason] of [
    ['skipped', /免打扰/],
    ['failed', /拒绝/],
    ['unknown', /未核实/],
  ]) {
    const task = await create()
    const result = await run({ days: -1 }, async () => {
      if (status === 'skipped') return { skipped: true, reason: 'quiet_hours' }
      if (status === 'failed') throw new Error('权限拒绝')
      throw Object.assign(new Error('未核实送达'), { deliveryUnknown: true })
    })
    assert.equal(result.id, ids(task)[0])
    assert.equal(result.status, status)
    assert.match(result.error, reason)
    assert.equal(result.sentAt, null)
    assert.equal(await run({ days: -1, minutes: 5 }), null)
  }
})

test('项目与里程碑分别提醒，结束或删除项目暂停里程碑，关联待办独立', async (t) => {
  const { create, save, run, read, messages } = await setup(t)
  let project = await create({ title: '展览', dueDate: day() }, 'project')
  const focus = await create({ title: '布展', dueDate: day(), projectId: project.id }, 'milestone')
  const task = await create({ ...scheduled, projectId: project.id })
  assert.deepEqual(times(project), [day(-3) + 'T09:00', day(-1) + 'T09:00'])
  assert.deepEqual(times(focus), times(project))
  project = await save(project, 'complete')
  assert.deepEqual(times(project), [])
  assert.deepEqual(times(await read(focus)), [])
  assert.deepEqual(ids(await read(task)), ids(task))
  project = await save(project, 'update', { status: 'active' })
  assert.deepEqual(times(await read(focus)), times(focus))
  project = await save(project, 'delete')
  assert.deepEqual(times(await read(focus)), [])
  assert.deepEqual(ids(await read(task)), ids(task))
  project = await save(project, 'restore')
  assert.deepEqual(times(project), times(focus))
  const early = { days: -3, hours: -3 }
  await Promise.all([run(early), run(early)])
  assert.equal(await run(early), null)
  assert.deepEqual(messages.map((m) => m.title).sort(), [project.title, focus.title].sort())
  for (const message of messages) {
    assert.equal(message.url.split('#')[1], 'project/' + project.id)
    assert.match(message.body, message.title === project.title ? /项目截止/ : /里程碑截止/)
  }
})

test('每周待办提前一天生成下次提醒，单次例外不改变系列计划时间', async (t) => {
  const { pool, create, save } = await setup(t)
  const task = await create({ ...scheduled, repeatRule: 'weekly' })
  const exception = await save(task, 'update', {
    autoRemind: false,
    planTime: '16:00',
    repeatScope: 'once',
    seriesVersion: task.seriesVersion,
  })
  assert.deepEqual(times(exception), [])
  const generate = (days) => tx(pool, (db) => generateRecurringTasks(db, at({ days, hours: -10 })))
  await generate(5)
  assert.equal((await list(pool, 'task')).length, 1)
  await generate(6)
  const rows = await list(pool, 'task')
  assert.equal(rows.length, 2)
  const next = rows.find((r) => r.seriesIndex === 2)
  assert.equal(next.planTime, '12:00')
  assert.equal(next.autoRemind, true)
  assert.deepEqual(times(next), [day(6) + 'T12:00', day(7) + 'T11:45'])
})
