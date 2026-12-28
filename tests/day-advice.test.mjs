import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { summarizeDay } from '../server/day-advice.mjs'
import {
  asksForDayAdvice,
  dayQuestion,
  isLocalDayRequest,
  localDayOffset,
  tomorrowQuestion,
} from '../shared/day-agenda.mjs'
import { chat } from '../server/chat.mjs'
import { conversationList } from '../server/attachments.mjs'
import { planningSnapshot } from '../server/planning.mjs'
import { fixture } from './fixture.mjs'
import { one, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'

const now = DateTime.fromISO('2099-01-05T01:30:00Z', { zone: 'UTC' })
const date = '2099-01-05'
const task = (id, attrs = {}) => ({ id, title: id, status: 'active', ...attrs })

test('日程建议只接收独立问题，不能截走编辑、引用、多意图或普通查询', () => {
  assert.ok(isLocalDayRequest({ text: '  ' + dayQuestion + '\n' }))
  assert.equal(localDayOffset({ text: dayQuestion }), 0)
  for (const text of [tomorrowQuestion, '明天先做什么？', ' 我明日应该优先做什么 '])
    assert.equal(localDayOffset({ text }), 1)
  for (const extra of [
    { channel: 'voice' },
    { agentMode: 'work' },
    { agentMode: 'native' },
    { focusId: 'record' },
    { noteId: 'page' },
    { attachments: [{}] },
    { reuseFrom: 'other-turn' },
  ]) {
    for (const text of [dayQuestion, tomorrowQuestion])
      assert.equal(isLocalDayRequest({ text, ...extra }), false)
  }
  for (const text of ['今天先做什么？', '我今天应该先做什么', '今日优先做什么?', dayQuestion])
    assert.ok(asksForDayAdvice(text), text)
  for (const text of [
    '今天有哪些待办？',
    '添加今天先做什么',
    '今天先做什么？再把周报改到周五',
    '明天先做什么？提醒我十点出发',
    '明天有哪些待办？',
    '明天和今天先做什么',
    '“今天先做什么”',
  ])
    assert.equal(asksForDayAdvice(text), false, text)
})

test('跨年查看明天，保留早间冲突，今天未完成的事项不自动顺延', () => {
  const tomorrow = '2027-01-01'
  const current = DateTime.fromISO('2026-12-31T15:30:00Z', { zone: 'UTC' })
  const tasks = [
    task('当天事项', { planDate: '2026-12-31', priority: 'high' }),
    task('过期事项', { dueDate: '2026-12-30' }),
    task('开年准备', { dueDate: tomorrow, priority: 'high', estimateMinutes: 45 }),
    task('不改期', { planDate: '2026-12-31', estimateMinutes: 20, remindAt: tomorrow + 'T11:10' }),
  ]
  const calendar = {
    hours: { workdaysOnly: false },
    blocks: [{ id: 'b', date: tomorrow, start: '09:00', end: '09:45' }],
    meetings: [{ id: 'c', startedAt: '2026-12-31T23:55:00+08:00', endedAt: tomorrow + 'T09:15:00+08:00' }],
  }
  const result = summarizeDay(tasks, calendar, current, 1)
  assert.match(result, /明天（2027-01-01）有 2 项/)
  assert.match(result, /1 处日程重叠.*09:00–09:15/)
  assert.match(result, /开年准备（明天截止，高优先级，预计 45 分钟）/)
  assert.match(result, /不改期.*11:10 提醒.*今天已安排，明天不重复排程/)
  assert.match(result, /建议在 09:45–10:30 处理「开年准备」/)
  assert.doesNotMatch(result, /过期事项|当天事项|比计划晚|没有空档/)
})

test('本地计划区分错过计划与截止，合并占用、避开午休和过去时间并指出冲突', () => {
  const tasks = [
    task('晚些提醒', { remindAt: date + 'T15:00' }),
    task('明天才做', { planDate: '2099-01-06' }),
    task('今日交付', { dueDate: date, estimateMinutes: 360 }),
    task('走查流程', { planDate: '2099-01-03', dueDate: '2099-01-08' }),
    task('去年清单', { dueDate: '2098-12-29' }),
  ]
  const calendar = {
    hours: { workdaysOnly: false },
    blocks: [
      { id: 'a', date, start: '10:00', end: '11:00' },
      { id: 'b', date, start: '10:40', end: '11:30' },
    ],
    meetings: [{ id: 'c', startedAt: date + 'T14:00:00+08:00', endedAt: date + 'T15:00:00+08:00' }],
  }
  const result = summarizeDay(tasks, calendar, now)
  assert.match(result, /还有 4 项/)
  assert.match(result, /1\. 去年清单（2098-12-29 已过截止日）/)
  assert.match(result, /2\. 走查流程（比计划晚 2 天）/)
  assert.match(result, /3\. 今日交付（今天截止，预计 360 分钟）/)
  assert.doesNotMatch(result, /明天才做|晚些提醒/)
  assert.match(result, /1 处日程重叠.*10:40–11:00/)
  assert.match(result, /300 分钟.*09:30–10:00、11:30–12:00/)
  assert.match(result, /今日交付.*拆成几步/)
  assert.match(summarizeDay([], calendar, now.plus({ hours: 10 })), /已经没有空档/)
})

test('建议连续空档，避开定点待办、关联块、会议和午休，保留原日历', () => {
  const tasks = [
    task('确认展位', { planDate: date, priority: 'high', estimateMinutes: 45 }),
    task('现场接待', { planDate: date, planTime: '10:00' }),
    task('已经安排', { planDate: date, planTime: '14:00', estimateMinutes: 15 }),
  ]
  const calendar = {
    hours: { workdaysOnly: false, defaultMinutes: 30 },
    blocks: [{ id: 'b', taskId: '已经安排', date, start: '14:00', end: '14:15' }],
    meetings: [{ id: 'm', startedAt: date + 'T10:30:00+08:00', endedAt: date + 'T11:30:00+08:00' }],
  }
  const original = structuredClone({ tasks, calendar })
  const result = summarizeDay(tasks, calendar, now)
  assert.match(result, /建议在 13:00–13:45 处理「确认展位」/)
  assert.match(result, /按每项 30 分钟预留/)
  assert.doesNotMatch(result, /重叠/)
  assert.deepEqual({ tasks, calendar }, original)
  assert.doesNotMatch(summarizeDay(tasks.slice(1), calendar, now), /建议在/)
  assert.doesNotMatch(summarizeDay(tasks, calendar, now.plus({ hours: 9 })), /建议在/)
})

test('不猜测时长，不移动其他日期的待办，也不重复推荐已有时间块', () => {
  const tasks = [
    task('过期计划', { planDate: '2099-01-04', estimateMinutes: 20 }),
    task('确认展位', { planDate: date, estimateMinutes: 30 }),
    task('归档', { dueDate: date }),
  ]
  const calendar = {
    hours: { workdaysOnly: false },
    blocks: [{ id: 'b', taskId: '确认展位', date, start: '14:00', end: '14:30' }],
  }
  const advice = summarizeDay(tasks, calendar, now)
  assert.doesNotMatch(advice, /建议在|预留/)
  assert.match(advice, /过期计划.*调整计划日后才能排入今天/)
  assert.doesNotMatch(advice, /确认展位.*调整计划日/)
})

test('查询当日排程保留跨日和录制中会议，排除昨天结束或明天才开始的记录', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  await pool.query(`INSERT INTO meetings (title, status, "startedAt", "endedAt", "durationSeconds") VALUES
    ('跨夜', 'completed', '2099-01-04 23:55+08', '2099-01-05 00:30+08', 0),
    ('导入', 'completed', '2099-01-04 23:55+08', '2099-01-04 23:55+08', 360),
    ('录制', 'recording', '2099-01-04 23:55+08', NULL, 0),
    ('前一天', 'completed', '2099-01-04 23:55+08', '2099-01-05 00:00+08', 0),
    ('明天', 'completed', '2099-01-06 00:00+08', '2099-01-06 00:30+08', 0)`)
  await pool.query(`INSERT INTO calendar_blocks (id,title,date,"start","end") VALUES
    (gen_random_uuid(), '今天', '2099-01-05', '09:00', '10:00'),
    (gen_random_uuid(), '明天', '2099-01-06', '09:00', '10:00')`)
  const schedule = await planningSnapshot(pool, date)
  assert.deepEqual(new Set(schedule.meetings.map((m) => m.title)), new Set(['跨夜', '导入', '录制']))
  assert.deepEqual(
    schedule.blocks.map((b) => b.title),
    ['今天'],
  )
  const all = await planningSnapshot(pool)
  assert.equal(all.meetings.length, 5)
  assert.equal(all.blocks.length, 2)
})

test('确认发送计划问题后在本机答复，不调用模型、不写日历、不创建提案', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const create = (title, changes) =>
    tx(pool, (db) =>
      mutate(db, {
        kind: 'task',
        op: 'create',
        changes: { title, ...changes },
      }),
    )
  const first = await create('确认布展', {
    planDate: date,
    priority: 'high',
    estimateMinutes: 45,
    description: '无关隐私',
  })
  const second = await create('退还工具', { remindAt: date + 'T14:35' })
  const tomorrowTask = await create('今天之外', { dueDate: '2099-01-06', estimateMinutes: 30 })
  let calls = 0
  const model = async () => {
    calls++
    return { summary: '常规对话', actions: [] }
  }
  const answer = await chat(pool, { text: dayQuestion }, model, now)
  assert.equal(calls, 0)
  assert.equal(answer.status, 'ready')
  assert.match(answer.summary, /确认布展.*高优先级.*45 分钟/)
  assert.match(answer.summary, /退还工具.*14:35/)
  assert.doesNotMatch(answer.summary, /今天之外|无关隐私/)
  assert.equal(answer.dayPlan.date, date)
  assert.equal(answer.dayPlan.time, '09:30')
  assert.deepEqual(answer.dayPlan.slot, {
    taskId: first.record.id,
    taskVersion: first.record.version,
    preferencesVersion: (await planningSnapshot(pool, date)).preferencesVersion,
    start: '09:35',
    end: '10:20',
  })
  assert.deepEqual(
    answer.dayPlan.priorities.map((task) => task.id),
    [first.record.id, second.record.id],
  )
  assert.doesNotMatch(JSON.stringify(answer.dayPlan), /今天之外|无关隐私/)
  const tomorrowAnswer = await chat(pool, { text: tomorrowQuestion }, model, now)
  assert.equal(calls, 0)
  assert.equal(tomorrowAnswer.dayPlan.date, '2099-01-06')
  assert.equal(tomorrowAnswer.dayPlan.generatedOn, date)
  assert.equal(tomorrowAnswer.dayPlan.time, '09:30')
  assert.equal(tomorrowAnswer.dayPlan.slot.taskId, tomorrowTask.record.id)
  assert.equal(tomorrowAnswer.dayPlan.slot.start, '09:00')
  assert.match(tomorrowAnswer.summary, /今天之外（明天截止，预计 30 分钟）/)
  assert.doesNotMatch(tomorrowAnswer.summary, /确认布展|退还工具|无关隐私/)
  assert.equal((await one(pool, 'SELECT COUNT(*)::int AS count FROM calendar_blocks')).count, 0)
  assert.equal((await one(pool, 'SELECT COUNT(*)::int AS count FROM proposals')).count, 0)
  assert.equal((await one(pool, 'SELECT COUNT(*)::int AS count FROM tasks WHERE version <> 1')).count, 0)
  const next = await chat(pool, { text: '今天先做什么？请根据刚才的文件给出建议。' }, model, now)
  assert.equal(calls, 1)
  assert.equal(next.summary, '常规对话')
  await pool.query('UPDATE tasks SET title = $1 WHERE id = $2', ['新的标题', first.record.id])
  const history = await conversationList(pool)
  assert.deepEqual(history.find((c) => c.id === answer.id).dayPlan, answer.dayPlan)
  assert.deepEqual(history.find((c) => c.id === tomorrowAnswer.id).dayPlan, tomorrowAnswer.dayPlan)
  assert.equal('dayPlan' in history.find((c) => c.id === next.id), false)
})
