import { computeDelta, focusClock, targetSecondsFor } from '../shared/focus-clock.mjs'
import { DateTime } from 'luxon'
import { z } from 'zod'
import { check, local, one, zone } from './db.mjs'

const uuid = z.uuid()
const startSchema = z.strictObject({
  mode: z.enum(['pomodoro', 'stopwatch']).default('pomodoro'),
  focusMode: z.enum(['relaxed', 'strict']).default('relaxed'),
  planId: uuid.nullable().optional(),
  stageId: uuid.nullable().optional(),
  taskId: uuid.nullable().optional(),
  projectId: uuid.nullable().optional(),
  label: z.string().trim().max(200).optional(),
  focusMinutes: z.number().int().min(1).max(180).default(25),
  shortBreakMinutes: z.number().int().min(1).max(60).default(5),
  longBreakMinutes: z.number().int().min(1).max(90).default(15),
  roundsPerCycle: z.number().int().min(1).max(12).default(4),
})

const controlSchema = z.strictObject({
  id: uuid,
  version: z.number().int().positive(),
  action: z.enum(['pause', 'resume', 'next_phase', 'skip_break', 'finish', 'abandon']),
})

function enrichSession(session, nowMs) {
  return session ? { ...session, ...focusClock(session, nowMs) } : null
}

async function voidAlerts(db, sessionId) {
  await db.query(
    `UPDATE focus_alerts SET status='void' WHERE "sessionId"=$1 AND status='pending'`,
    [sessionId],
  )
}

async function scheduleAlert(db, sessionId, phase, scheduledAt) {
  await voidAlerts(db, sessionId)
  if (!scheduledAt) return
  await db.query(
    `INSERT INTO focus_alerts("sessionId", phase, "scheduledAt", status) VALUES ($1, $2, $3, 'pending')`,
    [sessionId, phase, scheduledAt],
  )
}

async function settleExpiredPhase(db, session, nowDate) {
  if (!session || session.status !== 'running' || session.mode !== 'pomodoro' || !session.phaseEndsAt)
    return session
  const endMs = Date.parse(session.phaseEndsAt)
  if (endMs > nowDate.getTime()) return session
  const target = targetSecondsFor(session)
  const added = Math.max(0, target - session.phaseElapsedSeconds)
  const nextFocusElapsed = session.phase === 'focus' ? session.elapsedSeconds + added : session.elapsedSeconds
  const nextRounds = session.phase === 'focus' ? session.completedRounds + 1 : session.completedRounds
  return one(
    db,
    `UPDATE focus_sessions
     SET status='awaiting_next', "elapsedSeconds"=$2, "phaseElapsedSeconds"=$3,
         "completedRounds"=$4, "resumedAt"=NULL, "phaseEndsAt"=NULL, version=version+1, "updatedAt"=now()
     WHERE id=$1 AND status='running' RETURNING *`,
    [session.id, nextFocusElapsed, target, nextRounds],
  )
}

export async function focusState(db, now = local(), { activeOnly = false, localClock = false } = {}) {
  const nowDate = now instanceof Date ? now : now.toJSDate()
  const nowMs = nowDate.getTime()
  let active = await one(
    db,
    `SELECT * FROM focus_sessions WHERE status IN ('running','paused','awaiting_next') ORDER BY "createdAt" DESC LIMIT 1`,
  )
  if (active && active.status === 'running' && active.mode === 'pomodoro' && active.phaseEndsAt && Date.parse(active.phaseEndsAt) <= nowMs) {
    // Only settle in read-write transactions; in read-only /api/state compute virtual awaiting_next
    const target = targetSecondsFor(active)
    const added = Math.max(0, target - active.phaseElapsedSeconds)
    active = {
      ...active,
      status: 'awaiting_next',
      elapsedSeconds: active.phase === 'focus' ? active.elapsedSeconds + added : active.elapsedSeconds,
      phaseElapsedSeconds: target,
      completedRounds: active.phase === 'focus' ? active.completedRounds + 1 : active.completedRounds,
      resumedAt: null,
      phaseEndsAt: null,
    }
  }
  // A polling client with a local clock uses resumedAt and the stored
  // counters, so the snapshot can stay valid between ticks.
  const current = localClock && active
    ? { ...active, phaseTargetSeconds: targetSecondsFor(active) }
    : enrichSession(active, nowMs)
  if (activeOnly) return { active: current }
  const order = 'ORDER BY f."endedAt" DESC NULLS LAST, f."createdAt" DESC, f.id'
  const summaries = `r.title AS "reviewTitle", COALESCE(r.version,0) AS "reviewVersion"
    FROM focus_sessions f LEFT JOIN focus_reviews r ON r."sessionId"=f.id WHERE f.status='completed'`
  const { rows: recent } = await db.query(
    `SELECT f.*, ${summaries} ${order} LIMIT 40`,
  )
  // Keep full detail for recent history only. Older summaries still contribute
  // to the streak, weekly goal and plan totals, and can be settled later.
  const { rows: older } = await db.query(
    `SELECT f.id, mode, "focusMode", status, "planId", "stageId", "taskId", "projectId", label, "completedRounds",
       "elapsedSeconds", "startedAt", "endedAt", "loggedEntryId", ${summaries} ${order} OFFSET 40`,
  )
  const day = DateTime.fromJSDate(nowDate, { zone }).startOf('day')
  const start = +day, end = +day.plus({ days: 1 })
  let todaySeconds = 0, todaySessions = 0
  for (const rows of [recent, older]) {
    for (const session of rows) {
      const at = Date.parse(session.endedAt || session.startedAt)
      if (at < start || at >= end) continue
      todaySeconds += session.elapsedSeconds
      todaySessions++
    }
  }
  return {
    active: current,
    recent: recent.map((s) => enrichSession(s, nowMs)),
    older,
    todayMinutes: Math.round(todaySeconds / 60),
    todaySessions,
  }
}

// An existing session keeps its launch context, even if the user has moved
// the task since then. Only a newly chosen task supplies new associations.
export async function resolveFocusLinks(db, data, session = {}) {
  const links = {}
  for (const key of ['taskId', 'projectId', 'planId', 'stageId']) {
    check(!session[key] || !data[key] || session[key] === data[key], '请保留这次专注原来的关联。', 409)
    links[key] = session[key] || data[key] || null
  }
  if (links.taskId && !session.taskId) {
    const task = await one(db, `SELECT p.id AS "projectId", lp.id AS "planId", ls.id AS "stageId"
      FROM tasks t LEFT JOIN projects p ON p.id=t."projectId" AND p."deletedAt" IS NULL
      LEFT JOIN learning_plans lp ON lp.id=t."learningPlanId" AND lp."deletedAt" IS NULL
      LEFT JOIN learning_stages ls ON ls.id=t."learningStageId" AND ls."deletedAt" IS NULL AND ls."planId"=lp.id
      WHERE t.id=$1 AND t."deletedAt" IS NULL`, [links.taskId])
    check(task, '关联的待办不存在或已在回收站。', 404)
    for (const key of ['projectId', 'planId', 'stageId']) {
      if (!task[key]) continue
      check(!links[key] || task[key] === links[key], '所选待办与项目、学习计划或阶段不匹配。', 409)
      links[key] = task[key]
    }
  }
  if (links.projectId && !session.projectId) {
    const project = await one(db, 'SELECT id FROM projects WHERE id=$1 AND "deletedAt" IS NULL', [links.projectId])
    check(project, '关联的项目不存在或已在回收站。', 404)
  }
  if (links.stageId && !session.stageId) {
    const stage = await one(db, 'SELECT "planId" FROM learning_stages WHERE id=$1 AND "deletedAt" IS NULL', [links.stageId])
    check(stage, '关联的学习阶段不存在或已在回收站。', 404)
    check(!links.planId || stage.planId === links.planId, '学习阶段与学习计划不匹配。', 409)
    links.planId = stage.planId
  }
  if (links.planId && !session.planId) {
    const plan = await one(db, 'SELECT id FROM learning_plans WHERE id=$1 AND "deletedAt" IS NULL', [links.planId])
    check(plan, '关联的学习计划不存在或已在回收站。', 404)
  }
  return links
}

export async function startFocus(db, body, now = local()) {
  const parsed = startSchema.safeParse(body)
  check(parsed.success, '请检查专注计时设置。')
  const nowDate = now instanceof Date ? now : now.toJSDate()
  const data = parsed.data

  const existing = await one(
    db,
    `SELECT * FROM focus_sessions WHERE status IN ('running','paused','awaiting_next') LIMIT 1 FOR UPDATE`,
  )
  check(!existing, '当前已有进行中的专注计时，请先结束或放弃当前计时。', 409)

  const { taskId, projectId, planId, stageId } = await resolveFocusLinks(db, data)
  const phaseEndsAt =
    data.mode === 'pomodoro' ? new Date(nowDate.getTime() + data.focusMinutes * 60_000) : null
  const session = await one(
    db,
    `INSERT INTO focus_sessions(
       mode, phase, status, "planId", "stageId", "taskId", label, "projectId",
       "focusMinutes", "shortBreakMinutes", "longBreakMinutes", "roundsPerCycle",
       "startedAt", "phaseStartedAt", "resumedAt", "phaseEndsAt", "focusMode"
     ) VALUES ($1,'focus','running',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$11,$12,$13) RETURNING *`,
    [
      data.mode,
      planId,
      stageId,
      taskId,
      data.label || '',
      projectId,
      data.focusMinutes,
      data.shortBreakMinutes,
      data.longBreakMinutes,
      data.roundsPerCycle,
      nowDate,
      phaseEndsAt,
      data.focusMode,
    ],
  )
  if (phaseEndsAt) await scheduleAlert(db, session.id, 'focus', phaseEndsAt)
  return enrichSession(session, nowDate.getTime())
}

export async function markFocusTask(db, updated) {
  if (updated.taskId && updated.elapsedSeconds > 0) {
    // Only a saved session counts toward task focus. Match the one-time
    // progress migration and respect a reset made while this timer was open.
    await db.query(
      `UPDATE tasks t SET "inProgress"=true, version=t.version+1, "updatedAt"=now()
       FROM focus_sessions f
       WHERE f.id=$1 AND t.id=f."taskId" AND t.status='active' AND t."deletedAt" IS NULL
         AND NOT t."inProgress" AND NOT EXISTS (
           SELECT FROM receipts r WHERE r.kind='task' AND r."targetId"=t.id
             AND r."createdAt">=f."createdAt" AND r.after->>'inProgress'='false'
             AND (r.before->>'inProgress'='true' OR r.before->>'status' IN ('completed','cancelled'))
         )`,
      [updated.id],
    )
  }
}

export async function controlFocus(db, body, now = local()) {
  const parsed = controlSchema.safeParse(body)
  check(parsed.success, '专注计时操作无效。')
  const { id, version, action } = parsed.data
  const nowDate = now instanceof Date ? now : now.toJSDate()
  const nowMs = nowDate.getTime()

  let session = await one(db, 'SELECT * FROM focus_sessions WHERE id=$1 FOR UPDATE', [id])
  check(session, '未找到专注计时记录。', 404)
  check(session.version === version, '计时状态已更新，请刷新后重试。', 409)
  check(['running', 'paused', 'awaiting_next'].includes(session.status), '该专注计时已结束。', 409)

  // If the current pomodoro phase already reached its end time, settle it before applying actions.
  if (session.status === 'running' && session.mode === 'pomodoro' && session.phaseEndsAt && Date.parse(session.phaseEndsAt) <= nowMs) {
    session = (await settleExpiredPhase(db, session, nowDate)) || session
  }

  let updated
  if (action === 'pause') {
    check(session.status === 'running', '当前不在运行状态，无法暂停。', 409)
    const delta = computeDelta(session, nowMs)
    const nextElapsed = session.phase === 'focus' ? session.elapsedSeconds + delta : session.elapsedSeconds
    const nextPhaseElapsed = session.phaseElapsedSeconds + delta
    await voidAlerts(db, session.id)
    updated = await one(
      db,
      `UPDATE focus_sessions
       SET status='paused', "elapsedSeconds"=$2, "phaseElapsedSeconds"=$3,
           "resumedAt"=NULL, "phaseEndsAt"=NULL, version=version+1, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [session.id, nextElapsed, nextPhaseElapsed],
    )
  } else if (action === 'resume') {
    check(session.status === 'paused', '当前不是暂停状态。', 409)
    const target = targetSecondsFor(session)
    const remaining = target == null ? null : Math.max(1, target - session.phaseElapsedSeconds)
    const phaseEndsAt = remaining == null ? null : new Date(nowMs + remaining * 1000)
    updated = await one(
      db,
      `UPDATE focus_sessions
       SET status='running', "resumedAt"=$2, "phaseEndsAt"=$3, version=version+1, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [session.id, nowDate, phaseEndsAt],
    )
    if (phaseEndsAt) await scheduleAlert(db, session.id, session.phase, phaseEndsAt)
  } else if (action === 'next_phase' || action === 'skip_break') {
    check(session.mode === 'pomodoro', '只有番茄钟模式支持切换阶段。')
    if (action === 'skip_break') check(session.phase !== 'focus', '当前处于专注阶段。')
    const delta = computeDelta(session, nowMs)
    const nextElapsed = session.phase === 'focus' ? session.elapsedSeconds + delta : session.elapsedSeconds
    let nextPhase, nextRounds = session.completedRounds
    if (action === 'skip_break') {
      nextPhase = 'focus'
    } else if (session.phase === 'focus') {
      if (session.status !== 'awaiting_next') nextRounds += 1
      nextPhase = nextRounds % session.roundsPerCycle === 0 ? 'long_break' : 'short_break'
    } else {
      nextPhase = 'focus'
    }
    const target = targetSecondsFor(session, nextPhase)
    const phaseEndsAt = new Date(nowMs + target * 1000)
    updated = await one(
      db,
      `UPDATE focus_sessions
       SET phase=$2, status='running', "elapsedSeconds"=$3, "phaseElapsedSeconds"=0,
           "completedRounds"=$4, "phaseStartedAt"=$5, "resumedAt"=$5, "phaseEndsAt"=$6,
           version=version+1, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [session.id, nextPhase, nextElapsed, nextRounds, nowDate, phaseEndsAt],
    )
    await scheduleAlert(db, session.id, nextPhase, phaseEndsAt)
  } else if (action === 'finish') {
    const delta = computeDelta(session, nowMs)
    const totalFocus = session.phase === 'focus' ? session.elapsedSeconds + delta : session.elapsedSeconds
    const finalPhaseElapsed = session.phaseElapsedSeconds + delta
    await voidAlerts(db, session.id)
    updated = await one(
      db,
      `UPDATE focus_sessions
       SET status='completed', "elapsedSeconds"=$2, "phaseElapsedSeconds"=$3,
           "resumedAt"=NULL, "phaseEndsAt"=NULL, "endedAt"=$4, version=version+1, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [session.id, totalFocus, finalPhaseElapsed, nowDate],
    )
    await markFocusTask(db, updated)
  } else if (action === 'abandon') {
    await voidAlerts(db, session.id)
    updated = await one(
      db,
      `UPDATE focus_sessions
       SET status='abandoned', "resumedAt"=NULL, "phaseEndsAt"=NULL, "endedAt"=$2,
           version=version+1, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [session.id, nowDate],
    )
  }

  return enrichSession(updated, nowMs)
}

export async function claimFocusAlert(db, now) {
  const minute = 60_000
  const day = 24 * 60 * minute
  await db.query(
    `UPDATE focus_alerts SET status='unknown', error='投递中断，无法核实送达。请查看通知中心，不会自动重发。'
     WHERE status='sending' AND ("claimedAt" IS NULL OR "claimedAt" < $1)`,
    [new Date(+now - minute)],
  )
  const due = await one(
    db,
    `SELECT a.id, a."sessionId", a.phase, a."scheduledAt",
            s."planId", s."taskId", s.label, s."focusMinutes", s."shortBreakMinutes", s."longBreakMinutes",
            p.title AS "planTitle", t.title AS "taskTitle"
     FROM focus_alerts a
     JOIN focus_sessions s ON s.id=a."sessionId"
     LEFT JOIN learning_plans p ON p.id=s."planId"
     LEFT JOIN tasks t ON t.id=s."taskId"
     WHERE a.status='pending' AND a."scheduledAt" <= $1 AND s.status IN ('running','awaiting_next')
     ORDER BY a."scheduledAt", a.id LIMIT 1 FOR UPDATE OF a`,
    [now],
  )
  if (!due) return null

  // Settle the running session so its DB state reflects phase completion even when browser is closed.
  const session = await one(db, 'SELECT * FROM focus_sessions WHERE id=$1 FOR UPDATE', [due.sessionId])
  if (session && session.status === 'running' && session.phase === due.phase) {
    await settleExpiredPhase(db, session, now)
  }

  const late = +now - Date.parse(due.scheduledAt)
  if (late > day) {
    return one(
      db,
      `UPDATE focus_alerts SET status='missed', error='超过 24 小时，未补发。' WHERE id=$1 RETURNING *`,
      [due.id],
    )
  }
  const row = await one(
    db,
    `UPDATE focus_alerts SET status='sending', "claimedAt"=$2, delayed=$3 WHERE id=$1 RETURNING *`,
    [due.id, now, late > minute],
  )
  const subject = due.taskTitle || due.planTitle || due.label || '专注计时'
  const minutes =
    due.phase === 'focus'
      ? due.focusMinutes
      : due.phase === 'short_break'
        ? due.shortBreakMinutes
        : due.longBreakMinutes
  return {
    ...row,
    table: 'focus_alerts',
    kind: 'focus',
    title: due.phase === 'focus' ? `番茄专注完成 · ${subject}` : `休息结束 · ${subject}`,
    phase: due.phase,
    minutes,
    planId: due.planId || null,
    taskId: due.taskId || null,
  }
}
