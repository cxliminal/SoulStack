import { validateChannelIds } from './notification-targets.mjs'
import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import { z } from 'zod'
import { check, local, one, tx, zone } from './db.mjs'
import { defaults } from './models.mjs'
import { validate } from './store.mjs'
import { duplicates } from './task-duplicates.mjs'
import { scopeTaskEdit } from '../shared/recurrence.mjs'
import { assertThreadIdle, createThread, getThread, recordThreadTurn } from './threads.mjs'
import { runAutomation, CodexError, selectionSchema } from './codex.mjs'
import { appUrl, notify } from './notify.mjs'
import { buildAutomationSnapshot, resolveWindow } from './automation-snapshot.mjs'
import { guardLearningAction, isLearningParent, learningGuards } from './chat-learning.mjs'
import { holidayConfig } from './holidays.mjs'
import {
  ACTION_MODES,
  AUTOMATION_KINDS,
  DATA_SCOPES,
  NOTIFICATION_POLICIES,
  TIME_WINDOWS,
  automationWindow,
  nextOccurrence,
  validateRRule,
} from '../shared/automations.mjs'

const uuid = z.uuid()

const automationInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(8000),
  kind: z.enum(AUTOMATION_KINDS).default('cron'),
  status: z.enum(['active', 'paused']).default('active'),
  rrule: z.string().trim().min(1).max(200),
  actionMode: z.enum(ACTION_MODES).default('readonly'),
  dataScopes: z
    .array(z.enum(DATA_SCOPES))
    .min(1)
    .max(DATA_SCOPES.length)
    .default(['tasks', 'projects', 'learning']),
  timeWindow: z.enum(TIME_WINDOWS).default('today'),
  notificationPolicy: z.enum(NOTIFICATION_POLICIES).default('on_findings'),
  channelIds: z.array(z.string().trim().min(1).max(80)).max(24).nullable().optional(),
  autoArchive: z.boolean().default(false),
  respectHolidays: z.boolean().default(false),
  targetThreadId: uuid.nullable().optional(),
  selection: selectionSchema.nullable().optional(),
  templateId: z.string().trim().max(64).nullable().optional(),
})

const manageSchema = z.strictObject({
  op: z.enum(['create', 'update', 'pause', 'resume', 'delete', 'restore', 'purge']),
  id: uuid.optional(),
  version: z.number().int().positive().optional(),
  confirm: uuid.optional(),
  changes: automationInputSchema.partial().optional(),
})

const runOpSchema = z.strictObject({
  op: z.enum(['read', 'unread', 'archive', 'unarchive', 'read_all']),
})

function compact(r) {
  return { id: r.id, title: r.title, version: r.version, kind: r.kind }
}

function prepareAutomationProposals(automation, snapshot, actions, now, holidays) {
  if (automation.actionMode !== 'propose' || !Array.isArray(actions) || !actions.length) return []
  const ids = actions.map(() => randomUUID())
  const allLive = snapshot.allLive
  const allowed = [...snapshot.records, ...snapshot.memories]
  const newProjects = actions.filter((a) => a?.kind === 'project' && a.op === 'create')
  const prepared = []

  for (const [i, a] of actions.entries()) {
    if (!a || typeof a !== 'object') continue
    const { kind, op, targetId } = a
    if (
      ![
        'task',
        'project',
        'milestone',
        'memory',
        'learningPlan',
        'learningStage',
        'learningEntry',
        'learningCard',
        'learningResource',
        'learningBlocker',
      ].includes(kind)
    )
      continue
    if (!['create', 'update', 'cancel', 'delete', 'complete', 'pause', 'resume'].includes(op)) continue

    const before =
      op === 'create'
        ? null
        : allowed.some((r) => r.id === targetId && r.kind === kind)
          ? allLive.find((r) => r.id === targetId && r.kind === kind)
          : null
    if (op !== 'create' && !before) continue

    const dep = a.dependsOn
    if (dep != null && (!Number.isInteger(dep) || dep >= i || !prepared.some((p) => p.id === ids[dep])))
      continue
    const parent = dep == null ? null : actions[dep]
    if (dep != null) {
      const validDep =
        parent &&
        ((newProjects.includes(parent) &&
          ((kind === 'project' && op === 'cancel') ||
            (['task', 'milestone'].includes(kind) && ['create', 'update'].includes(op)))) ||
          isLearningParent(parent, kind, op))
      if (!validDep) continue
    }

    const changes = { ...(a.changes || {}) }
    if ('status' in changes || 'seriesVersion' in changes || 'notifyChannelIds' in changes) continue
    if ('inProgress' in changes && (kind !== 'task' || op !== 'update' || before?.status !== 'active'))
      continue
    // A suggestion can only bind to records actually included in this run.
    const refs = {
      projectId: 'project',
      planId: 'learningPlan',
      learningPlanId: 'learningPlan',
      stageId: 'learningStage',
      learningStageId: 'learningStage',
      mentorId: 'person',
      recommenderId: 'person',
    }
    if (
      Object.entries(refs).some(
        ([field, type]) =>
          changes[field] && !allowed.some((item) => item.kind === type && item.id === changes[field]),
      )
    )
      continue
    if (kind === 'task' && before?.seriesActive && ['update', 'cancel'].includes(op)) {
      // The action comes from a report about this occurrence, never authorize a series rewrite.
      if (changes.repeatScope === 'series' || 'repeatRule' in changes) continue
      Object.assign(changes, scopeTaskEdit(before, op, changes))
    }
    const evidence = `[自动化 · ${automation.name}] ${(a.evidence || automation.prompt.slice(0, 120)).trim()}`

    try {
      guardLearningAction({
        kind,
        op,
        evidence,
        text: automation.prompt,
        before,
        changes,
        parent,
        now,
      })

      if (['create', 'update'].includes(op)) {
        for (const key of [
          'goal',
          'scope',
          'description',
          'evidenceText',
          'evidenceUrl',
          'reflection',
          'detail',
          'resolution',
          'notes',
          'url',
        ])
          if (changes[key] === null) changes[key] = ''
        const needsProject = parent?.kind === 'project' && ['task', 'milestone'].includes(kind)
        const needsPlan =
          parent?.kind === 'learningPlan' &&
          ['learningStage', 'learningEntry', 'learningCard', 'learningResource', 'learningBlocker'].includes(
            kind,
          )
        const needsTaskPlan = parent?.kind === 'learningPlan' && kind === 'task'
        const needsStage =
          parent?.kind === 'learningStage' &&
          ['learningEntry', 'learningCard', 'learningResource', 'learningBlocker'].includes(kind)
        const needsTaskStage = parent?.kind === 'learningStage' && kind === 'task'

        const proposed = {
          ...changes,
          ...(needsProject ? { projectId: ids[dep] } : {}),
          ...(needsPlan ? { planId: ids[dep] } : {}),
          ...(needsTaskPlan ? { learningPlanId: ids[dep] } : {}),
          ...(needsStage ? { planId: ids[dep], stageId: ids[dep] } : {}),
          ...(needsTaskStage ? { learningPlanId: ids[dep], learningStageId: ids[dep] } : {}),
        }
        const valid = validate(kind, proposed, before, false, holidays)
        if (needsProject) delete valid.projectId
        if (needsPlan) delete valid.planId
        if (needsTaskPlan) delete valid.learningPlanId
        if (needsStage) {
          delete valid.planId
          delete valid.stageId
        }
        if (needsTaskStage) {
          delete valid.learningPlanId
          delete valid.learningStageId
        }
        Object.assign(changes, valid)
      } else {
        const statusMap = {
          cancel: 'cancelled',
          complete: kind === 'learningBlocker' ? 'resolved' : 'completed',
          pause: 'paused',
          resume: 'active',
        }
        if (statusMap[op]) validate(kind, { ...changes, status: statusMap[op] }, before, false, holidays)
      }

      const project =
        changes.projectId && allLive.find((r) => r.id === changes.projectId && r.kind === 'project')
      if (changes.projectId && !project) continue

      const guards = {
        duplicates: duplicates(allLive, { ...a, changes }),
        project: project ? compact(project) : null,
        ...learningGuards(allLive, changes, compact),
      }
      prepared.push({
        id: ids[i],
        kind,
        op,
        targetId: op === 'create' ? null : targetId,
        evidence,
        changes,
        guards,
        before,
        dependsOn: parent ? ids[dep] : null,
      })
    } catch {
      // Skip individual malformed or guardrail-blocked actions rather than crashing the whole report run.
    }
  }
  return prepared
}

export async function automationsState(db) {
  const { rows: rules } = await db.query(
    `SELECT a.*,
       (SELECT count(*)::int FROM automation_runs r WHERE r."automationId"=a.id) AS "runCount",
       (SELECT r.status FROM automation_runs r WHERE r."automationId"=a.id ORDER BY r."createdAt" DESC LIMIT 1) AS "lastStatus"
     FROM automations a
     ORDER BY a."deletedAt" NULLS FIRST, a.status ASC, a."createdAt" DESC`,
  )
  const { rows: runs } = await db.query(
    `SELECT r.*, a.name AS "automationName", a.kind AS "automationKind", a."actionMode",
       (SELECT count(*)::int FROM proposals p WHERE p."conversationId"=r."conversationId" AND p.status IN ('pending','waiting')) AS "pendingProposals"
     FROM automation_runs r
     JOIN automations a ON a.id = r."automationId"
     ORDER BY r."createdAt" DESC
     LIMIT 100`,
  )
  const unreadCount = runs.filter(
    (r) => !r.archivedAt && (r.readAt === null || r.status === 'needs_review' || r.pendingProposals > 0),
  ).length
  return { rules, runs, unreadCount }
}

export async function manageAutomation(db, body, now = local()) {
  const parsed = manageSchema.safeParse(body)
  check(parsed.success, '请检查自动化规则的参数。')
  const { op, id, version, confirm } = parsed.data
  // Zod defaults on automationInputSchema are useful for creates, but a
  // partial update must only merge keys the caller actually supplied.
  const parsedChanges = parsed.data.changes || {}
  const rawChanges = body?.changes
  const changes =
    op === 'update' && rawChanges && typeof rawChanges === 'object' && !Array.isArray(rawChanges)
      ? Object.fromEntries(Object.keys(rawChanges).map((key) => [key, parsedChanges[key]]))
      : parsedChanges
  const nowDate = now instanceof Date ? now : now.toJSDate()

  const before =
    op === 'create' ? null : await one(db, 'SELECT * FROM automations WHERE id=$1 FOR UPDATE', [id])
  if (op !== 'create') {
    check(before, '自动化规则不存在。', 404)
    check(before.version === version, '规则内容已变化，请刷新后再操作。', 409)
    check(
      Boolean(before.deletedAt) === ['restore', 'purge'].includes(op),
      '规则状态已变化，请刷新后重试。',
      409,
    )
  }

  let after = null
  if (op === 'create') {
    const valid = automationInputSchema.safeParse(changes)
    check(valid.success, '请填写完整的自动化名称、指令和调度配置。')
    const data = valid.data
    if (data.channelIds != null) data.channelIds = await validateChannelIds(db, data.channelIds)
    const rruleErr = validateRRule(data.rrule)
    check(!rruleErr, rruleErr)
    if (data.targetThreadId) {
      const thread = await getThread(db, data.targetThreadId)
      check(thread, '绑定的对话线程不存在。', 404)
    }
    const holidays = data.respectHolidays ? await holidayConfig(db) : null
    const nextRunAt =
      data.status === 'active'
        ? nextOccurrence(data.rrule, nowDate, zone, {
            respectHolidays: data.respectHolidays,
            holidayConfig: holidays,
          })
        : null
    after = await one(
      db,
      `INSERT INTO automations(
         name, prompt, kind, status, rrule, "actionMode", "dataScopes", "timeWindow",
         "notificationPolicy", "channelIds", "autoArchive", "respectHolidays", "targetThreadId", selection, "templateId", "nextRunAt"
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [
        data.name,
        data.prompt,
        data.kind,
        data.status,
        data.rrule,
        data.actionMode,
        [...new Set(data.dataScopes)],
        data.timeWindow,
        data.notificationPolicy,
        Array.isArray(data.channelIds) ? [...new Set(data.channelIds)] : null,
        data.autoArchive,
        data.respectHolidays,
        data.kind === 'heartbeat' ? data.targetThreadId || null : null,
        data.selection || null,
        data.templateId || null,
        nextRunAt,
      ],
    )
  } else if (op === 'update') {
    const merged = {
      name: changes.name ?? before.name,
      prompt: changes.prompt ?? before.prompt,
      kind: changes.kind ?? before.kind,
      status: changes.status ?? before.status,
      rrule: changes.rrule ?? before.rrule,
      actionMode: changes.actionMode ?? before.actionMode,
      dataScopes: changes.dataScopes ?? before.dataScopes,
      timeWindow: changes.timeWindow ?? before.timeWindow,
      notificationPolicy: changes.notificationPolicy ?? before.notificationPolicy,
      channelIds: 'channelIds' in changes ? changes.channelIds : before.channelIds,
      autoArchive: changes.autoArchive ?? before.autoArchive,
      respectHolidays: changes.respectHolidays ?? before.respectHolidays ?? false,
      targetThreadId: 'targetThreadId' in changes ? changes.targetThreadId : before.targetThreadId,
      selection: 'selection' in changes ? changes.selection : before.selection,
      templateId: 'templateId' in changes ? changes.templateId : before.templateId,
    }
    const valid = automationInputSchema.safeParse(merged)
    check(valid.success, '请检查修改后的自动化规则内容。')
    const data = valid.data
    if (data.channelIds != null) data.channelIds = await validateChannelIds(db, data.channelIds)
    const rruleErr = validateRRule(data.rrule)
    check(!rruleErr, rruleErr)
    if (data.kind === 'heartbeat' && data.targetThreadId) {
      const thread = await getThread(db, data.targetThreadId)
      check(thread, '绑定的对话线程不存在。', 404)
    }
    const needRecalc =
      data.status === 'active' &&
      (data.rrule !== before.rrule ||
        data.respectHolidays !== Boolean(before.respectHolidays) ||
        before.status !== 'active' ||
        !before.nextRunAt)
    const holidays = needRecalc && data.respectHolidays ? await holidayConfig(db) : null
    const nextRunAt =
      data.status === 'paused'
        ? null
        : needRecalc
          ? nextOccurrence(data.rrule, nowDate, zone, {
              respectHolidays: data.respectHolidays,
              holidayConfig: holidays,
            })
          : before.nextRunAt
    after = await one(
      db,
      `UPDATE automations
       SET name=$2, prompt=$3, kind=$4, status=$5, rrule=$6, "actionMode"=$7, "dataScopes"=$8,
           "timeWindow"=$9, "notificationPolicy"=$10, "channelIds"=$11, "autoArchive"=$12, "respectHolidays"=$13, "targetThreadId"=$14,
           selection=$15, "templateId"=$16, "nextRunAt"=$17, version=version+1, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [
        id,
        data.name,
        data.prompt,
        data.kind,
        data.status,
        data.rrule,
        data.actionMode,
        [...new Set(data.dataScopes)],
        data.timeWindow,
        data.notificationPolicy,
        Array.isArray(data.channelIds) ? [...new Set(data.channelIds)] : null,
        data.autoArchive,
        data.respectHolidays,
        data.kind === 'heartbeat' ? data.targetThreadId || null : null,
        data.selection || null,
        data.templateId || null,
        nextRunAt,
      ],
    )
  } else if (op === 'pause') {
    after = await one(
      db,
      `UPDATE automations SET status='paused', "nextRunAt"=NULL, version=version+1, "updatedAt"=now() WHERE id=$1 RETURNING *`,
      [id],
    )
  } else if (op === 'resume') {
    const holidays = before.respectHolidays ? await holidayConfig(db) : null
    const nextRunAt = nextOccurrence(before.rrule, nowDate, zone, {
      respectHolidays: Boolean(before.respectHolidays),
      holidayConfig: holidays,
    })
    after = await one(
      db,
      `UPDATE automations SET status='active', "nextRunAt"=$2, version=version+1, "updatedAt"=now() WHERE id=$1 RETURNING *`,
      [id, nextRunAt],
    )
  } else if (op === 'delete') {
    after = await one(
      db,
      `UPDATE automations SET "deletedAt"=now(), "nextRunAt"=NULL, version=version+1, "updatedAt"=now() WHERE id=$1 RETURNING *`,
      [id],
    )
  } else if (op === 'restore') {
    const holidays = before.respectHolidays ? await holidayConfig(db) : null
    const nextRunAt =
      before.status === 'active'
        ? nextOccurrence(before.rrule, nowDate, zone, {
            respectHolidays: Boolean(before.respectHolidays),
            holidayConfig: holidays,
          })
        : null
    after = await one(
      db,
      `UPDATE automations SET "deletedAt"=NULL, "nextRunAt"=$2, version=version+1, "updatedAt"=now() WHERE id=$1 RETURNING *`,
      [id, nextRunAt],
    )
  } else if (op === 'purge') {
    check(confirm === id, '请单独确认永久删除。')
    const running = await one(
      db,
      `SELECT id FROM automation_runs WHERE "automationId"=$1 AND status='running'`,
      [id],
    )
    check(!running, '自动化仍在运行，请稍后再永久删除。', 409)
    await db.query('DELETE FROM automations WHERE id=$1', [id])
  }

  const receipt = await one(
    db,
    `INSERT INTO receipts(actor,kind,op,"targetId",title,before,after)
     VALUES ('manual','automation',$1,$2,$3,$4,$5)
     RETURNING id,actor,kind,op,"targetId",title,"proposalId","createdAt"`,
    [op, (after || before).id, (after || before).name, before, after],
  )
  return { automation: after, receipt }
}

export async function manageAutomationRun(db, id, body) {
  const parsed = runOpSchema.safeParse(body)
  check(parsed.success, '操作无效。')
  const { op } = parsed.data
  if (op === 'read_all') {
    await db.query(
      `UPDATE automation_runs SET "readAt"=now(), "updatedAt"=now() WHERE "readAt" IS NULL AND "archivedAt" IS NULL`,
    )
    return { ok: true }
  }
  check(uuid.safeParse(id).success, '运行记录编号无效。')
  const run = await one(db, 'SELECT * FROM automation_runs WHERE id=$1 FOR UPDATE', [id])
  check(run, '未找到该自动化运行记录。', 404)
  if (op === 'read') {
    return one(
      db,
      `UPDATE automation_runs SET "readAt"=COALESCE("readAt", now()), "updatedAt"=now() WHERE id=$1 RETURNING *`,
      [id],
    )
  }
  if (op === 'unread') {
    return one(db, `UPDATE automation_runs SET "readAt"=NULL, "updatedAt"=now() WHERE id=$1 RETURNING *`, [
      id,
    ])
  }
  if (op === 'archive') {
    return one(
      db,
      `UPDATE automation_runs SET "archivedAt"=now(), "archivedReason"='user_archived', "readAt"=COALESCE("readAt", now()),
         status=CASE WHEN status='completed' THEN 'archived' ELSE status END, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [id],
    )
  }
  return one(
    db,
    `UPDATE automation_runs SET "archivedAt"=NULL, "archivedReason"=NULL,
       status=CASE WHEN status='archived' THEN 'completed' ELSE status END, "updatedAt"=now()
     WHERE id=$1 RETURNING *`,
    [id],
  )
}

export async function claimDueAutomation(db, now = new Date()) {
  const due = await one(
    db,
    `SELECT a.* FROM automations a
     WHERE a.status='active' AND a."deletedAt" IS NULL AND a."nextRunAt" IS NOT NULL AND a."nextRunAt" <= $1
       AND NOT EXISTS (
         SELECT 1 FROM conversations c WHERE c."threadId"=a."targetThreadId" AND c.status='generating'
       )
       AND NOT EXISTS (
         SELECT 1 FROM automation_runs r WHERE r."automationId"=a.id AND r.status='running'
       )
     ORDER BY a."nextRunAt", a.id LIMIT 1 FOR UPDATE OF a`,
    [now],
  )
  if (!due) return null
  // Advance nextRunAt strictly past `now` so a sleeping Mac never storms missed intervals.
  const holidays = due.respectHolidays ? await holidayConfig(db) : null
  const nextRunAt = nextOccurrence(due.rrule, now, zone, {
    anchor: due.nextRunAt,
    respectHolidays: Boolean(due.respectHolidays),
    holidayConfig: holidays,
  })
  return one(db, `UPDATE automations SET "nextRunAt"=$2, "updatedAt"=now() WHERE id=$1 RETURNING *`, [
    due.id,
    nextRunAt,
  ])
}

// Model calls run outside the transaction. The scheduler can time out that
// call or the owner can change the rule while a provider is still replying.
async function lockRun(db, { automation, turn, runRow }) {
  const run = await one(db, 'SELECT * FROM automation_runs WHERE id=$1 FOR UPDATE', [runRow.id])
  check(run, '本次运行已不存在。', 409)
  if (run.status !== 'running') return { finished: run }
  const rule = await one(db, 'SELECT version, "deletedAt" FROM automations WHERE id=$1 FOR UPDATE', [
    automation.id,
  ])
  const conversation = await one(db, 'SELECT status FROM conversations WHERE id=$1 FOR UPDATE', [turn.id])
  const changed = !rule || !!rule.deletedAt || rule.version !== automation.version
  return { changed, interrupted: conversation?.status !== 'generating' }
}

async function deliverResult(pool, automation, run, title, body, now, send) {
  try {
    const current = await one(pool, 'SELECT version FROM automations WHERE id=$1 AND "deletedAt" IS NULL', [
      automation.id,
    ])
    if (current?.version !== automation.version) return
    const delivery = await send({
      id: run.id,
      title,
      body,
      now,
      scenario: 'automation',
      url: appUrl('automations/' + run.id),
      ...(Array.isArray(automation.channelIds) ? { channelIds: automation.channelIds } : {}),
    })
    if (!delivery?.skipped && delivery?.delivered !== false) {
      const sent = await one(
        pool,
        'UPDATE automation_runs SET "notifiedAt"=now() WHERE id=$1 RETURNING "notifiedAt"',
        [run.id],
      )
      run.notifiedAt = sent?.notifiedAt ?? null
    }
  } catch {
    // Delivery is tracked independently. A notification error must never re-run the rule.
  }
}

export async function executeAutomation(
  pool,
  automationId,
  {
    trigger = 'scheduled',
    now = local(),
    model = runAutomation,
    send = notify,
    resolveSelection = null,
  } = {},
) {
  const nextDue = automationId === null && trigger === 'scheduled'
  check(nextDue || uuid.safeParse(automationId).success, '自动化编号无效。')
  const dt = now instanceof Date ? DateTime.fromJSDate(now, { zone }) : now.setZone(zone)
  const nowDate = dt.toJSDate()

  // Phase 1: Claim run & create thread/conversation/run row atomically
  const setup = await tx(pool, async (db) => {
    const automation = nextDue
      ? await claimDueAutomation(db, nowDate)
      : await one(db, 'SELECT * FROM automations WHERE id=$1 FOR UPDATE', [automationId])
    if (nextDue && !automation) return null
    check(automation && !automation.deletedAt, '自动化规则不存在或已在回收站。', 404)
    const activeRun = await one(
      db,
      `SELECT id FROM automation_runs WHERE "automationId"=$1 AND status='running' LIMIT 1`,
      [automation.id],
    )
    check(!activeRun, '该自动化规则正在运行中，请稍后再试。', 409)

    // Claiming the schedule and recording a quiet Saturday are one transaction.
    // No model discovery, business data load, empty chat or notification.
    const window = resolveWindow(automationWindow(automation), dt)
    if (window.skip) {
      await db.query('UPDATE automations SET "lastRunAt"=$2, "updatedAt"=now() WHERE id=$1', [
        automation.id,
        nowDate,
      ])
      const skipped = await one(
        db,
        `INSERT INTO automation_runs("automationId",trigger,status,"hasFindings","inboxTitle","inboxSummary",
          report,"startedAt","finishedAt","readAt","archivedAt","archivedReason")
         VALUES ($1,$2,'archived',false,$3,'今天是非月末周六，按规则跳过报告。',$4,$5,$5,$5,$5,'quiet_saturday')
         RETURNING *`,
        [automation.id, trigger, automation.name, { ruleVersion: automation.version, window }, nowDate],
      )
      return { skipped }
    }

    // Persist the intended selection before discovery, which may be slow or offline.
    const selection = automation.selection ?? (await defaults(db))

    let thread = null
    if (automation.kind === 'heartbeat' && automation.targetThreadId) {
      thread = await getThread(db, automation.targetThreadId)
      if (thread) await assertThreadIdle(db, thread.id)
    }
    if (!thread) {
      const title =
        automation.kind === 'heartbeat'
          ? `[自动化] ${automation.name}`
          : `[自动化] ${automation.name} · ${dt.toFormat('MM-dd HH:mm')}`
      thread = await createThread(db, {
        title: title.slice(0, 80),
        provider: selection.provider,
        workspaceDirIds: [],
      })
      if (automation.kind === 'heartbeat') {
        await db.query('UPDATE automations SET "targetThreadId"=$2, "updatedAt"=now() WHERE id=$1', [
          automation.id,
          thread.id,
        ])
      }
    }

    const turn = await one(
      db,
      `INSERT INTO conversations("threadId", text, selection, status) VALUES ($1,$2,$3,'generating') RETURNING id`,
      [thread.id, `[定时自动化 · ${automation.name}]\n${automation.prompt}`, selection],
    )
    const runRow = await one(
      db,
      `INSERT INTO automation_runs("automationId","threadId","conversationId",trigger,status,"inboxTitle","startedAt")
       VALUES ($1,$2,$3,$4,'running',$5,$6) RETURNING *`,
      [automation.id, thread.id, turn.id, trigger, automation.name, nowDate],
    )
    return { automation, thread, turn, runRow, selection, window }
  })
  if (!setup) return null
  if (setup.skipped) return setup.skipped

  const { automation, thread, turn, runRow } = setup
  try {
    const selection = resolveSelection ? await resolveSelection(setup.selection) : setup.selection
    // The destination thread can also contain a personal chat or a wider-scoped rule.
    // Only carry forward deterministic aggregates from this exact rule version.
    const { snapshot, previous, holidays } = await tx(
      pool,
      async (db) => {
        const snapshot = await buildAutomationSnapshot(
          db,
          { dataScopes: automation.dataScopes, timeWindow: setup.window.key },
          dt,
        )
        const previous =
          automation.kind === 'heartbeat'
            ? await one(
                db,
                `SELECT "startedAt",report->'window' AS "window",report->'metrics' AS metrics
         FROM automation_runs WHERE "automationId"=$1 AND "threadId"=$2 AND report->>'ruleVersion'=$3
           AND status IN ('completed','needs_review','archived') AND "startedAt" <= $4
         ORDER BY "startedAt" DESC,"createdAt" DESC,id DESC LIMIT 1`,
                [automation.id, thread.id, String(automation.version), nowDate],
              )
            : undefined
        return {
          snapshot,
          previous,
          holidays: automation.actionMode === 'propose' ? await holidayConfig(db) : null,
        }
      },
      false,
    )
    const ai = await model(
      {
        automationName: automation.name,
        prompt: automation.prompt,
        actionMode: automation.actionMode,
        now: dt.toFormat('yyyy-MM-dd HH:mm'),
        timeZone: zone,
        window: snapshot.window,
        metrics: snapshot.metrics,
        records: snapshot.records,
        memories: snapshot.memories,
        ...(previous ? { previous } : {}),
      },
      selection,
      {},
    )

    const proposals = prepareAutomationProposals(automation, snapshot, ai.actions, dt, holidays)
    const skippedActions = Math.max(0, (ai.actions?.length || 0) - proposals.length)
    const hasFindings = Boolean(ai.hasFindings || proposals.length > 0 || skippedActions)
    const inboxSummary = skippedActions
      ? `${ai.inboxSummary}（${skippedActions} 项建议未通过数据范围、依赖或内容校验，未生成提案。）`
      : ai.inboxSummary
    const shouldAutoArchive = !hasFindings && proposals.length === 0 && automation.autoArchive
    const finalStatus = proposals.length > 0 ? 'needs_review' : shouldAutoArchive ? 'archived' : 'completed'
    const report = {
      ruleVersion: automation.version,
      skippedActions,
      window: snapshot.window,
      metrics: snapshot.metrics,
      sourceLinks: snapshot.sourceLinks,
      sections: ai.sections || [],
    }

    const completedRun = await tx(pool, async (db) => {
      const state = await lockRun(db, setup)
      if (state.finished) return null
      check(!state.changed && !state.interrupted, '规则或对话已变化，请按新设置重新运行。', 409)
      await db.query(`UPDATE conversations SET summary=$2, status='ready' WHERE id=$1`, [
        turn.id,
        inboxSummary,
      ])
      await recordThreadTurn(db, thread.id, {
        text: automation.name,
      })
      for (const [i, p] of proposals.entries()) {
        await db.query(
          `INSERT INTO proposals(id,"conversationId",kind,op,"targetId",before,changes,evidence,"dependsOn",guards,ordinal)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            p.id,
            turn.id,
            p.kind,
            p.op,
            p.targetId,
            p.before,
            p.changes,
            p.evidence,
            p.dependsOn,
            p.guards,
            i,
          ],
        )
      }
      await db.query('UPDATE automations SET "lastRunAt"=$2, "updatedAt"=now() WHERE id=$1', [
        automation.id,
        nowDate,
      ])
      return one(
        db,
        `UPDATE automation_runs
         SET status=$2, "hasFindings"=$3, "inboxTitle"=$4, "inboxSummary"=$5, report=$6,
             "proposalCount"=$7, "archivedAt"=$8, "archivedReason"=$9, "readAt"=$10,
             "finishedAt"=now(), "updatedAt"=now()
         WHERE id=$1 RETURNING *`,
        [
          runRow.id,
          finalStatus,
          hasFindings,
          ai.inboxTitle,
          inboxSummary,
          report,
          proposals.length,
          shouldAutoArchive ? nowDate : null,
          shouldAutoArchive ? 'no_findings' : null,
          shouldAutoArchive ? nowDate : null,
        ],
      )
    })

    if (!completedRun) return one(pool, 'SELECT * FROM automation_runs WHERE id=$1', [runRow.id])
    // Evaluate notification policy
    const shouldNotify =
      automation.notificationPolicy === 'always' ||
      (automation.notificationPolicy === 'on_findings' && (hasFindings || proposals.length > 0))
    if (shouldNotify) {
      await deliverResult(
        pool,
        automation,
        completedRun,
        proposals.length > 0 ? `自动化待审批 · ${ai.inboxTitle}` : ai.inboxTitle,
        inboxSummary,
        nowDate,
        send,
      )
    }
    return completedRun
  } catch (err) {
    let notifyFailure = false
    const failedRun = await tx(pool, async (db) => {
      const state = await lockRun(db, setup)
      if (state.finished) return state.finished
      notifyFailure = !state.changed && !state.interrupted
      const message = !notifyFailure
        ? '规则或对话已变化，已丢弃本次结果，请按新设置重新运行。'
        : err instanceof CodexError || err?.status
          ? err.message
          : '自动化执行失败，请检查模型配置后重试。'
      await db.query(
        `UPDATE conversations SET error=$2, status='failed' WHERE id=$1 AND status='generating'`,
        [turn.id, message],
      )
      await db.query('UPDATE automations SET "lastRunAt"=$2, "updatedAt"=now() WHERE id=$1', [
        automation.id,
        nowDate,
      ])
      return one(
        db,
        `UPDATE automation_runs
         SET status='failed', "hasFindings"=true, "inboxTitle"=$2, "inboxSummary"=$3, error=$3,
             "finishedAt"=now(), "updatedAt"=now()
         WHERE id=$1 RETURNING *`,
        [runRow.id, `${automation.name}（运行失败）`, message],
      )
    })
    if (notifyFailure && ['always', 'on_findings', 'on_error'].includes(automation.notificationPolicy)) {
      await deliverResult(
        pool,
        automation,
        failedRun,
        `自动化运行失败 · ${automation.name}`,
        failedRun.error,
        nowDate,
        send,
      )
    }
    return failedRun
  }
}
