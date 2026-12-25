import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { local, migrate, tx, one } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { startFocus, controlFocus, focusState } from '../server/focus.mjs'
import { tick } from '../server/worker.mjs'
import { quickSummary } from '../server/quick.mjs'
import { focusLocksWorkspace } from '../shared/focus-clock.mjs'

test('默认宽松，严格需逐次选择，两种计时方式共享单例且暂停和阶段切换不改变模式', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const now = local()
  const start = (body) => tx(pool, (db) => startFocus(db, body, now))
  const change = ({ id, version }, action) =>
    tx(pool, (db) => controlFocus(db, { id, version, action }, now))
  assert.equal(focusLocksWorkspace(null), false)
  assert.equal(focusLocksWorkspace({ status: 'running' }), true)
  await assert.rejects(start({ focusMode: 'anything' }), { status: 400 })
  for (const mode of ['pomodoro', 'stopwatch']) {
    const strict = await start({ mode, focusMode: 'strict' })
    assert.equal(strict.focusMode, 'strict')
    assert.equal(focusLocksWorkspace(strict), true)
    const paused = await change(strict, 'pause')
    assert.equal(focusLocksWorkspace(paused), true)
    assert.equal((await quickSummary(pool, now)).focus.focusMode, 'strict')
    await assert.rejects(start({ mode }), { status: 409 })
    const resumed = await change(paused, 'resume')
    const active = mode === 'pomodoro' ? await change(resumed, 'next_phase') : resumed
    assert.equal(active.focusMode, 'strict')
    assert.equal(focusLocksWorkspace(await change(active, 'abandon')), false)

    const relaxed = await start({ mode })
    assert.equal(relaxed.focusMode, 'relaxed')
    assert.equal(focusLocksWorkspace(relaxed), false)
    assert.equal((await quickSummary(pool, now)).focus.focusMode, 'relaxed')
    await assert.rejects(start({ mode, focusMode: 'strict' }), { status: 409 })
    const finished = await change(relaxed, 'finish')
    assert.equal(finished.focusMode, 'relaxed')
    assert.equal(focusLocksWorkspace(finished), false)
  }
})

test('旧库和旧备份的活动会话保留严格模式，重启不重置宽松模式', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  await pool.query(`ALTER TABLE focus_sessions DROP COLUMN "focusMode";
    INSERT INTO focus_sessions(mode,status) VALUES ('stopwatch','paused'),('pomodoro','completed')`)
  await migrate(pool)
  const legacy = await focusState(pool)
  assert.equal(legacy.active.focusMode, 'strict')
  assert.equal(legacy.recent[0].focusMode, 'strict')
  await tx(pool, (db) =>
    controlFocus(db, { id: legacy.active.id, version: legacy.active.version, action: 'finish' }),
  )
  const running = await tx(pool, (db) => startFocus(db, { mode: 'stopwatch', focusMode: 'relaxed' }))
  await migrate(pool)
  const { active } = await focusState(pool, local(), { localClock: true })
  assert.equal(active.id, running.id)
  assert.equal(active.focusMode, 'relaxed')
  assert.equal(focusLocksWorkspace(active), false)
  await assert.rejects(pool.query(`UPDATE focus_sessions SET "focusMode"='unknown'`), { code: '23514' })
})

test('番茄钟启动、防并发重开、暂停恢复累计真实专注时长、阶段切换与结束关联学习记录', async () => {
  const { pool, close } = await fixture()
  try {
    const plan = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningPlan', op: 'create', changes: { title: '算法刷题' } }),
      )
    ).record
    const t0 = new Date('2026-12-18T02:00:00Z')
    const started = await tx(pool, (db) =>
      startFocus(db, { mode: 'pomodoro', planId: plan.id, focusMinutes: 25, shortBreakMinutes: 5, roundsPerCycle: 2 }, t0),
    )
    assert.equal(started.status, 'running')
    assert.equal(started.phase, 'focus')

    // Concurrent session blocked
    await assert.rejects(
      tx(pool, (db) => startFocus(db, { mode: 'stopwatch' }, t0)),
      (e) => e.status === 409,
    )

    // Pause after 10 minutes
    const t1 = new Date('2026-12-18T02:10:00Z')
    const paused = await tx(pool, (db) =>
      controlFocus(db, { id: started.id, version: started.version, action: 'pause' }, t1),
    )
    assert.equal(paused.status, 'paused')
    assert.equal(paused.elapsedSeconds, 600)
    const voided = await one(pool, `SELECT count(*)::int AS n FROM focus_alerts WHERE "sessionId"=$1 AND status='void'`, [started.id])
    assert.equal(voided.n, 1)

    // Resume 5 minutes later (paused time must not count)
    const t2 = new Date('2026-12-18T02:15:00Z')
    const resumed = await tx(pool, (db) =>
      controlFocus(db, { id: paused.id, version: paused.version, action: 'resume' }, t2),
    )
    assert.equal(resumed.status, 'running')
    assert.equal(resumed.elapsedSeconds, 600)

    // Move to break after another 15 minutes (total focus = 25 min = 1500s)
    const t3 = new Date('2026-12-18T02:30:00Z')
    const onBreak = await tx(pool, (db) =>
      controlFocus(db, { id: resumed.id, version: resumed.version, action: 'next_phase' }, t3),
    )
    assert.equal(onBreak.phase, 'short_break')
    assert.equal(onBreak.completedRounds, 1)
    assert.equal(onBreak.elapsedSeconds, 1500)

    // Finish during break: break time must NOT inflate elapsedSeconds
    const t4 = new Date('2026-12-18T02:33:00Z')
    const finished = await tx(pool, (db) =>
      controlFocus(db, { id: onBreak.id, version: onBreak.version, action: 'finish' }, t4),
    )
    assert.equal(finished.status, 'completed')
    assert.equal(finished.elapsedSeconds, 1500)

    // Saving a learningEntry with focusSessionId links loggedEntryId
    const entry = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'learningEntry',
          op: 'create',
          changes: {
            planId: plan.id,
            focusSessionId: finished.id,
            title: '完成双指针专题',
            studiedOn: '2026-12-18',
            durationMinutes: 25,
          },
        }),
      )
    ).record
    const state = await tx(pool, (db) => focusState(db, t4), false)
    assert.equal(state.active, null)
    assert.equal(state.recent[0].loggedEntryId, entry.id)
    assert.equal(state.todayMinutes, 25)
  } finally {
    await close()
  }
})

test('后台调度器在番茄到点时投递本机通知并将计时推进至待切换状态（关网页有效）', async () => {
  const { pool, close } = await fixture()
  try {
    const plan = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningPlan', op: 'create', changes: { title: '深度学习论文精读' } }),
      )
    ).record
    const t0 = new Date('2026-12-18T03:00:00Z')
    const started = await tx(pool, (db) =>
      startFocus(db, { mode: 'pomodoro', planId: plan.id, focusMinutes: 25, shortBreakMinutes: 5 }, t0),
    )

    const delivered = []
    const send = async (msg) => {
      delivered.push(msg)
    }

    // Before due: nothing sent
    await tick(pool, send, new Date('2026-12-18T03:24:00Z'))
    assert.equal(delivered.length, 0)

    // At due time: notification delivered and session transitioned to awaiting_next
    await tick(pool, send, new Date('2026-12-18T03:25:05Z'))
    assert.equal(delivered.length, 1)
    assert.match(delivered[0].title, /番茄专注完成/)
    assert.match(delivered[0].title, /深度学习论文精读/)

    const updated = await one(pool, 'SELECT * FROM focus_sessions WHERE id=$1', [started.id])
    assert.equal(updated.status, 'awaiting_next')
    assert.equal(updated.focusMode, 'relaxed')
    assert.equal(focusLocksWorkspace(updated), false)
    assert.equal(updated.completedRounds, 1)
    assert.equal(updated.elapsedSeconds, 1500)

    // Second tick does not duplicate notification
    await tick(pool, send, new Date('2026-12-18T03:26:00Z'))
    assert.equal(delivered.length, 1)
  } finally {
    await close()
  }
})

test('专注仅可结算一次，删除与恢复同步学习记录，不能重复计时或覆盖另一笔结算', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const save = (item, op, changes) => tx(pool, (db) => mutate(db, { ...item, op, changes }))
  const { record: plan } = await save({ kind: 'learningPlan' }, 'create', { title: '专注实验' })
  const start = new Date('2027-01-03T15:45:00Z')
  const session = await tx(pool, (db) => startFocus(db, { mode: 'stopwatch', planId: plan.id }, start))
  const entry = () => save({ kind: 'learningEntry' }, 'create', {
    planId: plan.id, title: '补记', focusSessionId: session.id, studiedOn: '2027-01-04', durationMinutes: 25,
  })
  await assert.rejects(entry(), { status: 409 })
  await tx(pool, (db) => controlFocus(db, { id: session.id, action: 'finish', version: session.version }, new Date(+start + 1500000)))
  const pair = await Promise.allSettled([entry(), entry()])
  assert.equal(pair.filter((r) => r.status === 'fulfilled').length, 1)
  const first = pair.find((r) => r.status === 'fulfilled').value.record
  const { record: deleted } = await save(first, 'delete')
  const linked = async () => (await focusState(pool)).recent[0].loggedEntryId
  assert.equal(await linked(), null)
  const replacement = await entry()
  await assert.rejects(save(deleted, 'restore'), { status: 409 })
  assert.equal(await linked(), replacement.record.id)
  await save(replacement.record, 'delete')
  await save(deleted, 'restore')
  assert.equal(await linked(), first.id)
})

test('按北京时间统计跨日专注，累计时长独立于最近记录条数，排除放弃的专注', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const { computeLearningAnalytics } = await import('../shared/spaced-repetition.mjs')
  const { computePlanSummary } = await import('../shared/learning.mjs')
  const { taskDetails } = await import('../server/task-details.mjs')
  const { record: plan } = await tx(pool, (db) => mutate(db, { kind: 'learningPlan', op: 'create', changes: { title: '周计划' } }))
  const { record: task } = await tx(pool, (db) => mutate(db, { kind: 'task', op: 'create', changes: { title: '预习', learningPlanId: plan.id } }))
  const base = new Date('2027-01-03T16:00:00Z') // 北京时间周一凌晨
  await pool.query(`INSERT INTO focus_sessions(mode,status,"planId","taskId","elapsedSeconds","startedAt","endedAt")
    SELECT 'stopwatch', CASE WHEN i=42 THEN 'abandoned' ELSE 'completed' END, $1, $2, 60,
      $3::timestamptz + (i-1)*interval '1 minute', $3::timestamptz + i*interval '1 minute'
    FROM generate_series(1,42) AS i`, [plan.id, task.id, base])
  const focus = await focusState(pool, new Date(+base + 3600000))
  assert.equal(focus.todayMinutes, 41)
  assert.equal(focus.todaySessions, 41)
  assert.equal((await taskDetails(pool, task.id)).totalFocusSeconds, 2460)
  const history = [...focus.recent, ...(focus.older || [])]
  const summary = computePlanSummary(plan, [], [], [], history, '2027-01-04')
  assert.equal(summary.totalMinutes, 41)
  assert.equal(summary.weekMinutes, 41)
  assert.equal(summary.lastStudiedOn, '2027-01-04')
  const stats = computeLearningAnalytics({ focusSessions: history, today: '2027-01-04' })
  assert.equal(stats.cells.at(-1).minutes, 41)
})

test('跨休眠不多计番茄时间，长休息结束后轮次重新从一开始，自由计时不封顶', async () => {
  const { focusClock, roundInCycle } = await import('../shared/focus-clock.mjs')
  const end = Date.parse('2026-12-20T01:00:00Z')
  const base = {
    mode: 'pomodoro',
    status: 'running',
    phase: 'focus',
    resumedAt: '2026-12-20T00:00:00Z',
    focusMinutes: 25,
    phaseElapsedSeconds: 60,
    elapsedSeconds: 4560,
    roundsPerCycle: 4,
    completedRounds: 3,
  }
  const live = focusClock(base, end)
  assert.equal(live.liveElapsedSeconds, 6000)
  assert.equal(live.livePhaseElapsedSeconds, 1500)
  assert.equal(live.remainingSeconds, 0)
  assert.equal(roundInCycle(base), 4)
  const settled = {
    ...base,
    completedRounds: 4,
    status: 'awaiting_next',
    phaseElapsedSeconds: 1500,
    elapsedSeconds: 6000,
  }
  assert.equal(roundInCycle(settled), 4)
  const rest = {
    ...settled,
    phase: 'long_break',
    status: 'running',
    phaseElapsedSeconds: 0,
    longBreakMinutes: 10,
  }
  assert.equal(roundInCycle(rest), 4)
  assert.equal(focusClock(rest, end).liveElapsedSeconds, 6000)
  assert.equal(roundInCycle({ ...rest, phase: 'focus' }), 1)
  assert.equal(focusClock({ ...base, mode: 'stopwatch' }, end).liveElapsedSeconds, 8160)
})

async function focusTaskFixture(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const start = new Date('2026-12-22T01:00:00Z')
  const write = async (op, item, changes) =>
    (await tx(pool, (db) => mutate(db, { kind: 'task', op, id: item?.id, version: item?.version, changes })))
      .record
  const create = (title) => write('create', null, { title, planDate: '2026-12-21' })
  const read = (task) => one(pool, 'SELECT * FROM tasks WHERE id=$1', [task.id])
  const begin = (task, mode = 'pomodoro') =>
    tx(pool, (db) => startFocus(db, { taskId: task.id, mode }, start))
  const control = ({ id, version }, action, seconds) =>
    tx(pool, (db) => controlFocus(db, { id, version, action }, new Date(+start + seconds * 1000)))
  return { write, create, read, begin, control }
}

test('关联待办仅在有效专注结算时推进一次，保留原计划日期且不重复更新版本', async (t) => {
  const { write, create, read, begin, control } = await focusTaskFixture(t)
  const task = await create('《小王子》阅读')
  const timer = await begin(task)
  const rest = await control(timer, 'next_phase', 1500)
  assert.equal((await read(task)).inProgress, false)
  const saved = await control(rest, 'finish', 1520)
  assert.equal(saved.elapsedSeconds, 1500)
  const started = await read(task)
  assert.equal(started.inProgress, true)
  assert.equal(started.status, 'active')
  assert.equal(started.planDate, task.planDate)
  assert.equal(started.dueDate, null)
  assert.equal(started.version, task.version + 1)
  await assert.rejects(write('update', task, { title: '旧版本' }), { status: 409 })
  await control(await begin(task), 'finish', 60)
  assert.equal((await read(task)).version, started.version)
})

test('自由计时和提前结束的番茄均按有效时长推进，尊重本轮计时中的手动重置', async (t) => {
  const { write, create, read, begin, control } = await focusTaskFixture(t)
  const task = await create('阅读摘要')
  const paused = await control(await begin(task, 'stopwatch'), 'pause', 100)
  await control(paused, 'finish', 120)
  const started = await read(task)
  assert.equal(started.inProgress, true)
  const timer = await begin(task)
  const reset = await write('update', started, { inProgress: false })
  await control(timer, 'finish', 180)
  assert.equal((await read(task)).inProgress, false)
  assert.equal((await read(task)).version, reset.version)
  const next = await begin(task)
  const edited = await write('update', reset, { title: '新的摘要' })
  await control(next, 'finish', 45)
  const resumed = await read(task)
  assert.equal(resumed.inProgress, true)
  assert.equal(resumed.title, edited.title)
})

test('放弃、零时长、已完成、已取消和回收站中的待办不会因结算而更改', async (t) => {
  const { write, create, read, begin, control } = await focusTaskFixture(t)
  const task = await create('零时长')
  await control(await begin(task), 'finish', 0)
  const paused = await control(await begin(task), 'pause', 90)
  await control(paused, 'abandon', 120)
  assert.equal((await read(task)).version, task.version)
  for (const op of ['complete', 'cancel', 'delete']) {
    const active = await create(op)
    const timer = await begin(active)
    const closed = await write(op, active)
    await control(timer, 'finish', 300)
    const after = await read(active)
    assert.equal(after.inProgress, false)
    assert.equal(after.version, closed.version)
  }
})
