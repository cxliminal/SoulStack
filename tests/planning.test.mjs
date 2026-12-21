import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeDay, analyzeDays, scheduleTasks, DEFAULT_HOURS } from '../shared/planning.mjs'

const date = '2026-12-21'
const tomorrow = '2026-12-22'
const block = (id, start, end, extra) => ({ id, title: id, date, start, end, ...extra })
const task = (id, extra) => ({ id, title: id, status: 'active', ...extra })
const slots = (items) => items.map(({ start, end }) => [start, end])

test('批量分析复用会议和时间块，跨日、任意顺序与重复日期结果和逐日分析一致', () => {
  const dates = [tomorrow, date, '2026-12-20', tomorrow]
  const options = {
    now: date + 'T10:00',
    blocks: [block('a', '09:00', '10:20'), block('b', '09:15', '11:30', { date: tomorrow })],
    meetings: [{ id: 'overnight', startedAt: date + 'T23:30', endedAt: tomorrow + 'T10:00' }],
  }
  const result = analyzeDays({ dates, ...options })
  assert.deepEqual(
    result,
    dates.map((day) => analyzeDay({ date: day, ...options })),
  )
  assert.deepEqual(
    result.map((day) => day.conflicts.length),
    [1, 0, 0, 1],
  )
  assert.deepEqual(analyzeDays({ dates: [] }), [])
  assert.deepEqual(analyzeDay({ date: '', hours: { workdaysOnly: false } }).free, [])
})

test('冲突按重叠对展示，工时排除午休，重叠和嵌套的占用只计一次', () => {
  const blocks = [
    block('a', '08:30', '12:10'),
    block('b', '09:10', '10:30'),
    block('c', '09:40', '10:00'),
    block('d', '12:10', '13:30'),
    block('e', '17:30', '19:00'),
    block('f', '18:40', '20:10'),
    block('deleted', '09:00', '17:00', { deletedAt: date }),
    block('hidden', '09:00', '17:00', { hidden: true }),
    block('cancelled', '09:00', '17:00', { status: 'cancelled' }),
    block('other', '09:00', '17:00', { date: tomorrow }),
  ]
  const result = analyzeDay({ date, blocks })
  assert.equal(result.busyMinutes, 240)
  assert.equal(result.occupied.length, 6)
  assert.equal(result.freeMinutes, 240)
  assert.deepEqual(result.free, [{ date, start: '13:30', end: '17:30', minutes: 240 }])
  assert.deepEqual(
    result.conflicts.map(({ a, b, start, end }) => [a.id, b.id, start, end]),
    [
      ['a', 'b', '09:10', '10:30'],
      ['a', 'c', '09:40', '10:00'],
      ['b', 'c', '09:40', '10:00'],
      ['e', 'f', '18:40', '19:00'],
    ],
  )
  const remaining = analyzeDay({ date, blocks, now: date + 'T14:20' })
  assert.equal(remaining.busyMinutes, 240)
  assert.equal(remaining.freeMinutes, 190)
  assert.equal(remaining.free[0].start, '14:20')
  assert.deepEqual(remaining.conflicts, result.conflicts)
  assert.equal(analyzeDay({ date, blocks, now: tomorrow + 'T10:00' }).freeMinutes, 0)
})

test('会议按北京时间跨日裁剪，秒级相接不误报，零时长导入按实际录音时长计算', () => {
  const meetings = [
    { id: 'night', startedAt: '2026-12-20T15:45:00Z', endedAt: '2026-12-20T16:25:10Z' },
    { id: 'a', startedAt: date + 'T01:00:00Z', endedAt: date + 'T09:41:30+08:00' },
    { id: 'b', startedAt: date + 'T09:41:30', endedAt: date + 'T10:15:05' },
    { id: 'c', startedAt: date + 'T10:30', endedAt: date + 'T10:30', durationSeconds: 900 },
    { id: 'd', startedAt: date + 'T11:00', durationSeconds: 300, deletedAt: date },
    { id: 'e', startedAt: date + 'T11:05', durationSeconds: 300, status: 'cancelled' },
    { id: 'f', startedAt: date + 'T11:15', status: 'recording' },
  ]
  const blocks = [block('block', '10:15', '10:30')]
  const result = analyzeDay({ date, blocks, meetings, now: date + 'T11:25' })
  assert.deepEqual(slots(result.occupied), [
    ['00:00', '00:26'],
    ['09:00', '09:42'],
    ['09:41', '10:16'],
    ['10:15', '10:30'],
    ['10:30', '10:45'],
    ['11:15', '11:26'],
  ])
  assert.equal(result.busyMinutes, 116)
  assert.equal(result.free[0].start, '11:26')
  assert.equal(result.conflicts.length, 1)
  assert.equal(result.conflicts[0].a.kind, 'meeting')
  assert.equal(result.conflicts[0].b.kind, 'block')
  assert.deepEqual(slots(result.conflicts), [['10:15', '10:16']])
  assert.deepEqual(slots(analyzeDay({ date: '2026-12-20', meetings }).occupied), [['23:45', '24:00']])
})

test('法定节假日、调休、自定义覆盖、休息日开放工作与可选午休', () => {
  const holiday = '2026-10-01'
  const blocks = [
    block('a', '11:00', '12:00', { date: holiday }),
    block('b', '11:30', '15:00', { date: holiday }),
  ]
  const rest = analyzeDay({ date: holiday, blocks })
  assert.equal(rest.working, false)
  assert.equal(rest.freeMinutes, 0)
  assert.equal(rest.busyMinutes, 0)
  assert.equal(rest.conflicts.length, 1)
  assert.equal(analyzeDay({ date: '2026-10-10' }).working, true)
  const holidays = { overrides: [{ date: holiday, kind: 'makeup' }] }
  assert.equal(analyzeDay({ date: holiday, holidays }).freeMinutes, 480)
  const hours = { workdaysOnly: false, breakStart: '', breakEnd: '' }
  assert.equal(analyzeDay({ date: holiday, hours }).freeMinutes, 540)
  assert.equal(analyzeDay({ date, hours: { start: '12:30', end: '15:00' } }).freeMinutes, 120)
  assert.equal(analyzeDay({ date, hours: { end: '08:00' } }).freeMinutes, 0)
  assert.equal(analyzeDay({ date, hours: { breakStart: '14:00' } }).freeMinutes, 0)
})

test('本地排序保留计划日、按截止和优先级排期，去重并排除已关闭或隐藏的待办', () => {
  const tasks = [
    task('low', { priority: 'low' }),
    task('high', { priority: 'high', estimateMinutes: 45 }),
    task('high'),
    task('urgent', { dueDate: date, priority: 'low', estimateMinutes: 90 }),
    task('overdue', { dueDate: '2026-12-20' }),
    task('planned', { planDate: tomorrow }),
    task('blocked'),
    task('closed', { status: 'completed' }),
    task('cancelled', { status: 'cancelled' }),
    task('hidden', { hidden: true }),
    task('deleted', { deletedAt: date }),
  ]
  const blocks = [block('fixed', '10:00', '11:00', { taskId: 'blocked' })]
  const input = { from: date, days: 2, tasks, blocks, now: date + 'T09:20' }
  const copy = structuredClone(input)
  const { scheduled, unscheduled } = scheduleTasks(input)
  assert.deepEqual(input, copy)
  assert.deepEqual(
    scheduled.map(({ taskId, date, start, end }) => [taskId, date, start, end]),
    [
      ['overdue', date, '09:20', '09:50'],
      ['urgent', date, '13:00', '14:30'],
      ['planned', tomorrow, '09:00', '09:30'],
      ['high', date, '11:00', '11:45'],
      ['low', date, '14:30', '15:00'],
    ],
  )
  assert.match(scheduled[0].reason, /逾期/)
  assert.deepEqual(
    unscheduled.map((t) => t.taskId),
    ['blocked'],
  )
  assert.match(unscheduled[0].reason, /已有时间块/)
})

test('模型仅建议顺序和时间，不能改时长、添加待办、冲撞会议或绕过截止日和午休', () => {
  const tasks = ['a', 'b', 'c', 'd', 'e'].map((id) => task(id, { dueDate: date }))
  const input = {
    from: date,
    days: 2,
    tasks,
    now: date + 'T09:30',
    meetings: [{ id: 'review', startedAt: date + 'T10:00', durationSeconds: 3600 }],
    suggestions: [
      { taskId: 'fake', date, start: '09:30' },
      { taskId: 'd', date, start: '11:20', end: '11:22', reason: '会议后总结' },
      { taskId: 'd', date, start: '14:00' },
      { taskId: 'a', date, start: '09:20', reason: '错误建议' },
      { taskId: 'c', date, start: '10:15', reason: '错误建议' },
      { taskId: 'b', date, start: '11:45', reason: '错误建议' },
      { taskId: 'e', date: tomorrow, start: '09:30', reason: '错误建议' },
    ],
  }
  const { scheduled, unscheduled } = scheduleTasks(input)
  assert.deepEqual(unscheduled, [])
  assert.deepEqual(
    scheduled.map((t) => t.taskId),
    ['d', 'a', 'c', 'b', 'e'],
  )
  assert.equal(scheduled[0].reason, '会议后总结')
  assert.ok(scheduled.every((t) => t.date === date && t.reason !== '错误建议'))
  assert.deepEqual(slots(scheduled), [
    ['11:20', '11:50'],
    ['09:30', '10:00'],
    ['13:00', '13:30'],
    ['13:30', '14:00'],
    ['14:00', '14:30'],
  ])
})

test('保留模型建议两侧的空档，无法安排列出具体原因，未来起始日不放宽未过期截止日', () => {
  const tasks = [
    task('center'),
    task('left'),
    task('right'),
    task('missed', { dueDate: date }),
    task('outside', { planDate: '2026-12-25' }),
    task('long', { estimateMinutes: 480 }),
    task('rest', { planDate: '2026-12-23' }),
  ]
  const result = scheduleTasks({
    from: tomorrow,
    days: 2,
    tasks,
    now: date + 'T09:00',
    hours: { ...DEFAULT_HOURS, end: '10:00', defaultMinutes: 20 },
    holidays: { overrides: [{ date: '2026-12-23', kind: 'holiday' }] },
    suggestions: [{ taskId: 'center', date: tomorrow, start: '09:20' }],
  })
  assert.deepEqual(slots(result.scheduled), [
    ['09:20', '09:40'],
    ['09:00', '09:20'],
    ['09:40', '10:00'],
  ])
  const reason = Object.fromEntries(result.unscheduled.map((t) => [t.taskId, t.reason]))
  assert.match(reason.missed, /截止日/)
  assert.match(reason.outside, /计划日/)
  assert.match(reason.rest, /休息日/)
  assert.match(reason.long, /连续 480 分钟/)
  for (const days of [-1, 0, 1.5, 15]) assert.throws(() => scheduleTasks({ from: date, days }), RangeError)
})

test('确认预留时间跨午夜时，今天截止的待办不能被当成逾期而自动排到明天', () => {
  const result = scheduleTasks({
    from: '2027-01-04',
    days: 2,
    now: '2027-01-05T00:01',
    today: '2027-01-04',
    hours: { workdaysOnly: false },
    tasks: [{ id: 'a', status: 'active', title: '交稿', dueDate: '2027-01-04' }],
  })
  assert.equal(result.scheduled.length, 0)
  assert.equal(result.unscheduled.length, 1)
})
