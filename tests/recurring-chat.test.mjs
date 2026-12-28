import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { local, one, tx } from '../server/db.mjs'
import { chat, decide } from '../server/chat.mjs'
import { get, list, generateRecurringTasks } from '../server/store.mjs'
import { recurrenceChanges } from '../server/chat-recurrence.mjs'
import { tick } from '../server/worker.mjs'

// The local reminder validator checks the actual wall clock. Pick a future Monday at noon.
const now = local().plus({ weeks: 2 }).startOf('week').set({ hour: 12 })
const day = (days) => now.plus({ days }).toISODate()
const create = (title, repeatRule, extra) => ({ op: 'create', changes: { title, repeatRule, ...extra } })
const command = (r, op, changes = {}) => ({ targetId: r.id, op, changes })

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const send = (text, action, options) =>
    chat(
      pool,
      { text, ...options },
      async () => ({
        summary: '请确认',
        actions: [{ kind: 'task', targetId: null, dependsOn: null, evidence: text, ...action }],
      }),
      now,
    )
  const proposal = async (...args) => {
    const turn = await send(...args)
    assert.equal(turn.status, 'ready', turn.error)
    assert.deepEqual(turn.candidates, [])
    const p = await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
    assert.equal(p.status, 'pending')
    return p
  }
  const invalid = async (...args) => {
    const turn = await send(...args)
    assert.equal(turn.status, 'failed', args[0])
    assert.equal(await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id]), undefined)
  }
  const approve = (p) => decide(pool, { id: p.id, decision: 'approve' })
  const execute = async (...args) => {
    const result = await approve(await proposal(...args))
    assert.equal(result.status, 'executed', result.error)
    return get(pool, 'task', result.receipt.targetId)
  }
  return { pool, send, proposal, invalid, approve, execute }
}

test('未指定首日时取最近的合适日期，已过的钟点自动顺延，指定日期不擅自跨期', () => {
  for (const [evidence, repeatRule, days, clock] of [
    ['每天早上九点提醒我散步', 'daily', 1, '09:00'],
    ['每天晚上八点提醒我写日记', 'daily', 0, '20:00'],
    ['每晚八点提醒我写日记', 'daily', 0, '20:00'],
    ['每周一交表', 'weekly', 0],
    ['每周五做复盘', 'weekly', 4],
    ['每周一上午九点提醒我交表', 'weekly', 7, '09:00'],
    ['每周日下午两点提醒我买菜', 'weekly', 6, '14:00'],
    ['从明天开始每周一开会', 'weekly', 7],
    ['明天首次浇花，此后每次完成三天后再浇花', 'after:3', 1],
    ['明天首次浇花，此后每次完成三天后上午九点提醒我浇花', 'after:3', 1,'09:00'],
    ['每月三号下午两点提醒我交租', 'monthly', now.day<=3 ? 3-now.day : now.daysInMonth+3-now.day,'14:00'],
  ]) {
    const changes = { repeatRule, ...(clock ? { remindAt: '2099-01-01T11:00' } : {}) }
    recurrenceChanges({ op: 'create', evidence }, changes, null, now)
    assert.equal(changes.planDate, day(days), evidence)
    assert.equal(changes.remindAt, clock && day(days) + 'T' + clock, evidence)
  }
  const changes = { repeatRule: 'weekdays', remindAt: '2099-01-01T11:00' }
  recurrenceChanges(
    { op: 'create', evidence: '从明天开始每个工作日早上九点提醒我开会' },
    changes,
    null,
    now.plus({ days: 4 }),
  )
  assert.equal(changes.planDate, day(7))
  assert.equal(changes.remindAt, day(7) + 'T09:00')
  const early = { repeatRule: 'weekly', remindAt: '2099-01-01T11:00' }
  recurrenceChanges({ op: 'create', evidence: '每周一交表，提前一天上午九点提醒我' }, early, null, now)
  assert.equal(early.planDate, day(7))
  assert.equal(early.remindAt, day(6) + 'T09:00')
  const monthly = { repeatRule: 'monthly' }
  recurrenceChanges({ op: 'create', evidence: '每月十五号交房租' }, monthly, null, now.startOf('month'))
  assert.equal(monthly.planDate, now.set({ day: 15 }).toISODate())
  assert.throws(
    () =>
      recurrenceChanges(
        { op: 'create', evidence: '今天开始每天早上九点提醒我浇花' },
        { repeatRule: 'daily', remindAt: '2099-01-01T11:00' },
        null,
        now,
      ),
    /已过/,
  )
})

test('重复提案核对首次日期和提醒，拒绝不入库，批准一次生效，附件不复制到下一期', async (t) => {
  const { pool, proposal, approve, execute } = await setup(t)
  const p = await proposal(
    '从明天开始每天早上九点提醒我浇花',
    create('浇花', 'daily', { planDate: day(9), remindAt: day(9) + 'T16:00' }),
    { files: [{ path: '养护.txt', size: 3, bytes: Buffer.from('abc') }] },
  )
  assert.deepEqual(p.changes, {
    title: '浇花',
    planDate: day(1),
    remindAt: day(1) + 'T09:00',
    repeatRule: 'daily',
  })
  const rejected = await proposal('每周一交表', create('交表', 'weekly'))
  assert.equal(rejected.changes.planDate, day(0))
  assert.equal((await decide(pool, { id: rejected.id, decision: 'reject' })).status, 'rejected')
  for (const table of ['tasks', 'task_series', 'reminders', 'task_attachments'])
    assert.equal(await one(pool, 'SELECT * FROM ' + table), undefined)
  const result = await approve(p)
  assert.equal(result.status, 'executed', result.error)
  assert.deepEqual((await approve(p)).receipt, result.receipt)
  const first = await get(pool, 'task', result.receipt.targetId)
  assert.equal(first.repeatRule, 'daily')
  const done = await execute('完成浇花', command(first, 'complete'))
  assert.equal(done.status, 'completed')
  const next = (await list(pool, 'task')).find((r) => r.status === 'active')
  assert.equal(next.seriesId, first.seriesId)
  assert.equal(next.remindAt, day(2) + 'T09:00')
  assert.deepEqual((await pool.query('SELECT "taskId" FROM task_attachments')).rows, [{ taskId: first.id }])
  assert.equal((await one(pool, 'SELECT actor FROM receipts WHERE "targetId"=$1', [next.id])).actor, 'system')
})

test('每天早上 9 点报工记录从下一次 09:00 开始，系统按天保留计划时分', async (t) => {
  const { pool, execute } = await setup(t)
  const first = await execute('每天早上9点报工记录', {
    op: 'create',
    changes: { title: '报工记录', planDate: day(0), planTime: '18:00' },
  })
  assert.equal(first.repeatRule, 'daily')
  assert.equal(first.planDate, day(1))
  assert.equal(first.planTime, '09:00')
  assert.equal(first.remindAt, null)
  await tx(pool, (db) => generateRecurringTasks(db, now.plus({ days: 2 }).toJSDate()))
  const next = (await list(pool, 'task')).find((r) => r.seriesIndex === 2)
  assert.equal(next.planDate, day(2))
  assert.equal(next.planTime, '09:00')
})

test('从今天到明天每隔两小时提醒，只提议一次，批准后所有时刻按原话核算至明天结束', async (t) => {
  const { pool, proposal, approve } = await setup(t)
  const p = await proposal(
    '从今天到明天，每隔两小时提醒我报工记录',
    create('报工记录', 'hourly:2', {
      planDate: day(9),
      planTime: '16:30',
      repeatUntil: day(8),
      dueDate: day(1),
      remindAt: day(8) + 'T11:30',
    }),
  )
  assert.deepEqual(p.changes, {
    title: '报工记录',
    repeatRule: 'hourly:2',
    planDate: day(0),
    planTime: '14:00',
    repeatUntil: day(1) + 'T23:59',
    remindAt: day(0) + 'T14:00',
  })
  for (const table of ['tasks', 'task_series', 'reminders', 'auto_reminders'])
    assert.equal(await one(pool, 'SELECT * FROM ' + table), undefined)
  assert.equal((await approve(p)).status, 'executed')
  assert.equal((await approve(p)).status, 'executed')
  assert.equal((await list(pool, 'task')).length, 1)
  const received = []
  const run = (hours) => tick(pool, async (m) => received.push(m), now.plus({ hours }).toJSDate())
  for (let hours = 0; hours <= 38; hours++) await run(hours)
  assert.equal(received.length, 17)
  const all = (await list(pool, 'task')).sort((a, b) => a.seriesIndex - b.seriesIndex)
  assert.equal(all.length, 17)
  assert.equal(new Set(all.map((r) => r.seriesId)).size, 1)
  for (const [i, r] of all.entries()) {
    assert.equal(r.remindAt, now.plus({ hours: (i + 1) * 2 }).toFormat("yyyy-MM-dd'T'HH:mm"))
    assert.equal(received[i].id, r.reminder.id)
    assert.equal(r.seriesActive, false)
    assert.deepEqual(r.autoReminders, [])
  }
})

test('整点、指定起止、自然语言数字和跨天取整，不受模型预测时间影响', () => {
  for (const [evidence, rule, expected, until] of [
    ['每隔 ２ 个小时提醒我喝水', 'hourly:2', day(0) + 'T14:01'],
    ['每小时提醒我看进度', 'hourly:1', day(0) + 'T13:01'],
    ['从今天 23:30 到明天 03:30，每两小时提醒我值班', 'hourly:2', day(0) + 'T23:30', day(1) + 'T03:30'],
    ['从今天上午九点到明天下午五点，每隔两小时提醒我喝水', 'hourly:2', day(0) + 'T13:00', day(1) + 'T17:00'],
    ['明早九点开始，每隔两个小时提醒我巡检，直到明晚八点', 'hourly:2', day(1) + 'T09:00', day(1) + 'T20:00'],
    ['每隔十二小时提醒我查看进度，持续到明天', 'hourly:12', day(1) + 'T00:01', day(1) + 'T23:59'],
    ['创建一个间隔两小时的重复待办并提醒我报工', 'hourly:2', day(0) + 'T14:01'],
    ['每2小时提醒我1次', 'hourly:2', day(0) + 'T14:01'],
    [
      '从' + now.plus({ days: 1 }).toFormat('yyyy-M-d') + ' 09:00 到明天 17:00，每两小时提醒我报工',
      'hourly:2',
      day(1) + 'T09:00',
      day(1) + 'T17:00',
    ],
  ]) {
    const changes = {}
    recurrenceChanges({ op: 'create', evidence }, changes, null, now.plus({ seconds: 15 }))
    assert.equal(changes.repeatRule, rule)
    assert.equal(changes.remindAt, expected)
    assert.equal(changes.repeatUntil, until)
  }
})

test('按小时提案拒绝漏掉结束范围、擅自设定结束时间、否定、冲突与不支持的频率', async (t) => {
  const { invalid } = await setup(t)
  for (const text of [
    '今天到今天上午九点，每隔两小时提醒我喝水',
    '每隔两小时半提醒我喝水',
    '每隔两小时三十分钟提醒我喝水',
    '每隔四小时提醒我喝水',
    '每隔两小时或每隔三小时提醒我喝水',
    '每隔两小时提醒我喝水，共三次',
    '每隔两小时提醒我喝水，持续三天',
    '每隔两小时提醒我喝水，到周末',
    '每隔两小时提醒我喝水2次',
    '不要从今天到明天，每隔两小时提醒我喝水',
    '每天上午九点到下午五点每隔两小时提醒我喝水',
    '两小时后提醒我喝水',
  ])
    await invalid(text, create('喝水', 'hourly:2'))
  const evidence = '每隔两小时提醒我喝水'
  for (const text of [
    '不要' + evidence,
    '从今天到明天，' + evidence,
    '从明天早上九点开始，' + evidence,
    evidence + '，直到明天',
    evidence + '，持续三天',
  ])
    await invalid(text, { ...create('喝水', 'hourly:2'), evidence })
  await invalid(evidence, create('喝水', 'hourly:2', { repeatUntil: day(1) }))
})

test('同一句话被模型拆成多个时刻时只生成一个可批准的重复系列', async (t) => {
  const { pool, approve } = await setup(t)
  const text = '从今天到明天，每隔两小时提醒我喝水'
  const turn = await chat(
    pool,
    { text },
    async () => ({
      summary: '请确认',
      actions: ['14:00', '16:00', '18:00'].map((time) => ({
        kind: 'task',
        op: 'create',
        targetId: null,
        dependsOn: null,
        evidence: text,
        changes: { title: '喝水', remindAt: day(0) + 'T' + time },
      })),
    }),
    now,
  )
  assert.equal(turn.status, 'ready', turn.error)
  const { rows } = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].changes.repeatRule, 'hourly:2')
  assert.equal((await approve(rows[0])).status, 'executed')
  assert.equal((await list(pool, 'task')).length, 1)
})

test('对话修改系列结束时间须有完整依据，停止重复按已有规则保留本次待办', async (t) => {
  const { execute, invalid, pool } = await setup(t)
  const first = await execute('每两小时提醒我巡检', create('巡检', 'hourly:2'))
  await invalid('仅修改这次巡检的结束时间到明天18:00', command(first, 'update', { repeatUntil: day(1) }))
  const changed = await execute(
    '把巡检整个系列的结束时间改到明天18:00',
    command(first, 'update', { repeatUntil: day(3) }),
  )
  assert.equal(changed.repeatUntil, day(1) + 'T18:00')
  assert.equal(changed.remindAt, first.remindAt)
  const stopped = await execute('停止巡检后续重复', command(changed, 'update', { repeatRule: null }))
  assert.equal(stopped.seriesActive, false)
  assert.equal(stopped.repeatUntil, null)
  assert.equal(stopped.status, 'active')
  assert.equal(stopped.remindAt, first.remindAt)
  await tx(pool, (db) => generateRecurringTasks(db, now.plus({ days: 3 }).toJSDate()))
  assert.equal((await list(pool, 'task')).length, 1)
})

test('拒绝无依据、错误、越界或缺少首次日期的频率以及没有明确范围的编辑', async (t) => {
  const { pool, invalid, execute } = await setup(t)
  for (const [text, rule] of [
    ['明天提醒我浇花', 'daily'],
    ['每天浇花', 'monthly'],
    ['每周一和周四浇花', 'weekly'],
    ['明天首次浇花，每次完成3天后再浇花', 'after:4'],
    ['明天首次浇花，每次完成366天后再浇花', 'after:366'],
    ['每次完成3天后再浇花', 'after:3'],
    ['每周浇花', 'weekly'],
    ['每月最后一天浇花', 'monthly'],
  ])
    await invalid(text, create('浇花', rule, { planDate: day(5) }))
  await invalid('不要每天浇花', { ...create('浇花', 'daily'), evidence: '每天浇花' })
  const first = await execute('明天首次浇花，此后每次完成3天后再浇花', create('浇花', 'after:3'))
  assert.equal(first.repeatRule, 'after:3')
  assert.equal(first.planDate, day(1))
  await invalid('取消浇花', command(first, 'cancel', { repeatScope: 'series' }))
  await invalid('仅取消这次浇花', command(first, 'cancel', { repeatScope: 'series' }))
  await invalid('取消浇花，仅本次，不要取消整个系列', command(first, 'cancel', { repeatScope: 'series' }))
  await invalid('取消浇花，仅本次，不要取消整个系列', {
    ...command(first, 'cancel', { repeatScope: 'series' }),
    evidence: '取消整个系列',
  })
  await invalid('不要停止重复浇花', {
    ...command(first, 'update', { repeatScope: 'series', repeatRule: null }),
    evidence: '停止重复浇花',
  })
  await invalid(
    '只把本次浇花改成每天',
    command(first, 'update', { repeatScope: 'once', repeatRule: 'daily' }),
  )
  await invalid('把浇花优先级改为高', command(first, 'update', { priority: 'high' }))
  await invalid(
    '整个系列浇花改为高优先级',
    command(first, 'update', { repeatScope: 'series', seriesVersion: first.seriesVersion, priority: 'high' }),
  )
  await invalid(
    '把浇花整个系列改为高优先级',
    command(first, 'update', { repeatRule: null, repeatScope: 'series' }),
  )
  assert.equal((await list(pool, 'task')).length, 1)
  const done = await execute('完成浇花', command(first, 'complete'))
  assert.equal(done.status, 'completed')
  const next = (await list(pool, 'task')).find((r) => r.status === 'active')
  assert.equal(next.planDate, local().plus({ days: 3 }).toISODate())
})

test('只改本次不影响后续，取消本次接续下一期，自动选中同系列唯一进行中项，区分历史', async (t) => {
  const { pool, proposal, approve, execute, send } = await setup(t)
  const first = await execute('每周一交表', create('交表', 'weekly'))
  const p = await proposal(
    '只改本次交表的优先级为高',
    command(first, 'update', { priority: 'high', repeatScope: 'once' }),
  )
  assert.equal(p.changes.seriesVersion, first.seriesVersion)
  assert.equal((await approve(p)).status, 'executed')
  const cancelled = await execute(
    '取消这次交表，不要取消整个系列',
    command(first, 'cancel', { repeatScope: 'once' }),
  )
  assert.equal(cancelled.priority, 'high')
  const next = (await list(pool, 'task')).find((r) => r.status === 'active')
  assert.equal(next.priority, null)
  assert.equal(next.planDate, day(7))
  const history = await send('给上次交表补充说明', command(first, 'update', { description: '已交接' }))
  assert.equal(history.candidates.length, 2)
  const edited = await execute('给上次交表补充说明', command(first, 'update', { description: '已交接' }), {
    focusId: first.id,
  })
  assert.equal(edited.description, '已交接')
  const changed = await execute(
    '交表整个系列改成每天',
    command(next, 'update', { repeatRule: 'daily', repeatScope: 'series' }),
  )
  assert.equal(changed.repeatRule, 'daily')
  const stopped = await execute(
    '停止交表后续重复',
    command(next, 'update', { repeatRule: null, repeatScope: 'series' }),
  )
  assert.equal(stopped.seriesActive, false)
  assert.equal(stopped.status, 'active')
  assert.equal((await get(pool, 'task', first.id)).repeatRule, 'weekly')
})

test('多个进行中期次需点选，系列版本变化使旧提案失效，明确选择后可取消后续', async (t) => {
  const { pool, proposal, approve, execute, send } = await setup(t)
  const first = await execute('每天浇花', create('浇花', 'daily'))
  const cancel = command(first, 'cancel', { repeatScope: 'series' })
  const text = '取消「浇花」整个系列，包含本次及以后所有期次。'
  const stale = await proposal(text, cancel)
  await tx(pool, (db) => generateRecurringTasks(db, now.plus({ days: 1 }).toJSDate()))
  const turn = await send(text, cancel)
  assert.equal(turn.candidates.length, 2)
  assert.equal((await get(pool, 'task', first.id)).version, first.version)
  assert.equal((await approve(stale)).status, 'failed')
  assert.ok((await list(pool, 'task')).every((r) => r.status === 'active'))
  const cancelled = await execute(text, cancel, { focusId: first.id })
  assert.equal(cancelled.seriesActive, false)
  assert.ok((await list(pool, 'task')).every((r) => r.status === 'cancelled'))
})

test('普通待办可改为重复，更新整系列的提醒钟点保留提前量，完成和单独附加文件无需范围', async (t) => {
  const { pool, execute } = await setup(t)
  const plain = await execute('新建待办校对目录', { op: 'create', changes: { title: '校对目录' } })
  const changed = await execute(
    '校对目录从明天开始每周五重复，提前一天晚上八点提醒我',
    command(plain, 'update', { repeatRule: 'weekly', remindAt: day(4) + 'T18:00' }),
  )
  assert.equal(changed.id, plain.id)
  assert.equal(changed.planDate, day(4))
  assert.equal(changed.remindAt, day(3) + 'T20:00')
  const alert = await execute(
    '校对目录整个系列的提醒改为晚上七点',
    command(changed, 'update', { repeatScope: 'series', remindAt: day(4) + 'T18:00' }),
  )
  assert.equal(alert.remindAt, day(3) + 'T19:00')
  const attached = await execute('给校对目录添加附件', command(changed, 'attach'), {
    files: [{ path: '目录.txt', size: 3, bytes: Buffer.from('abc') }],
  })
  await execute('完成校对目录', command(attached, 'complete'))
  const next = (await list(pool, 'task')).find((r) => r.status === 'active')
  assert.equal(next.planDate, day(11))
  assert.equal(next.remindAt, day(10) + 'T19:00')
  assert.deepEqual((await pool.query('SELECT "taskId" FROM task_attachments')).rows, [{ taskId: changed.id }])
})
