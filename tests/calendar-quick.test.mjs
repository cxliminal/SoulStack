import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { solarToLunar } from '../shared/contact-dates.mjs'
import { buildCalendarIndex, buildIcsFeed } from '../shared/calendar.mjs'

test('solarToLunar 农历换算与统一日历聚合（含农历生日与待办）', () => {
  const cny2026 = solarToLunar('2026-02-17') // 2026 春节正月初一
  assert.equal(cny2026.month, 1)
  assert.equal(cny2026.day, 1)
  assert.equal(cny2026.shortLabel, '正月')

  const idx = buildCalendarIndex({
    today: '2026-12-18',
    years: [2026],
    records: [
      {
        id: 't1',
        kind: 'task',
        title: '提交设计稿',
        status: 'active',
        planDate: '2026-12-18',
        dueDate: '2026-12-20',
        remindAt: '2026-12-18T14:30',
      },
      {
        id: 'p1',
        kind: 'person',
        title: '林舟',
        customFields: [
          { fieldId: 'f1', name: '生日', type: 'birthday', value: '农历正月初一', archived: false },
        ],
      },
    ],
    meetings: [{ id: 'm1', title: '周会', status: 'completed', startedAt: '2026-12-18T10:00:00+08:00' }],
    automations: [{ id: 'a1', name: '晚报', status: 'active', nextRunAt: '2026-12-18T21:00:00+08:00' }],
  })

  const dec18 = idx.get('2026-12-18')
  assert.equal(dec18.length, 3) // meeting 10:00, task 14:30, automation 21:00
  assert.equal(dec18[0].time, '10:00')
  assert.equal(dec18[1].time, '14:30')
  assert.equal(idx.get('2026-12-20')[0].subType, 'due')
  assert.equal(idx.get('2026-02-17')[0].layer, 'birthday')
})

test('ICS 导出严格防止 CRLF 注入并执行 RFC 5545 转义与 UTF-8 安全折行', () => {
  const ics = buildIcsFeed({
    today: '2026-12-18',
    records: [
      {
        id: 't-evil',
        kind: 'task',
        title: '正常标题\r\nBEGIN:VALARM\r\nACTION:EMAIL;测试,分号\\反斜杠',
        description: '超长中文描述'.repeat(25),
        status: 'active',
        planDate: '2026-12-19',
      },
    ],
  })
  // Must NOT contain an injected standalone BEGIN:VALARM line!
  assert.equal(ics.includes('\r\nBEGIN:VALARM\r\n'), false)
  assert.ok(ics.includes('正常标题\\nBEGIN:VALARM\\nACTION:EMAIL\\;测试\\,分号\\\\反斜杠'))
  // Every physical line must be <= 75 UTF-8 bytes
  const encoder = new TextEncoder()
  for (const line of ics.split('\r\n')) {
    assert.ok(encoder.encode(line).length <= 75, `Line exceeded 75 bytes: ${line}`)
  }
})

test('HTTP 接口：/api/quick/summary、/api/menubar/status 与 /api/calendar.ics 跨站拦截', async (t) => {
  const { pool, close } = await fixture()
  const server = appFor(pool).listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const port = server.address().port
  const base = `http://127.0.0.1:${port}`
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    await close()
  })

  await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'create', changes: { title: '快捷待办检查', planDate: '2026-12-18' } }),
  )

  const sumRes = await fetch(`${base}/api/quick/summary`)
  assert.equal(sumRes.status, 200)
  const summary = await sumRes.json()
  assert.equal(
    summary.todayTasks.some((t) => t.title === '快捷待办检查'),
    true,
  )
  assert.ok(summary.dayInfo)

  const barRes = await fetch(`${base}/api/menubar/status`)
  assert.equal(barRes.status, 200)
  const bar = await barRes.json()
  assert.equal(typeof bar.supported, 'boolean')

  // Cross-site ICS download must be blocked with 403
  const crossRes = await fetch(`${base}/api/calendar.ics`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })
  assert.equal(crossRes.status, 403)

  // Same-origin ICS download succeeds
  const okIcs = await fetch(`${base}/api/calendar.ics`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })
  assert.equal(okIcs.status, 200)
  assert.match(await okIcs.text(), /BEGIN:VCALENDAR/)
})

test('菜单栏统计北京当天仅设提醒和逾期的待办，同任务不重复，回收站计划不提示复习', async (t) => {
  const { DateTime } = await import('luxon')
  const { quickSummary } = await import('../server/quick.mjs')
  const { pool, close } = await fixture()
  t.after(close)
  await pool.query(`
    INSERT INTO tasks(title,"planDate") VALUES ('仅提醒',NULL),('计划和提醒','2026-12-20'),('明日',NULL),('逾期','2026-12-19');
    INSERT INTO reminders("taskId","scheduledAt",zone)
      SELECT id, CASE WHEN title='明日' THEN '2026-12-20 16:00Z'::timestamptz ELSE '2026-12-19 16:01Z'::timestamptz END,'Asia/Shanghai'
      FROM tasks WHERE title <> '逾期';
    INSERT INTO learning_plans(title,"deletedAt") VALUES ('暂存',now());
    INSERT INTO learning_cards("planId",title,front,back,"nextReviewDate") SELECT id,'卡','问','答','2026-12-17' FROM learning_plans;`)
  const result = await quickSummary(
    pool,
    DateTime.fromISO('2026-12-20T08:00:00+08:00', { zone: 'Asia/Shanghai' }),
  )
  assert.equal(result.todayCount, 3)
  assert.equal(result.dueCards, 0)
  assert.deepEqual(result.todayTasks.map((r) => r.title).sort(), ['仅提醒', '计划和提醒', '逾期'].sort())
})

test('ICS 保留不同的计划和提醒日、项目与学习目标、会议真实时长、跨年农历生日，不重复导出同一天的提醒和截止', () => {
  const records = [
    {
      id: 't',
      kind: 'task',
      title: '提交文档',
      status: 'active',
      planDate: '2026-01-02',
      dueDate: '2026-01-04',
      remindAt: '2026-01-04T09:00',
    },
    { id: 'p', kind: 'project', title: '交付目标', status: 'active', dueDate: '2026-01-31' },
    { id: 'l', kind: 'learningPlan', title: '阅读', status: 'active', targetDate: '2026-03-01' },
    { id: 'r', kind: 'learningCard', title: '一', planId: 'l', nextReviewDate: '2025-12-30' },
    {
      id: 'u',
      kind: 'person',
      title: '小王',
      customFields: [{ fieldId: 'x', type: 'birthday', name: '生日', value: '农历腊月初一' }],
    },
  ]
  const meetings = [
    {
      id: 'm',
      title: '跨夜周会',
      startedAt: '2026-01-03T15:50:00Z',
      durationSeconds: 2700,
      status: 'completed',
    },
    { id: 'skip', title: '取消的会', startedAt: '2026-01-03T10:10:00Z', status: 'cancelled' },
  ]
  const opt = { records, today: '2026-01-01', meetings }
  const idx = buildCalendarIndex(opt)
  const ics = buildIcsFeed(opt)
  assert.equal(idx.get('2026-01-04').filter((e) => e.recordId === 't').length, 1)
  assert.equal(idx.get('2026-01-04')[0].time, '09:00')
  assert.ok(!ics.includes('取消的会'))
  assert.ok(ics.includes('DTEND;TZID=Asia/Shanghai:20260104T003500'))
  for (const line of [
    'DTSTART;VALUE=DATE:20260102',
    'DTSTART;TZID=Asia/Shanghai:20260104T090000',
    '交付目标',
    '阅读',
    '间隔复习',
    'bday-u-x-2026-01',
  ])
    assert.ok(ics.includes(line), line)
  assert.equal(ics.match(/UID:task-/g)?.length, 2)
})
