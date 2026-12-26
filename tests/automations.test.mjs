import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { tx, one } from '../server/db.mjs'
import { mutate, records } from '../server/store.mjs'
import { decideBatch } from '../server/chat.mjs'
import {
  buildRRule,
  describeRRule,
  nextOccurrence,
  parseRRule,
  validateRRule,
} from '../shared/automations.mjs'
import { buildAutomationSnapshot } from '../server/automation-snapshot.mjs'
import {
  automationsState,
  executeAutomation,
  manageAutomation,
  manageAutomationRun,
} from '../server/automations.mjs'
import { tickAutomations } from '../server/worker.mjs'

test('RRULE 解析、校验、中文描述与北京时间下次触发计算（含月末顺延与防高频限制）', () => {
  assert.ok(validateRRule('FREQ=MINUTELY;INTERVAL=2')) // < 5 min rejected
  assert.equal(validateRRule('FREQ=MINUTELY;INTERVAL=5'), null)
  assert.equal(
    describeRRule('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=45'),
    '每个工作日 09:45',
  )
  assert.equal(
    describeRRule('RRULE:FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=31;BYHOUR=20;BYMINUTE=0'),
    '每年 12 月 31 日 20:00',
  )

  const built = buildRRule({ freq: 'WEEKLY', byDay: ['SU'], byHour: 21, byMinute: 30 })
  assert.equal(built, 'RRULE:FREQ=WEEKLY;BYDAY=SU;BYHOUR=21;BYMINUTE=30')
  assert.equal(parseRRule(built).byHour, 21)

  // Friday 2026-12-18 10:00 Beijing -> next weekday 09:45 is Monday 2026-12-21 09:45
  const fri = DateTime.fromISO('2026-12-18T10:00:00', { zone: 'Asia/Shanghai' }).toJSDate()
  const nextWorkday = nextOccurrence('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=45', fri)
  assert.equal(
    DateTime.fromJSDate(nextWorkday, { zone: 'Asia/Shanghai' }).toFormat('yyyy-MM-dd HH:mm'),
    '2026-12-21 09:45',
  )

  // Monthly day 31 clamps cleanly to Feb 28 in non-leap year 2027
  const jan31 = DateTime.fromISO('2027-01-31T10:00:00', { zone: 'Asia/Shanghai' }).toJSDate()
  const feb = nextOccurrence('RRULE:FREQ=MONTHLY;BYMONTHDAY=31;BYHOUR=9;BYMINUTE=0', jan31)
  assert.equal(
    DateTime.fromJSDate(feb, { zone: 'Asia/Shanghai' }).toFormat('yyyy-MM-dd HH:mm'),
    '2027-02-28 09:00',
  )
})

test('确定性真实数据快照按实际完成时间归期，统计学习与逾期数据且提供可追溯源链接', async () => {
  const { pool, close } = await fixture()
  try {
    const now = DateTime.fromISO('2026-12-18T15:00:00', { zone: 'Asia/Shanghai' })
    const oldTask = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'task',
          op: 'create',
          changes: { title: '上周建的但本周完成的任务', planDate: '2026-12-10' },
        }),
      )
    ).record
    await tx(pool, (db) =>
      mutate(db, { kind: 'task', op: 'complete', id: oldTask.id, version: oldTask.version }),
    )
    // Backdate createdAt to last week while completedAt is today
    await pool.query(
      `UPDATE tasks SET "createdAt"='2026-12-09T02:00:00Z', "completedAt"='2026-12-18T03:00:00Z' WHERE id=$1`,
      [oldTask.id],
    )
    const overdue = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'task', op: 'create', changes: { title: '逾期待办', dueDate: '2026-12-15' } }),
      )
    ).record
    const plan = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningPlan', op: 'create', changes: { title: 'Rust 学习' } }),
      )
    ).record
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'learningEntry',
        op: 'create',
        changes: { planId: plan.id, title: '今日学习笔记', studiedOn: '2026-12-18', durationMinutes: 40 },
      }),
    )

    const snap = await tx(
      pool,
      (db) =>
        buildAutomationSnapshot(
          db,
          { dataScopes: ['tasks', 'learning', 'receipts'], timeWindow: 'this_week' },
          now,
        ),
      false,
    )
    assert.equal(snap.metrics.tasks.completedInWindow, 1)
    assert.equal(snap.metrics.tasks.overdueOpen, 1)
    assert.equal(snap.metrics.learning.studyMinutesInWindow, 40)
    assert.ok(snap.sourceLinks.some((l) => l.id === oldTask.id))
    assert.ok(snap.sourceLinks.some((l) => l.id === overdue.id))
    assert.ok(snap.sourceLinks.some((l) => l.id === plan.id))
  } finally {
    await close()
  }
})

test('自动化部分更新模板标识时保留已有调度配置', async () => {
  const { pool, close } = await fixture()
  try {
    const now = DateTime.fromISO('2026-12-18T10:00:00', { zone: 'Asia/Shanghai' })
    const created = await tx(pool, (db) =>
      manageAutomation(
        db,
        {
          op: 'create',
          changes: {
            name: '动态报告',
            prompt: '按日期生成报告',
            rrule: 'RRULE:FREQ=DAILY;BYHOUR=19;BYMINUTE=0',
            actionMode: 'readonly',
            dataScopes: ['tasks', 'projects', 'learning', 'people', 'memory', 'receipts'],
            timeWindow: 'this_month',
            notificationPolicy: 'on_findings',
            autoArchive: true,
            templateId: null,
          },
        },
        now,
      ),
    )
    const updated = await tx(pool, (db) =>
      manageAutomation(
        db,
        {
          op: 'update',
          id: created.automation.id,
          version: created.automation.version,
          changes: { templateId: 'dynamic_daily_reports' },
        },
        now,
      ),
    )
    assert.equal(updated.automation.templateId, 'dynamic_daily_reports')
    assert.deepEqual(updated.automation.dataScopes, ['tasks', 'projects', 'learning', 'people', 'memory', 'receipts'])
    assert.equal(updated.automation.timeWindow, 'this_month')
    assert.equal(updated.automation.autoArchive, true)
    assert.equal(updated.automation.rrule, 'RRULE:FREQ=DAILY;BYHOUR=19;BYMINUTE=0')
  } finally {
    await close()
  }
})

test('Cron 独立线程 vs Heartbeat 复用线程、无发现自动静默归档、以及提案联动批量审批', async () => {
  const { pool, close } = await fixture()
  try {
    const now = DateTime.fromISO('2026-12-18T10:00:00', { zone: 'Asia/Shanghai' })
    const overdue = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'task',
          op: 'create',
          changes: { title: '整理季度总结', planDate: '2026-12-16', dueDate: '2026-12-16' },
        }),
      )
    ).record

    // 1. Heartbeat automation with autoArchive + on_findings
    const hb = (
      await tx(pool, (db) =>
        manageAutomation(
          db,
          {
            op: 'create',
            changes: {
              name: '学习防停滞巡检',
              prompt: '检查是否有停滞项，无异常保持安静。',
              kind: 'heartbeat',
              rrule: 'RRULE:FREQ=DAILY;BYHOUR=19;BYMINUTE=0',
              actionMode: 'readonly',
              dataScopes: ['tasks', 'learning'],
              timeWindow: 'today',
              notificationPolicy: 'on_findings',
              autoArchive: true,
            },
          },
          now,
        ),
      )
    ).automation

    const notifications = []
    const send = async (m) => notifications.push(m)

    // Run 1: no findings -> auto-archived, zero notifications!
    const run1 = await executeAutomation(pool, hb.id, {
      trigger: 'manual',
      now,
      send,
      model: async () => ({
        inboxTitle: '巡检正常',
        inboxSummary: '当前无异常项，保持安静。',
        hasFindings: false,
        sections: [],
        actions: [],
      }),
    })
    assert.equal(run1.status, 'archived')
    assert.equal(run1.archivedReason, 'no_findings')
    assert.equal(notifications.length, 0)

    // Run 2: heartbeat reuses the SAME threadId & notifies when findings exist!
    const run2 = await executeAutomation(pool, hb.id, {
      trigger: 'manual',
      now: now.plus({ hours: 1 }),
      send,
      model: async () => ({
        inboxTitle: '发现 1 条逾期待办',
        inboxSummary: '整理季度总结已逾期 2 天。',
        hasFindings: true,
        sections: [{ heading: '需关注', bullets: ['整理季度总结原计划 2026-12-16'] }],
        actions: [],
      }),
    })
    assert.equal(run2.threadId, run1.threadId)
    assert.equal(run2.status, 'completed')
    assert.equal(notifications.length, 1)

    // 2. Cron automation in propose mode generates approval proposals that execute via decideBatch
    const cronRule = (
      await tx(pool, (db) =>
        manageAutomation(
          db,
          {
            op: 'create',
            changes: {
              name: '每周复盘与顺延建议',
              prompt: '将逾期待办提议顺延到下周一 2026-12-21。',
              kind: 'cron',
              rrule: 'RRULE:FREQ=WEEKLY;BYDAY=SU;BYHOUR=21;BYMINUTE=0',
              actionMode: 'propose',
              dataScopes: ['tasks'],
              timeWindow: 'this_week',
              notificationPolicy: 'always',
              autoArchive: false,
            },
          },
          now,
        ),
      )
    ).automation

    const run3 = await executeAutomation(pool, cronRule.id, {
      trigger: 'manual',
      now,
      send,
      model: async () => ({
        inboxTitle: '本周复盘 · 建议顺延 1 条待办',
        inboxSummary: '已为逾期的「整理季度总结」生成顺延至下周一的提案。',
        hasFindings: true,
        sections: [{ heading: '下周排期', bullets: ['整理季度总结 → 2026-12-21'] }],
        actions: [
          {
            kind: 'task',
            op: 'update',
            targetId: overdue.id,
            evidence: '逾期待办顺延到下周一',
            dependsOn: null,
            changes: { planDate: '2026-12-21' },
          },
        ],
      }),
    })
    assert.equal(run3.status, 'needs_review')
    assert.equal(run3.proposalCount, 1)
    assert.equal(notifications.length, 2)

    // Before approval, task planDate is untouched!
    const beforeTask = (await tx(pool, (db) => records(db), false)).find((r) => r.id === overdue.id)
    assert.equal(beforeTask.planDate, '2026-12-16')

    // Approve generated proposal -> task updates cleanly!
    const prop = await one(pool, 'SELECT id FROM proposals WHERE "conversationId"=$1', [run3.conversationId])
    const approved = await decideBatch(pool, { ids: [prop.id], decision: 'approve' })
    assert.equal(approved.results[0].status, 'executed')
    const afterTask = (await tx(pool, (db) => records(db), false)).find((r) => r.id === overdue.id)
    assert.equal(afterTask.planDate, '2026-12-21')

    // Inbox read/archive operations work cleanly
    await tx(pool, (db) => manageAutomationRun(db, run2.id, { op: 'archive' }))
    await tx(pool, (db) => manageAutomationRun(db, 'all', { op: 'read_all' }))
    const st = await tx(pool, (db) => automationsState(db), false)
    assert.equal(st.runs.find((r) => r.id === run2.id).status, 'archived')
    assert.equal(st.runs.find((r) => r.id === run3.id).status, 'completed')
    assert.equal(st.rules.find((r) => r.id === cronRule.id).lastStatus, 'completed')
    assert.equal(st.unreadCount, 0)
  } finally {
    await close()
  }
})

test('后台调度器到期执行一次并推进 nextRunAt，睡眠错过多期不会雪崩连发', async () => {
  const { pool, close } = await fixture()
  try {
    const t0 = DateTime.fromISO('2026-12-18T08:00:00', { zone: 'Asia/Shanghai' })
    const rule = (
      await tx(pool, (db) =>
        manageAutomation(
          db,
          {
            op: 'create',
            changes: {
              name: '每 15 分钟健康检查',
              prompt: '检查待办状态',
              kind: 'cron',
              rrule: 'FREQ=MINUTELY;INTERVAL=15',
              actionMode: 'readonly',
              dataScopes: ['tasks'],
              timeWindow: 'today',
              notificationPolicy: 'silent',
            },
          },
          t0,
        ),
      )
    ).automation

    let calls = 0
    const mockModel = async () => {
      calls++
      return {
        inboxTitle: `第 ${calls} 次检查`,
        inboxSummary: '正常',
        hasFindings: true,
        sections: [],
        actions: [],
      }
    }

    // Simulate Mac waking up 3 hours later (11:02 Beijing)
    const wake = DateTime.fromISO('2026-12-18T11:02:00', { zone: 'Asia/Shanghai' }).toJSDate()
    const ran = await tickAutomations(pool, { now: wake, model: mockModel, send: async () => {} })
    assert.ok(ran)
    assert.equal(calls, 1)

    // Immediate second tick must NOT fire again (nextRunAt jumped to 11:15)
    const ranAgain = await tickAutomations(pool, { now: wake, model: mockModel, send: async () => {} })
    assert.equal(ranAgain, null)
    assert.equal(calls, 1)

    const fresh = await one(pool, 'SELECT "nextRunAt" FROM automations WHERE id=$1', [rule.id])
    assert.equal(
      DateTime.fromJSDate(new Date(fresh.nextRunAt), { zone: 'Asia/Shanghai' }).toFormat('yyyy-MM-dd HH:mm'),
      '2026-12-18 11:15',
    )
  } finally {
    await close()
  }
})

test('模型目录离线时保留定时失败运行和原始对话，不重复触发，不误记通知时间', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const start = new Date('2027-01-04T00:00:00Z')
  const { automation } = await tx(pool, (db) =>
    manageAutomation(
      db,
      {
        op: 'create',
        changes: {
          name: '晨检',
          prompt: '检查待办',
          rrule: 'FREQ=DAILY;BYHOUR=9',
          notificationPolicy: 'on_error',
        },
      },
      start,
    ),
  )
  let attempts = 0
  const opts = {
    now: new Date('2027-01-04T01:01:00Z'),
    resolveSelection: async () => {
      throw Object.assign(new Error('模型目录离线'), { status: 503 })
    },
    model: async () => assert.fail('引擎不可用时不能运行模型'),
    send: async () => {
      attempts++
      return { skipped: true }
    },
  }
  const runs = await Promise.all([tickAutomations(pool, opts), tickAutomations(pool, opts)])
  const run = runs.find(Boolean)
  assert.equal(runs.filter(Boolean).length, 1)
  assert.equal(run.automationId, automation.id)
  assert.equal(run.status, 'failed')
  assert.match(run.error, /模型目录离线/)
  assert.equal(attempts, 1)
  assert.equal(run.notifiedAt, null)
  assert.equal(
    (await one(pool, 'SELECT status FROM conversations WHERE id=$1', [run.conversationId])).status,
    'failed',
  )
  assert.equal(await tickAutomations(pool, opts), null)
})

test('调度保持既有相位，睡眠跨日、跨周不重排，拒绝无效或被忽略的规则字段', () => {
  const next = (rule, last, now) => {
    const options = { anchor: new Date(last + '+08:00') }
    return DateTime.fromJSDate(nextOccurrence(rule, new Date(now + '+08:00'), 'Asia/Shanghai', options), {
      zone: 'Asia/Shanghai',
    }).toFormat('yyyy-MM-dd HH:mm')
  }
  assert.equal(next('FREQ=MINUTELY;INTERVAL=17', '2027-01-04T23:48', '2027-01-05T00:05'), '2027-01-05 00:22')
  assert.equal(
    next('FREQ=HOURLY;INTERVAL=3;BYMINUTE=15', '2027-01-04T09:15', '2027-01-04T14:44'),
    '2027-01-04 15:15',
  )
  assert.equal(
    next('FREQ=DAILY;INTERVAL=2;BYHOUR=8', '2027-01-04T08:00', '2027-01-05T07:00'),
    '2027-01-06 08:00',
  )
  assert.equal(
    next('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE', '2027-01-04T09:00', '2027-01-12T10:00'),
    '2027-01-18 09:00',
  )
  assert.equal(
    next('FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=31', '2027-01-31T09:00', '2027-02-01T10:00'),
    '2027-03-31 09:00',
  )
  for (const raw of [
    'FREQ=DAILY;COUNT=1',
    'FREQ=DAILY;FREQ=HOURLY',
    'FREQ=MONTHLY;BYMONTH=5',
    'FREQ=DAILY;BYHOUR=1e1',
    'FREQ=HOURLY;BYDAY=MO',
    'FREQ=WEEKLY;BYDAY=TU,,FR',
  ]) {
    assert.ok(validateRRule(raw), raw)
  }
})

test('日报按真实状态变更归期，跨年生日从人脉读取，新计划与刚完成专注的计划不误报停滞', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const write = (kind, changes) =>
    tx(pool, (db) => mutate(db, { kind, op: 'create', changes })).then((r) => r.record)
  const today = DateTime.now().setZone('Asia/Shanghai')
  const project = await write('project', { title: '项目', status: 'completed' })
  const milestone = await write('milestone', { title: '节点', status: 'completed', projectId: project.id })
  const task = await write('task', { title: '放弃', status: 'cancelled' })
  for (const [item, key] of [
    [project, 'completedAt'],
    [milestone, 'completedAt'],
    [task, 'cancelledAt'],
  ]) {
    assert.ok(item[key], key)
    const changed = await tx(pool, (db) =>
      mutate(db, { ...item, op: 'update', changes: { title: '改标题' } }),
    )
    assert.equal(changed.record[key], item[key])
  }
  const contact = await write('person', {
    title: '阿冉',
    customFields: [{ name: '生日', value: '1995-01-03' }],
  })
  const nextYear = DateTime.fromISO('2026-12-31T23:00', { zone: 'Asia/Shanghai' })
  const people = await buildAutomationSnapshot(pool, { dataScopes: ['people'] }, nextYear)
  assert.equal(people.metrics.people.upcomingBirthdays14d, 1)
  assert.equal(people.sourceLinks.find((item) => item.id === contact.id).date, '2027-01-03')
  assert.match(people.records[0].upcomingBirthday, /3 天后/)
  const plan = await write('learningPlan', { title: '新建' })
  const fresh = await buildAutomationSnapshot(pool, { dataScopes: ['learning'] }, today)
  assert.equal(fresh.metrics.learning.stalledPlans, 0)
  const later = today.plus({ days: 10 })
  const { startFocus, controlFocus } = await import('../server/focus.mjs')
  const session = await tx(pool, (db) =>
    startFocus(db, { planId: plan.id, mode: 'stopwatch' }, later.minus({ minutes: 25 })),
  )
  await tx(pool, (db) =>
    controlFocus(db, { id: session.id, version: session.version, action: 'finish' }, later),
  )
  const work = await tx(pool, (db) =>
    startFocus(db, { mode: 'stopwatch', label: 'PPT 美化' }, later.minus({ minutes: 15 })),
  )
  await tx(pool, (db) =>
    controlFocus(db, { id: work.id, version: work.version, action: 'finish' }, later),
  )
  const snap = await buildAutomationSnapshot(pool, { dataScopes: ['learning'] }, later)
  assert.equal(snap.metrics.learning.focusSessionsInWindow, 1)
  assert.equal(snap.metrics.learning.stalledPlans, 0)
  assert.equal(snap.metrics.learning.studyMinutesInWindow, 25)
})

test('慢模型回包不能改写已中断的运行，也不能在规则暂停后发出旧报告或新增审批', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const now = new Date('2027-02-10T01:00:00Z')
  const { automation } = await tx(pool, (db) =>
    manageAutomation(
      db,
      {
        op: 'create',
        changes: {
          name: '复盘',
          prompt: '提议下一步',
          rrule: 'FREQ=DAILY;BYHOUR=19',
          notificationPolicy: 'always',
          actionMode: 'propose',
        },
      },
      now,
    ),
  )
  const send = async () => {
    sent++
  }
  let sent = 0
  for (const reason of ['timeout', 'pause']) {
    const result = await executeAutomation(pool, automation.id, {
      trigger: 'manual',
      now,
      send,
      model: async () => {
        if (reason === 'timeout') {
          await tickAutomations(pool, {
            now: new Date(+now + 11 * 60000),
            send,
            model: async () => assert.fail('不应重跑'),
          })
        } else {
          await tx(pool, (db) =>
            manageAutomation(db, { op: 'pause', id: automation.id, version: automation.version }, now),
          )
        }
        return {
          inboxTitle: '旧报告',
          inboxSummary: '不应发送',
          hasFindings: true,
          sections: [],
          actions: [{ kind: 'task', op: 'create', changes: { title: '过期提案' }, evidence: '示例' }],
        }
      },
    })
    assert.equal(result.status, 'failed')
    assert.match(result.error, reason === 'timeout' ? /中断/ : /规则.*变化/)
    const turn = await one(pool, 'SELECT * FROM conversations WHERE id=$1', [result.conversationId])
    assert.equal(turn.status, 'failed')
    assert.equal(turn.error, result.error)
    assert.equal((await one(pool, 'SELECT count(*)::int n FROM proposals')).n, 0)
    assert.equal(sent, 0)
  }
})

test('持续跟进只复用归档线程和同版规则的历史指标，普通模型会话与未授权关联不流入报告', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const now = DateTime.fromISO('2028-01-01T10:00', { zone: 'Asia/Shanghai' })
  const { id } = await one(
    pool,
    `INSERT INTO chat_threads(title,provider,"cliSessionId","cliSessions")
     VALUES ('私有对话','codex','private-context','{"codex":"private-context"}') RETURNING id`,
  )
  const write = (kind, changes) =>
    tx(pool, (db) => mutate(db, { kind, op: 'create', changes })).then((r) => r.record)
  const plan = await write('learningPlan', { title: '未授权学习内容' })
  const project = await write('project', { title: '未授权项目' })
  const task = await write('task', { title: '公开任务', planDate: '2028-01-01', learningPlanId: plan.id })
  const manage = (body) => tx(pool, (db) => manageAutomation(db, body, now))
  const { automation } = await manage({
    op: 'create',
    changes: {
      name: '自动检查',
      prompt: '核对今日任务',
      kind: 'heartbeat',
      targetThreadId: id,
      rrule: 'FREQ=DAILY;BYHOUR=9',
      notificationPolicy: 'silent',
      actionMode: 'propose',
      dataScopes: ['tasks'],
    },
  })
  const seen = []
  const model = async (input, selection, opts) => {
    seen.push({ input, selection, opts })
    return {
      sessionId: 'reports-only',
      inboxTitle: '统计',
      inboxSummary: '旧报告不可外带',
      hasFindings: false,
      sections: [],
      actions:
        seen.length === 1
          ? [
              {
                kind: 'task',
                op: 'update',
                targetId: task.id,
                changes: { projectId: project.id },
                evidence: '越范围关联',
              },
              { kind: 'project', op: 'create', changes: { title: '' }, evidence: '无效父项' },
              {
                kind: 'task',
                op: 'create',
                changes: { title: '不应悬空的子项' },
                dependsOn: 1,
                evidence: '依赖父项',
              },
            ]
          : [],
    }
  }
  const run = (n) =>
    executeAutomation(pool, automation.id, { trigger: 'manual', model, now: now.plus({ hours: n }) })
  const first = await run(0)
  assert.equal(first.threadId, id)
  assert.equal(first.proposalCount, 0)
  assert.equal(first.status, 'completed')
  assert.equal(first.report.skippedActions, 3)
  assert.equal(seen[0].opts.sessionId, undefined)
  assert.equal(seen[0].input.previous, undefined)
  assert.ok(!JSON.stringify(seen).includes(plan.id))
  await write('task', { title: '第二条', planDate: '2028-01-01' })
  const second = await run(1)
  assert.equal(second.threadId, id)
  assert.deepEqual(seen[1].input.previous.metrics, first.report.metrics)
  assert.equal(seen[1].input.previous.metrics.tasks.activeToday, 1)
  assert.equal(seen[1].input.metrics.tasks.activeToday, 2)
  assert.ok(!JSON.stringify(seen).match(/旧报告不可外带|private-context|reports-only|未授权/))
  assert.equal(
    (await one(pool, 'SELECT * FROM chat_threads WHERE id=$1', [id])).cliSessions.codex,
    'private-context',
  )
  await manage({
    op: 'update',
    id: automation.id,
    version: automation.version,
    changes: { dataScopes: ['projects'] },
  })
  await run(2)
  assert.equal(seen[2].input.previous, undefined)
  assert.ok(!JSON.stringify(seen[2].input).includes('公开任务'))
})

test('定时报告中延误待办按较早日期展示来源，只过计划日的记录计入延误且不重复', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const now = DateTime.fromISO('2026-12-22T10:00', { zone: 'Asia/Shanghai' })
  await pool.query(`INSERT INTO tasks(title,"planDate","dueDate","inProgress") VALUES
    ('学习','2026-12-21',NULL,true),
    ('复盘','2026-12-20','2026-12-22',false),
    ('交付','2026-12-21','2026-12-18',false)`)
  const snap = await buildAutomationSnapshot(pool, { dataScopes: ['tasks'] }, now)
  assert.equal(snap.metrics.tasks.overdueOpen, 3)
  assert.equal(snap.metrics.tasks.pastPlanOpen, 2)
  assert.equal(snap.metrics.tasks.totalOpen, 3)
  assert.equal(snap.records.length, 3)
  assert.equal(snap.records.find((r) => r.title === '学习').inProgress, true)
  assert.equal(snap.sourceLinks.length, 3)
  assert.ok(snap.sourceLinks.every((s) => s.badge === '已延误'))
  assert.deepEqual(Object.fromEntries(snap.sourceLinks.map((s) => [s.title, s.date])), {
    学习: '2026-12-21',
    复盘: '2026-12-20',
    交付: '2026-12-18',
  })
})

test('多领域报告保留各领域来源，控制样本数量，同时准确展示全部数据的统计和实际停滞对象', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const now = DateTime.fromISO('2028-01-01T10:00', { zone: 'Asia/Shanghai' })
  await pool.query(`INSERT INTO tasks(title,"dueDate") SELECT '逾期'||i,'2027-12-01' FROM generate_series(1,40)i;
    INSERT INTO tasks(title,"planDate") VALUES ('过了计划日但没有截止日','2027-12-01');
    INSERT INTO tasks(title,"planDate") SELECT '今日'||i,'2028-01-01' FROM generate_series(1,12)i;
    INSERT INTO tasks(title,status,"completedAt") SELECT '已完成'||i,'completed','2028-01-01 10:00+08' FROM generate_series(1,12)i;
    INSERT INTO projects(title) SELECT '项目'||i FROM generate_series(1,12)i;`)
  const write = (kind, changes) =>
    tx(pool, (db) => mutate(db, { kind, op: 'create', changes })).then((r) => r.record)
  const contact = await write('person', {
    title: '生日联系人',
    customFields: [{ name: '生日', value: '2000-01-04' }],
  })
  const plan = await write('learningPlan', { title: '学习进度' })
  const snap = await buildAutomationSnapshot(
    pool,
    { dataScopes: ['people', 'learning', 'projects', 'tasks'] },
    now,
  )
  assert.equal(snap.metrics.tasks.overdueOpen, 41)
  assert.equal(snap.metrics.tasks.pastPlanOpen, 1)
  assert.equal(snap.metrics.tasks.completedInWindow, 12)
  assert.ok(snap.records.length <= 24)
  assert.equal(snap.records.find((r) => r.id === plan.id)?.stalled, true)
  assert.ok(snap.records.some((r) => r.id === contact.id))
  assert.ok(snap.sourceLinks.some((r) => r.id === contact.id))
  assert.ok(snap.records.every((r) => snap.sourceLinks.some((link) => link.id === r.id)))
  assert.ok(snap.records.some((r) => r.kind === 'project'))
  assert.ok(snap.records.some((r) => r.title.startsWith('今日')))
  assert.ok(snap.records.some((r) => r.title.startsWith('已完成')))
})

test('动态报告先判定北京日期，再统计日报、跨月周报或月报，普通周六不问模型也不推送', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const { automationTemplates } = await import('../shared/automations.mjs')
  const { id: templateId, summary: _summary, ...template } = automationTemplates.find(
    (item) => item.id === 'dynamic_daily_reports',
  )
  // The first version of this template persisted a fixed monthly window.
  const { automation } = await tx(pool, (db) =>
    manageAutomation(db, { op: 'create', changes: { ...template, templateId, timeWindow: 'this_month' } }),
  )
  const completed = async (when) => {
    await pool.query(
      'INSERT INTO tasks(title,status,"completedAt") VALUES ($1,\'completed\',$2)',
      ['完成于 ' + when, when + 'T02:00:00Z'],
    )
  }
  for (const date of ['2026-11-30', '2026-12-02', '2026-12-04']) await completed(date)
  const seen = []
  const model = async (snapshot) => {
    seen.push(snapshot)
    return { inboxTitle: '只读报告', inboxSummary: '已核对', hasFindings: true, sections: [], actions: [] }
  }
  const send = async () => ({ delivered: false })
  for (const [date, window, start, count] of [
    ['2026-12-04', 'today', '2026-12-04', 1],
    ['2026-12-06', 'this_week', '2026-11-30', 3],
    ['2026-12-31', 'this_month', '2026-12-01', 2],
    ['2027-01-31', 'this_month', '2027-01-01', 0], // Sunday month-end
    ['2027-07-31', 'this_month', '2027-07-01', 0], // Saturday month-end
    ['2028-02-29', 'this_month', '2028-02-01', 0],
  ]) {
    const now = new Date(date + 'T11:00:00Z')
    const run = await executeAutomation(pool, automation.id, { trigger: 'manual', now, model, send })
    assert.equal(run.status, 'completed')
    assert.equal(run.report.window.key, window)
    assert.equal(run.report.window.fromDate, start)
    assert.equal(run.report.window.toDate, date)
    assert.equal(run.report.metrics.tasks.completedInWindow, count)
    assert.deepEqual(seen.at(-1).window, run.report.window)
    assert.equal(seen.at(-1).actionMode, 'readonly')
    assert.equal(run.proposalCount, 0)
  }
  assert.equal(seen.length, 6)
  await pool.query('UPDATE automations SET "nextRunAt"=$1 WHERE id=$2', ['2026-12-26T11:00:00Z', automation.id])
  const now = new Date('2026-12-26T11:00:00Z')
  const unexpected = () => assert.fail('周六静默时不查模型、不生成报告、不发通知')
  const quiet = await tickAutomations(pool, { now, resolveSelection: unexpected, model: unexpected, send: unexpected })
  assert.equal(quiet.status, 'archived')
  assert.equal(quiet.hasFindings, false)
  assert.equal(quiet.notifiedAt, null)
  assert.equal(quiet.threadId, null)
  assert.equal(quiet.conversationId, null)
  assert.equal(await tickAutomations(pool, { now, model: unexpected, send: unexpected }), null)
  const next = await one(pool, 'SELECT "nextRunAt" FROM automations WHERE id=$1', [automation.id])
  assert.equal(next.nextRunAt, '2026-12-27T11:00:00.000Z')
  // Ordinary monthly rules must keep their chosen window even on Saturdays.
  const { automation: fixed } = await tx(pool, (db) =>
    manageAutomation(db, { op: 'create', changes: { ...template, name: '本月固定统计', timeWindow: 'this_month' } }),
  )
  const regular = await executeAutomation(pool, fixed.id, { trigger: 'manual', now, model, send })
  assert.equal(regular.report.window.key, 'this_month')
  assert.equal(regular.status, 'completed')
})
