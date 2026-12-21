import assert from 'node:assert/strict'
import test from 'node:test'
import { filterTasks, matchesCalendarEvent, periodDates } from '../shared/task-filters.mjs'
import { buildCalendarIndex } from '../shared/calendar.mjs'

const today = '2026-12-31'
const tomorrow = '2027-01-01'
const active = { kind: 'task', status: 'active', title: '普通' }
const tasks = [
  {
    ...active,
    id: 1,
    dueDate: '2026-12-30',
    planDate: today,
    tags: ['预审'],
    inProgress: true,
    projectId: 'p',
    priority: 'high',
    meetingCount: 1,
  },
  { ...active, id: 2, planDate: tomorrow, dueDate: '2027-01-03', learningPlanId: 'lp' },
  { ...active, id: 3, remindAt: tomorrow + 'T09:30', dueDate: tomorrow, personCount: 1, inProgress: true },
  { ...active, id: 4, planDate: '2027-01-06', status: 'completed' },
  { ...active, id: 5, planDate: '2027-01-07', status: 'cancelled' },
  { ...active, id: 6, planDate: today, dueDate: tomorrow, remindAt: '2027-01-03T16:00' },
  { ...active, id: 7, tags: ['生日祝福'] },
]
const ids = (filters) => filterTasks(tasks, filters, today).items.map((t) => t.id)
test('跨年最近七天按自然日，多日期每条只统计一次，可单选时间或状态', () => {
  assert.deepEqual(periodDates(today), { today, tomorrow, last: '2027-01-06' })
  assert.deepEqual(ids({ tab: 'today' }), [1, 6])
  assert.deepEqual(ids({ tab: 'tomorrow' }), [2, 3, 6])
  assert.deepEqual(ids({ tab: 'week' }), [1, 6, 2, 3, 4])
  assert.deepEqual(ids({ tab: 'upcoming' }), [2, 3, 6, 4, 5])
  assert.deepEqual(ids({ tab: 'unplanned' }), [3, 7])
  assert.deepEqual(ids({ tab: 'reminders' }), [3, 6])
  assert.deepEqual(ids({ state: 'notStarted' }), [2, 6, 7])
  assert.deepEqual(ids({ state: 'inProgress' }), [3])
  assert.deepEqual(ids({ state: 'completed' }), [4])
  assert.deepEqual(ids({ state: 'cancelled' }), [5])
  assert.deepEqual(
    ids({ tab: 'today', state: 'delayed', source: 'projects', priority: 'high', project: 'p', q: ' 预审 ' }),
    [1],
  )
})
test('同一待办可关联多个来源，普通待办只保留无关联项', () => {
  assert.deepEqual(ids({ source: 'meetings' }), [1])
  assert.deepEqual(ids({ source: 'projects' }), [1])
  assert.deepEqual(ids({ source: 'learning' }), [2])
  assert.deepEqual(ids({ source: 'birthdays' }), [3, 7])
  assert.deepEqual(ids({ source: 'tasks', project: 'none', priority: 'none' }), [4, 5, 6])
  assert.deepEqual(ids({ source: 'automations' }), [])
  assert.deepEqual(ids({ source: 'blocks' }), [])
})
test('按时间筛选日历只显示实际命中的日期。无进度的日程不混入状态与优先级', () => {
  const events = buildCalendarIndex({
    today,
    records: [tasks[5], { kind: 'milestone', id: 'm', title: '阶段验收', projectId: 'p', dueDate: tomorrow }],
    timeBlocks: [{ id: 'b', title: '午休', date: tomorrow, start: '12:00', end: '13:00' }],
    automations: [{ id: 'a', name: '周报', status: 'active', nextRunAt: '2026-12-31T17:00:00Z' }],
  })
  const visible = (filters) =>
    [...events]
      .flatMap(([date, items]) =>
        items.filter((e) => matchesCalendarEvent(e, filters, today, date)).map((e) => e.id),
      )
      .sort()
  assert.deepEqual(visible({ tab: 'today' }), ['task-plan:6'])
  assert.deepEqual(visible({ tab: 'reminders' }), ['task-rem:6'])
  assert.deepEqual(visible({ tab: 'tomorrow' }), ['auto:a', 'block:b', 'milestone:m', 'task-due:6'])
  assert.deepEqual(visible({ tab: 'tomorrow', state: 'notStarted' }), ['task-due:6'])
  const milestone = events.get(tomorrow).find((e) => e.kind === 'milestone')
  const matches = (filters) => matchesCalendarEvent(milestone, filters, today, tomorrow)
  assert.ok(matches({ project: 'p', source: 'projects', q: '验收' }))
  for (const filters of [
    { priority: 'high' },
    { state: 'delayed' },
    { project: 'other' },
    { source: 'learning' },
    { tab: 'unplanned' },
  ])
    assert.equal(matches(filters), false)
})
