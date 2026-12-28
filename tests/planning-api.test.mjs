import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { DEFAULT_HOURS } from '../shared/planning.mjs'

// Use a future Monday because record validation checks reminders against wall time.
const date = '2099-01-05'
const next = '2099-01-06'
const clock = () => DateTime.fromISO(date + 'T08:00', { zone: 'Asia/Shanghai' })
const ref = ({ id, version }) => ({ id, version })
const block = (start, end, title = '专注写作') => ({ id: randomUUID(), date, title, start, end })
const record = (state, id) => state.records.find((r) => r.id === id)
function accepted({ from, days, preferencesVersion, scheduled }) {
  return {
    from,
    days,
    preferencesVersion,
    slots: scheduled.map(({ taskId, taskVersion, date, start, end }) => ({
      taskId,
      taskVersion,
      date,
      start,
      end,
    })),
  }
}

async function setup(t, planningModel = async () => []) {
  const { pool, close } = await fixture()
  const server = appFor(pool, { clock, planningModel }).listen(0, '127.0.0.1')
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    await close()
  })
  await new Promise((resolve) => server.once('listening', resolve))
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  async function request(path, body, status = 200) {
    const response = await fetch(
      base + path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
            body: JSON.stringify(body),
          },
    )
    const text = await response.text()
    assert.equal(response.status, status, path + ' ' + text.slice(0, 400))
    return path === 'calendar.ics' ? text : JSON.parse(text)
  }
  const plan = (endpoint, body, status) => request('planning/' + endpoint, body, status)
  const task = async (changes, before) => {
    const payload = before ? { op: 'update', ...ref(before) } : { op: 'create' }
    return (await request('records', { kind: 'task', ...payload, changes })).record
  }
  const preview = (tasks, options = {}, status) =>
    plan(
      'preview',
      {
        from: date,
        days: 1,
        tasks: tasks.map(ref),
        useAI: false,
        ...options,
      },
      status,
    )
  return { request, plan, task, preview, state: () => request('state') }
}

test('排程避开其他待办的固定开始时间，确认前再次核对新增安排', async (t) => {
  const { task, preview, plan, state } = await setup(t)
  const writing = await task({ title: '整理访谈', planDate: date, estimateMinutes: 45 })
  await task({ title: '电话', planDate: date, planTime: '09:00', estimateMinutes: 20 })
  const proposal = await preview([writing])
  assert.equal(proposal.scheduled[0].start, '09:20')
  await task({ title: '复核', planDate: date, planTime: '09:30' })
  await plan('apply', accepted(proposal), 409)
  assert.deepEqual((await state()).timeBlocks, [])
  const fresh = await preview([writing])
  assert.equal(fresh.scheduled[0].start, '10:00')
  const saved = await plan('apply', accepted(fresh))
  assert.equal(saved.blocks.length, 1)
  await plan('undo', saved)
  assert.deepEqual((await state()).timeBlocks, [])
})

test('时间块增删改查，重叠逐项确认，边界相接可直接保存，导出保留精确起止时间', async (t) => {
  const { request, plan, state } = await setup(t)
  const initial = await state()
  const first = block('09:00', '10:00')
  await plan('block', { ...first, start: '10:00' }, 400)
  await plan('block', { ...first, date: '2099-02-29' }, 400)
  const old = await plan('block', first)
  await plan('block', first, 409)
  const second = block('10:00', '10:45', '同步进展')
  await plan('block', second)
  const overlap = block('09:45', '10:30', '临时会')
  await plan('block', overlap, 409)
  await plan('block', { ...overlap, confirmed: [first.id] }, 409)
  const temporary = await plan('block', { ...overlap, confirmed: [first.id, second.id] })
  await plan('remove', temporary)
  const edited = await plan('block', { ...first, ...old, start: '09:15', title: '修改脚本' })
  await plan('block', { ...first, ...old }, 409)
  await plan('remove', old, 409)
  const snapshot = await state()
  assert.notEqual(snapshot.revision, initial.revision)
  assert.deepEqual(
    snapshot.timeBlocks.map((b) => [b.id, b.start, b.end, b.title]),
    [
      [first.id, '09:15', '10:00', '修改脚本'],
      [second.id, '10:00', '10:45', '同步进展'],
    ],
  )
  const ics = await request('calendar.ics')
  const event = ics.split('BEGIN:VEVENT').find((s) => s.includes('UID:block-' + first.id))
  assert.ok(event)
  assert.ok(event.includes('DTSTART;TZID=Asia/Shanghai:20990105T091500'))
  assert.ok(event.includes('DTEND;TZID=Asia/Shanghai:20990105T100000'))
  assert.ok(event.includes('SUMMARY:修改脚本'))
  assert.ok(!ics.includes('临时会'))
  await plan('remove', edited)
  assert.deepEqual(
    (await state()).timeBlocks.map((b) => b.id),
    [second.id],
  )
})

test('关联待办后日历和任务共享计划日，改期、清空计划日均保留截止和提醒', async (t) => {
  const { request, task, plan, state } = await setup(t)
  const dueDate = '2099-01-08',
    remindAt = date + 'T15:30'
  const original = await task({ title: '完成访谈', dueDate, remindAt })
  const linked = {
    id: randomUUID(),
    taskId: original.id,
    taskVersion: original.version,
    date,
    start: '14:00',
    end: '14:45',
  }
  const saved = await plan('block', linked)
  let snapshot = await state()
  const planned = record(snapshot, original.id)
  assert.equal(planned.planDate, date)
  assert.equal(planned.remindAt, remindAt)
  assert.equal(planned.dueDate, dueDate)
  const ics = await request('calendar.ics')
  assert.ok(ics.includes('DTSTART;TZID=Asia/Shanghai:20990105T140000'))
  assert.ok(ics.includes('DTEND;TZID=Asia/Shanghai:20990105T144500'))
  assert.ok(ics.includes('DTSTART;TZID=Asia/Shanghai:20990105T153000'))
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20990108'))
  await plan('block', { ...linked, id: randomUUID(), date: next, taskVersion: planned.version }, 409)
  const moved = await task({ planDate: next, title: '访谈记录' }, planned)
  snapshot = await state()
  assert.equal(snapshot.timeBlocks[0].date, next)
  assert.equal(snapshot.timeBlocks[0].title, '访谈记录')
  await plan('remove', { ...saved, taskVersion: planned.version }, 409)
  await plan('block', { ...linked, ...saved, taskVersion: moved.version })
  snapshot = await state()
  const back = record(snapshot, original.id)
  assert.equal(back.planDate, date)
  await task({ planDate: null }, back)
  snapshot = await state()
  assert.deepEqual(snapshot.timeBlocks, [])
  const cleared = record(snapshot, original.id)
  assert.equal(cleared.planDate, null)
  assert.equal(cleared.reminder.id, original.reminder.id)
  assert.equal(cleared.remindAt, remindAt)
  assert.equal(cleared.dueDate, dueDate)
})

test('AI 只预览所选待办，确认后落库，整批撤销只还原排程新增的计划日', async (t) => {
  let input
  const { task, plan, state, preview } = await setup(t, async (_pool, options) => {
    input = options
    return [
      { taskId: options.tasks[0].id, date, start: '14:15', reason: '下午写作' },
      { taskId: options.tasks[1].id, date: next, start: '10:00', reason: '次日整理' },
    ]
  })
  const first = await task({ title: '脚本', estimateMinutes: 45, dueDate: next, remindAt: next + 'T15:30' })
  const second = await task({ title: '归档', planDate: next })
  await task({ title: '未选中' })
  await plan('block', block('09:00', '10:00'))
  const before = await state()
  const draft = await preview([first, second], { days: 2, useAI: true, instruction: '下午优先写脚本' })
  assert.equal(input.instruction, '下午优先写脚本')
  assert.deepEqual(
    input.tasks.map((t) => t.id),
    [first.id, second.id],
  )
  assert.equal(input.free[0].start, '10:00')
  assert.equal(draft.source, 'ai')
  assert.deepEqual(
    draft.scheduled.map((s) => [s.taskId, s.start, s.end, s.reason]),
    [
      [first.id, '14:15', '15:00', '下午写作'],
      [second.id, '10:00', '10:30', '次日整理'],
    ],
  )
  assert.equal((await state()).revision, before.revision)
  const body = accepted(draft)
  const saved = await plan('apply', body)
  await plan('apply', body, 409)
  const after = await state()
  assert.equal(after.timeBlocks.length, 3)
  assert.equal(record(after, first.id).planDate, date)
  assert.equal(record(after, second.id).planDate, next)
  assert.equal(record(after, first.id).remindAt, first.remindAt)
  assert.equal(record(after, first.id).dueDate, first.dueDate)
  await plan('undo', saved)
  const undone = await state()
  assert.deepEqual(undone.timeBlocks, before.timeBlocks)
  assert.equal(record(undone, first.id).planDate, null)
  assert.equal(record(undone, second.id).planDate, next)
  assert.equal(record(undone, first.id).reminder.id, first.reminder.id)
  await plan('undo', saved, 409)
})

test('会议信息、工作时段和版本约束在规划与写入时都生效，模型不可用时明确回退', async (t) => {
  let calls = 0
  const { request, task, plan, state, preview } = await setup(t, async () => {
    if (++calls === 1) return []
    throw new Error('fake-provider-internal-message')
  })
  const { meeting } = await request('meetings', {
    op: 'create',
    changes: { title: '周会', status: 'completed' },
  })
  await request('meetings', { op: 'update', ...ref(meeting), changes: { durationSeconds: 5400 } })
  await plan('block', block('09:00', '10:00'), 409)
  const { planning } = await state()
  assert.deepEqual(planning.hours, DEFAULT_HOURS)
  const hours = { ...planning.hours, start: '08:30', defaultMinutes: 40, breakStart: '', breakEnd: '' }
  await plan('preferences', { hours: { ...hours, breakEnd: '12:30' }, version: planning.version }, 400)
  const updated = await plan('preferences', { hours, version: planning.version })
  assert.deepEqual((await state()).planning, { hours, version: updated.version })
  await plan('preferences', { hours, version: planning.version }, 409)
  const item = await task({ title: '校对' })
  await preview([item, item], {}, 400)
  const local = await preview([item])
  assert.equal(calls, 0)
  assert.equal(local.scheduled[0].start, '09:30')
  assert.equal(local.scheduled[0].end, '10:10')
  for (let n = 1; n <= 2; n++) {
    const result = await preview([item], { useAI: true })
    assert.equal(calls, n)
    assert.equal(result.source, 'local')
    assert.match(result.notice, /本地/)
    assert.doesNotMatch(result.notice, /fake-provider/)
    assert.deepEqual(result.scheduled, local.scheduled)
  }
  await plan('preferences', { hours: DEFAULT_HOURS, version: updated.version })
  await plan('apply', accepted(local), 409)
  assert.deepEqual((await state()).timeBlocks, [])
})

test('后一个时段重叠、待办版本失效、撤销时已改动，均整批回滚', async (t) => {
  const { plan, state, task, preview } = await setup(t)
  const a = await task({ title: '第一步' }),
    b = await task({ title: '第二步' })
  const body = accepted(await preview([a, b]))
  const [first, second] = body.slots
  assert.equal(first.taskId, a.id)
  const rollback = async (endpoint, payload) => {
    const before = await state()
    await plan(endpoint, payload, 409)
    const after = await state()
    assert.equal(before.revision, after.revision)
    assert.deepEqual(after.timeBlocks, before.timeBlocks)
    assert.deepEqual(after.records, before.records)
    assert.deepEqual(after.receipts, before.receipts)
  }
  await rollback('apply', { ...body, slots: [first, { ...second, start: first.start, end: first.end }] })
  await rollback('apply', { ...body, slots: [first, { ...second, start: '12:00', end: '12:30' }] })
  const collision = await plan('block', block(second.start, second.end))
  await rollback('apply', body)
  await plan('remove', collision)
  const modified = await task({ title: '第二步修订' }, b)
  await rollback('apply', body)
  const saved = await plan('apply', accepted(await preview([a, modified])))
  const linked = (await state()).timeBlocks.find((item) => item.taskId === b.id)
  await plan('block', { ...linked, start: '16:00', end: '16:30' })
  await rollback('undo', saved)
})

test('时间块调整主待办的提醒基准，移除后恢复原时刻，独立时间块可单独关闭', async (t) => {
  const { plan, state, task } = await setup(t)
  const a = await task({ title: '书稿校对', planDate: date, planTime: '10:00' })
  const alarms = async () => record(await state(), a.id).autoReminders.map((r) => r.time)
  assert.deepEqual(await alarms(), ['2099-01-04T10:00', date + 'T09:45'])
  const linked = { ...block('12:00', '13:00'), taskId: a.id, taskVersion: a.version }
  await plan('block', linked)
  assert.deepEqual(await alarms(), ['2099-01-04T12:00', date + 'T11:45'])
  const slot = (await state()).timeBlocks.find((b) => b.id === linked.id)
  assert.deepEqual(slot.autoReminders, [])
  const moved = await plan('block', { ...slot, start: '11:00' })
  assert.deepEqual(await alarms(), ['2099-01-04T11:00', date + 'T10:45'])
  await plan('remove', { ...moved, taskVersion: slot.taskVersion })
  assert.deepEqual(await alarms(), ['2099-01-04T10:00', date + 'T09:45'])
  const stand = block('15:00', '16:00')
  const saved = await plan('block', stand)
  const readBlock = async () => (await state()).timeBlocks.find((b) => b.id === stand.id)
  assert.deepEqual(
    (await readBlock()).autoReminders.map((r) => r.time),
    [date + 'T14:00', date + 'T14:50'],
  )
  await plan('block', { ...stand, ...saved, autoRemind: false })
  assert.deepEqual((await readBlock()).autoReminders, [])
})
