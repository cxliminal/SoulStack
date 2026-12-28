import assert from 'node:assert/strict'
import test from 'node:test'
import { createTaskSearch, filterTasks, matchesCalendarEvent, periodDates } from '../shared/task-filters.mjs'
import { buildCalendarIndex } from '../shared/calendar.mjs'
import { collectionSearch, createCollectionSearch } from '../shared/search-query.mjs'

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

test('连续筛选复用文本，纯标签查询不读取说明，编辑后同一编号的记录重新匹配', () => {
  let reads = 0
  const first = {
    ...active, id: 7, title: '场地 Ａ',
    get description() { reads++; return '确认预算' },
    tags: ['布展', '蓝色 海报'],
  }
  const search = createTaskSearch()
  const match = (q, task = first) => filterTasks([task], { q }, today, search).items.length
  assert.equal(match('＃布展 #"蓝色 海报"'), 1)
  assert.equal(match('预算 #蓝色'), 0)
  assert.equal(reads, 0)
  assert.equal(match('场地 a'), 1)
  assert.equal(match('预算 #布展'), 1)
  assert.equal(match('展台'), 0)
  assert.equal(reads, 1)
  const next = { ...active, id: 7, title: '展台', tags: ['设计'] }
  assert.equal(match('场地', next), 0)
  assert.equal(match('#布展', next), 0)
  assert.equal(match('展台 #设计', next), 1)
  const project = createCollectionSearch((item) => [item.title, item.goal])
  assert.equal(project('  '), null)
  assert.ok(project('#１２３ 展台')({ title: '展台', goal: '方案 #123' }))
})

test('计划、截止和提醒同日只计一次，跨日按当前筛选的最早匹配日稳定排序', () => {
  const records = [
    { ...active, id: 1, planDate: '2027-01-05', dueDate: today, remindAt: '2027-01-03T09:00' },
    { ...active, id: 2, planDate: tomorrow, dueDate: tomorrow, remindAt: tomorrow + 'T09:00' },
    { ...active, id: 3, planDate: '2027-01-07', dueDate: tomorrow, remindAt: today + 'T11:00' },
  ]
  const week = filterTasks(records, { tab: 'week' }, today)
  assert.deepEqual(week.items.map((t) => t.id), [1, 3, 2])
  assert.deepEqual(week.counts, { all: 3, today: 2, tomorrow: 2, week: 3, upcoming: 3, unplanned: 0, reminders: 3 })
  const upcoming = filterTasks(records, { tab: 'upcoming' }, today)
  assert.deepEqual(upcoming.items.map((t) => t.id), [2, 3, 1])
  assert.deepEqual(upcoming.counts, week.counts)
})

test('待办、项目和日历的关键词可跨字段，支持全半角、连续短语与精确标签', () => {
  const record = { ...active, title: '布展 ＡＢＣ', description: '平面图   模板', tags: ['复核', '春季策划'] }
  const matches = (q) => filterTasks([record], { q }, today).items
  assert.deepEqual(matches('模板 abc　＃复核'), [record])
  assert.deepEqual(matches('布展 “平面图 模板”'), [record])
  assert.deepEqual(matches('“模板 平面图”'), [])
  assert.deepEqual(matches('#春季'), [])
  assert.deepEqual(matches('春季'), [record])
  assert.equal(collectionSearch('  '), null)
  const project = ['项目 #123', '出品计划', '第三季']
  assert.ok(collectionSearch('计划 ＃１２３')(project))
  assert.ok(collectionSearch('第三季 出品')(project))
  assert.equal(collectionSearch('“第三季 出品”')(project), false)
  const event = { layer: 'project', title: '布展 ＡＢＣ', record }
  assert.ok(matchesCalendarEvent(event, { q: '模板 abc' }, today, today))
  assert.equal(matchesCalendarEvent(event, { q: '模板 场地' }, today, today), false)
})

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
