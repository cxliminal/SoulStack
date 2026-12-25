import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { contextFor } from '../server/context.mjs'

const now = DateTime.fromISO('2026-12-30T16:15:00Z', { zone: 'utc' }) // 北京时间周四 12 月 31 日
const task = (id, changes) => ({ kind: 'task', id, title: id + '待办', status: 'active', ...changes })
const rows = [
  task('逾期', { dueDate: '2026-12-30' }),
  task('跨天', { planDate: '2026-12-30', dueDate: '2027-01-04', remindAt: '2027-01-02T08:30' }),
  task('现在', { planDate: '2026-12-31', remindAt: '2027-01-04T09:00' }),
  task('周六', { planDate: '2027-01-02' }),
  task('下周', { planDate: '2027-01-04', dueDate: '2027-01-04', priority: 'high' }),
  task('已完成', { status: 'completed', planDate: '2027-01-04', completedAt: '2026-12-30T16:00:00Z' }),
  task('已取消', { status: 'cancelled', cancelledAt: '2026-12-30T15:59:59Z' }),
  task('已删除', { dueDate: '2027-01-04', deletedAt: '2026-12-29' }),
  task('无日期', { planDate: null }),
]
const ask = (text, data = rows, options) => contextFor(data, text, null, now, options)
const ids = (text) =>
  ask(text)
    .records.map((r) => r.id)
    .sort()
test('AI 查询五种状态与延误完成记录，逾期按计划和截止中较早的日期计算，保留实际进度', () => {
  const data = [
    task('未做', { planDate: '2026-12-31', remindAt: '2026-12-29T08:00' }),
    task('执行', { inProgress: true, dueDate: '2026-12-31' }),
    task('滞后', { inProgress: true, dueDate: '2026-12-29' }),
    task('学习', { inProgress: true, planDate: '2026-12-30' }),
    task('两日期', { planDate: '2026-12-28', dueDate: '2026-12-29' }),
    task('结束', { status: 'completed', completedAt: '2026-12-30T18:00:00Z', delayAtCompletion: 3 }),
    task('准时', { status: 'completed', completedAt: '2026-12-30T18:00:00Z', delayAtCompletion: 0 }),
    task('终止', { status: 'cancelled', dueDate: '2026-12-28' }),
  ]
  for (const [query, want] of [
    ['未开始', ['未做']],
    ['进行中', ['执行']],
    ['已延误', ['滞后', '学习', '两日期']],
    ['今天已延误', ['滞后', '学习', '两日期']],
    ['已延误且进行中', ['学习', '滞后']],
    ['已延误但未开始', ['两日期']],
    ['昨天延误', ['学习']],
    ['已过计划日', ['学习', '两日期']],
    ['已过截止日', ['滞后', '两日期']],
    ['已完成', ['结束', '准时']],
    ['已取消', ['终止']],
    ['今天延误完成', ['结束']],
  ]) {
    const result = ask('列出所有' + query + '的待办', data)
    assert.deepEqual(result.records.map((r) => r.id).sort(), want.sort(), query)
    assert.equal(result.workspace.taskQuery.total, want.length)
    if (query === '已延误') {
      assert.deepEqual(result.workspace.overview.taskStatusCounts, {
        notStarted: 1,
        inProgress: 1,
        delayed: 3,
        completed: 2,
        cancelled: 1,
      })
      assert.ok(result.records.every((r) => r.taskStatusLabel === '已延误'))
      assert.deepEqual(Object.fromEntries(result.records.map((r) => [r.id, r.delayDays])), {
        滞后: 2,
        学习: 1,
        两日期: 3,
      })
      assert.equal(result.workspace.activeTasks.find((r) => r.id === '滞后').taskStatus, 'delayed')
    }
  }
})
test('按北京时间过滤待办的计划日、截止日和提醒日，跨年跨周不混淆，今天包含未做完的旧任务', () => {
  for (const [q, want] of [
    ['今天有哪些待办？', ['逾期', '跨天', '现在']],
    ['后天有什么安排？', ['跨天', '周六']],
    ['下周一截止的任务有哪些？', ['跨天', '下周']],
    ['列出下周的提醒', ['现在']],
    ['帮我看看这周末的任务', ['跨天', '周六']],
    ['本周的待办有哪些？', ['逾期', '跨天', '现在', '周六']],
    ['下个月有哪些任务？', ['跨天', '现在', '周六', '下周']],
    ['明天有哪些待办？', []],
    ['有多少未完成的待办没有日期？', ['无日期']],
    ['列出已逾期的任务', ['逾期', '跨天']],
    ['列出已过截止日的任务', ['逾期']],
    ['今天完成了哪些任务？', ['已完成']],
    ['昨天取消了哪些待办？', ['已取消']],
    ['下周有多少高优先级待办？', ['下周']],
  ])
    assert.deepEqual(ids(q), want.sort(), q)
  assert.equal(ask('今天有哪些待办？').now, '2026-12-31 00:15')
})
test('待办查询的总数覆盖 12 条之外的结果，支持项目过滤，不用全局概览代替局部计数', () => {
  const data = [
    { id: 'a', title: '海松计划', kind: 'project', status: 'active' },
    ...Array.from({ length: 40 }, (_, i) =>
      task('测试' + i, { projectId: i % 2 ? 'a' : 'b', dueDate: '2027-01-04', planDate: '2027-01-06' }),
    ),
  ]
  const res = ask('海松计划项目下周有多少待办？', data)
  assert.equal(res.workspace.taskQuery.total, 20)
  assert.equal(res.workspace.taskQuery.from, '2027-01-04')
  assert.equal(res.workspace.taskQuery.through, '2027-01-10')
  assert.equal(res.workspace.overview.activeTasks, 40)
  assert.equal(res.truncated, true)
  assert.ok(res.records.filter((r) => r.kind === 'task').every((r) => r.projectId === 'a'))
  assert.ok(res.records.some((r) => r.id === 'a'))
  const empty = ask('今天有哪些待办？', data)
  assert.equal(empty.workspace.taskQuery.total, 0)
  assert.equal(empty.truncated, false)
  assert.deepEqual(empty.records, [])
})

test('Agent 按提醒时刻匹配手动和自动通知，不会将明天的任务提前计入今天的待办', () => {
  const lead = {
    time: '2026-12-31T23:55',
    eventAt: '2027-01-01T00:10',
    minutes: 15,
    label: '提前 15 分钟',
    status: 'pending',
    id: 'private-queue',
    error: 'private-delivery-error',
  }
  const data = [
    task('准备资料', {
      planDate: '2027-01-01',
      planTime: '00:10',
      autoReminders: [
        { ...lead, time: '2026-12-31T00:10', label: '提前 24 小时', minutes: 1440, status: 'sent' },
        lead,
      ],
      notifyChannelIds: ['private-channel'],
    }),
    task('提交文件', {
      planDate: '2027-01-01',
      planTime: '00:10',
      remindAt: '2026-12-31T22:30',
      reminder: { id: 'private-id', status: 'pending', error: 'private-error' },
      autoReminders: [lead],
    }),
    task('另约', { planDate: '2027-01-01', autoRemind: false }),
  ]
  const alarms = ask('今天有几次提醒？', data)
  assert.equal(alarms.workspace.taskQuery.total, 2)
  assert.equal(alarms.workspace.taskQuery.reminderCount, 4)
  assert.deepEqual(
    alarms.records.map((r) => r.id),
    ['准备资料', '提交文件'],
  )
  assert.deepEqual(
    alarms.records[1].matchingReminders.map(({ time, source }) => [time, source]),
    [
      ['2026-12-31T22:30', 'manual'],
      ['2026-12-31T23:55', 'auto'],
    ],
  )
  assert.equal(alarms.records[0].autoReminders[0].status, 'sent')
  assert.equal(alarms.records[0].planTime, '00:10')
  assert.equal(alarms.workspace.activeTasks.find((r) => r.id === '准备资料').autoReminders[1].time, lead.time)
  assert.ok(!JSON.stringify(alarms).includes('private-'))
  assert.ok(!JSON.stringify(contextFor(data, '查一下几点提醒', '提交文件', now)).includes('private-'))
  assert.equal(ask('今天有哪些自动提醒？', data).workspace.taskQuery.reminderCount, 3)
  assert.equal(ask('今天有哪些手动提醒？', data).workspace.taskQuery.reminderCount, 1)
  assert.equal(ask('明天有哪些提醒？', data).workspace.taskQuery.reminderCount, 0)
  for (const request of ['今天有哪些待办？', '今天有什么日程？']) {
    const result = ask(request, data)
    assert.deepEqual(
      result.records.map((r) => r.id),
      ['提交文件'],
    )
    assert.equal(result.workspace.overview.todayOrOverdueTasks, 1)
  }
  assert.equal(ask('明天有哪些任务？', data).workspace.taskQuery.total, 3)
})

test('按提醒日查询项目与里程碑，不重复计算项目，不混入待办总数', () => {
  const lead = { time: '2026-12-31T09:00', eventAt: '2027-01-03T09:00', minutes: 4320, status: 'pending' }
  const project = { id: 'a', title: '海松', kind: 'project', status: 'active', autoReminders: [lead] }
  const data = [
    project,
    { ...project, id: 'b', title: '白桦' },
    { ...project, id: 'm', title: '一期', kind: 'milestone', projectId: 'a' },
    task('发送', { projectId: 'a', planDate: '2027-01-01', autoReminders: [lead] }),
  ]
  const all = ask('今天有哪些提醒？', data)
  assert.equal(all.workspace.taskQuery.reminderCount, 4)
  assert.equal(all.workspace.taskQuery.total, 1)
  const scoped = ask('海松项目今天有哪些提醒？', data)
  assert.equal(scoped.workspace.taskQuery.reminderCount, 3)
  assert.deepEqual(scoped.records.map((r) => r.id).sort(), ['a', 'm', '发送'])
  assert.ok(scoped.records.every((r) => r.matchingReminders[0].time === lead.time))
  for (const [kind, count] of [
    ['待办', 1],
    ['项目', 2],
    ['里程碑', 1],
    ['项目和里程碑', 3],
  ]) {
    assert.equal(ask('今天有哪些' + kind + '提醒？', data).workspace.taskQuery.reminderCount, count)
  }
  assert.deepEqual(ask('今天有哪些待办？', data).records, [])
})

test('跨日期查询提醒只展示范围内的匹配时刻，统计含被截断的待办', () => {
  const data = Array.from({ length: 17 }, (_, i) =>
    task(String(i), {
      planDate: '2027-01-02',
      autoReminders: [{ time: '2027-01-01T08:00' }, { time: '2027-01-02T07:45' }],
      remindAt: '2027-01-01T18:00',
    }),
  )
  const result = ask('明天有哪些手动和自动提醒？', data)
  assert.equal(result.workspace.taskQuery.total, 17)
  assert.equal(result.workspace.taskQuery.reminderCount, 34)
  assert.equal(result.truncated, true)
  for (const { matchingReminders } of result.records)
    assert.deepEqual(
      matchingReminders.map((r) => r.time),
      ['2027-01-01T08:00', '2027-01-01T18:00'],
    )
})
test('写入、点选目标、仅附件和跨模块查询继续使用原有上下文', () => {
  const move = ask('把跨天待办改到明天')
  assert.equal(move.workspace.taskQuery, undefined)
  assert.equal(move.records[0].id, '跨天')
  assert.equal(contextFor(rows, '明天有哪些任务', '跨天', now).records[0].id, '跨天')
  assert.equal(ask('根据附件明天有哪些待办？', rows, { hasFiles: true }).workspace, undefined)
  assert.equal(ask('列出我本周的学习任务和复习卡片').workspace.taskQuery, undefined)
})

test('有明确范围或标签的查询依据整段语义去重，查询计划完成不能当成已经完成', () => {
  const data = [
    task('查收邮件', { planDate: '2027-01-04', dueDate: '2027-01-05', tags: ['ＡＢ', '寄送'] }),
    task('整理资料', { planDate: '2027-01-06', tags: ['ab'] }),
    task('月底', { planDate: '2027-01-08', tags: ['寄送'] }),
  ]
  const list = (q) =>
    ask(q, data)
      .records.map((r) => r.id)
      .sort()
  assert.deepEqual(list('从下周一到周三需要完成的任务有哪些？'), ['查收邮件', '整理资料'].sort())
  assert.deepEqual(list('下周一和周五分别有什么待办？'), ['查收邮件', '月底'].sort())
  assert.deepEqual(list('下周 #ab 的待办有哪些？'), ['查收邮件', '整理资料'].sort())
  assert.deepEqual(list('下周 #ab #寄送 有几项任务？'), ['查收邮件'])
  assert.equal(ask('查收邮件这项任务已完成', data).workspace.taskQuery, undefined)
  assert.equal(ask('1月32日有什么待办？', data).workspace.taskQuery, undefined)
})

test('中文相对天数、自然月、季度、年份与跨周范围不扩大到所有待办', () => {
  const queries = [
    ['近三天有什么待办？', '2026-12-29', '2026-12-31'],
    ['最近一周完成了几件任务？', '2026-12-25', '2026-12-31'],
    ['未来两周有多少项待办？', '2026-12-31', '2027-01-13'],
    ['去年完成了多少件任务？', '2025-01-01', '2025-12-31'],
    ['今年还有几项待办？', '2026-01-01', '2026-12-31'],
    ['明年二月的任务有哪些？', '2027-02-01', '2027-02-28'],
    ['2028年2月有哪些任务？', '2028-02-01', '2028-02-29'],
    ['下季度有多少待办？', '2027-01-01', '2027-03-31'],
    ['从上周到下周有哪些日程？', '2026-12-21', '2027-01-10'],
    ['12月30号到1月5号哪些任务要完成？', '2026-12-30', '2027-01-05'],
    ['本月31日有什么任务？', '2026-12-31', '2026-12-31'],
    ['下个月3日有什么安排？', '2027-01-03', '2027-01-03'],
  ]
  for (const [text, from, through] of queries) {
    const filter = ask(text).workspace.taskQuery
    assert.equal(filter?.from, from, text)
    assert.equal(filter?.through, through, text)
  }
  for (const text of [
    '2027年2月29日有哪些任务？',
    '最近零天有什么安排？',
    '2027年13月有哪些任务？',
    '下周一之前有什么安排？',
    '从明天到昨天有哪些任务？',
  ])
    assert.equal(ask(text).workspace.taskQuery, undefined, text)
})

test('多日枚举、带标点的标签和显式法定工作日按记录去重，保留调休例外', () => {
  const data = Array.from({ length: 7 }, (_, i) =>
    task(String(i), { planDate: '2027-01-' + String(i + 4).padStart(2, '0'), tags: ['跟进', 'A 港'] }),
  )
  const overrides = {
    enabled: true,
    overrides: [
      { date: '2027-01-05', kind: 'holiday' },
      { date: '2027-01-09', kind: 'makeup' },
    ],
  }
  for (const [text, expected] of [
    ['下周日程有哪些？', '0123456'],
    ['下周一共有几件待办？', '0123456'],
    ['下周一、周三和周日有哪些任务？', '026'],
    ['下周 #跟进，有几件待办？', '0123456'],
    ['下周有多少待办 #“Ａ 港”？', '0123456'],
    ['下周工作日有哪些待办？', '01234'],
    ['下周的法定工作日有哪些任务？', '02345'],
    ['下周休息日有哪些日程？', '16'],
    ['下周末有哪些任务？', '56'],
    ['下周有哪些计划完成的任务？', '0123456'],
  ]) {
    const res = ask(text, data, { holidayCfg: overrides })
    assert.equal(
      res.records
        .map((r) => r.id)
        .sort()
        .join(''),
      expected,
      text,
    )
    assert.equal(res.workspace.taskQuery?.total, expected.length, text)
  }
})

test('同名对象按全半角及英文大小写提示选择，已点选的记录可继续处理', () => {
  const records = [task('a', { title: '出席 Demo' }), task('b', { title: '出席 ＤＥＭＯ' })]
  const result = ask('请取消出席 demo', records)
  assert.deepEqual(result.candidates.sort(), ['a', 'b'])
  const selected = contextFor(records, '请取消出席 demo', 'b', now)
  assert.equal(selected.records[0].id, 'b')
  assert.deepEqual(selected.candidates, [])
})
