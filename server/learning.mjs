import { z } from 'zod'
import { check, one } from './db.mjs'
import { LEARNING_ENTRY_TYPES, LEARNING_PLAN_STATUSES, LEARNING_STAGE_STATUSES, learningTemplates } from '../shared/learning.mjs'
import {
  CARD_TYPES,
  SCHEDULE_MODES,
  RESOURCE_TYPES,
  RESOURCE_STATUSES,
  BLOCKER_STATUSES,
  normalizeEbbinghausSteps,
} from '../shared/spaced-repetition.mjs'

const title = z.string().trim().min(1).max(500)
const note = z.string().trim().max(4000)
const day = z.iso.date().nullable()
const uuid = z.uuid()

const safeUrl = z
  .string()
  .trim()
  .max(2000)
  .refine(
    (v) => {
      if (!v) return true
      try {
        const parsed = new URL(v)
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      } catch {
        return false
      }
    },
    { message: '参考链接需以 http:// 或 https:// 开头' },
  )

export const learningPlanFields = z.strictObject({
  title,
  goal: note,
  description: note,
  startDate: day,
  targetDate: day,
  weeklyGoalMinutes: z.number().int().min(1).max(10080).nullable(),
  weeklyGoalDays: z.number().int().min(1).max(7).nullable(),
  status: z.enum(LEARNING_PLAN_STATUSES),
})

export const learningStageFields = z.strictObject({
  title,
  goal: note,
  planId: uuid,
  ordinal: z.number().int().min(0).max(1000),
  startDate: day,
  targetDate: day,
  status: z.enum(LEARNING_STAGE_STATUSES),
})

export const learningEntryFields = z.strictObject({
  title,
  planId: uuid,
  stageId: uuid.nullable(),
  taskId: uuid.nullable(),
  focusSessionId: uuid.nullable(),
  entryType: z.enum(LEARNING_ENTRY_TYPES),
  studiedOn: z.iso.date(),
  durationMinutes: z.number().int().min(1).max(1440).nullable(),
  evidenceText: note,
  evidenceUrl: safeUrl,
  reflection: z.string().trim().max(8000),
})

export const learningCardFields = z.strictObject({
  title,
  planId: uuid,
  stageId: uuid.nullable(),
  sourceBlockerId: uuid.nullable(),
  cardType: z.enum(CARD_TYPES),
  front: z.string().trim().min(1).max(4000),
  back: z.string().trim().min(1).max(8000),
  scheduleMode: z.enum(SCHEDULE_MODES),
  ebbinghausSteps: z.array(z.number().int().min(1).max(3650)).min(1).max(16),
  nextReviewDate: z.iso.date(),
  suspended: z.boolean(),
})

export const learningResourceFields = z.strictObject({
  title,
  planId: uuid,
  stageId: uuid.nullable(),
  recommenderId: uuid.nullable(),
  resourceType: z.enum(RESOURCE_TYPES),
  url: safeUrl,
  unit: z.string().trim().min(1).max(24),
  progressCurrent: z.number().int().min(0).max(1_000_000),
  progressTotal: z.number().int().min(1).max(1_000_000).nullable(),
  status: z.enum(RESOURCE_STATUSES),
  notes: note,
})

export const learningBlockerFields = z.strictObject({
  title,
  planId: uuid,
  stageId: uuid.nullable(),
  mentorId: uuid.nullable(),
  detail: note,
  status: z.enum(BLOCKER_STATUSES),
  resolution: z.string().trim().max(8000),
})

export function validateLearning(kind, data, before) {
  const after = { ...before, ...data }
  if (kind === 'learningPlan' || kind === 'learningStage') {
    check(
      !after.startDate || !after.targetDate || after.startDate <= after.targetDate,
      '目标完成日期不能早于计划开始日期。',
    )
  }
  if (kind === 'learningStage') {
    check(after.planId, '学习阶段需要关联学习计划。')
  }
  if (kind === 'learningEntry') {
    check(after.planId, '学习记录需要关联学习计划。')
    check(after.studiedOn, '请填写实际学习日期。')
  }
  if (kind === 'learningCard') {
    check(after.planId, '复习卡片需要关联学习计划。')
    check(after.front && after.back, '请填写复习卡片的正面和背面内容。')
    if (data.ebbinghausSteps) data.ebbinghausSteps = normalizeEbbinghausSteps(data.ebbinghausSteps)
  }
  if (kind === 'learningResource') {
    check(after.planId, '学习资料需要关联学习计划。')
    if (after.progressTotal != null) {
      check(
        (after.progressCurrent ?? 0) <= after.progressTotal,
        '当前进度不能大于总进度。',
      )
    }
    if (!before && data.status === undefined && (data.progressCurrent || 0) > 0) {
      data.status =
        data.progressTotal != null && data.progressCurrent >= data.progressTotal
          ? 'completed'
          : 'in_progress'
    }
  }
  if (kind === 'learningBlocker') {
    check(after.planId, '卡点记录需要关联学习计划。')
  }
}

export async function checkLearningLinks(db, kind, op, before, data) {
  if (kind === 'learningStage') {
    const planId = data.planId || (op === 'restore' ? before?.planId : null)
    if (planId) {
      const plan = await one(db, 'SELECT id,"deletedAt" FROM learning_plans WHERE id=$1', [planId])
      check(plan && !plan.deletedAt, '关联的学习计划在回收站或已不存在，请先恢复计划。', 409)
    }
    if (op === 'create' && data.ordinal === undefined) {
      const next = await one(
        db,
        'SELECT COALESCE(MAX(ordinal), -1) + 1 AS next FROM learning_stages WHERE "planId"=$1 AND "deletedAt" IS NULL',
        [data.planId],
      )
      data.ordinal = next.next
    }
    return
  }

  if (['learningEntry', 'learningCard', 'learningResource', 'learningBlocker'].includes(kind)) {
    const planId = data.planId || before?.planId
    if (data.planId || op === 'restore') {
      const plan = await one(db, 'SELECT id,"deletedAt" FROM learning_plans WHERE id=$1', [planId])
      check(plan && !plan.deletedAt, '关联的学习计划在回收站或已不存在，请先恢复计划。', 409)
    }
    const stageId = 'stageId' in data ? data.stageId : op === 'restore' || data.planId ? before?.stageId : undefined
    if (stageId) {
      const stage = await one(db, 'SELECT id,"planId","deletedAt" FROM learning_stages WHERE id=$1', [stageId])
      check(stage && !stage.deletedAt, '关联的学习阶段在回收站或已不存在。', 409)
      check(stage.planId === planId, '所选学习阶段不属于当前学习计划。')
    }
    if (kind === 'learningEntry') {
      const taskId = 'taskId' in data ? data.taskId : undefined
      if (taskId) {
        const task = await one(db, 'SELECT id,"deletedAt" FROM tasks WHERE id=$1', [taskId])
        check(task && !task.deletedAt, '关联的待办在回收站或已不存在。', 409)
      }
      const focusId = 'focusSessionId' in data ? data.focusSessionId : op === 'restore' ? before?.focusSessionId : null
      if (focusId) {
        const session = await one(db, 'SELECT status FROM focus_sessions WHERE id=$1 FOR UPDATE', [focusId])
        check(session, '关联的专注记录不存在。', 404)
        check(session.status === 'completed', '只能为已结束的专注计时结算。', 409)
        const used = await one(db,
          'SELECT id FROM learning_entries WHERE "focusSessionId"=$1 AND "deletedAt" IS NULL AND id IS DISTINCT FROM $2',
          [focusId, before?.id ?? null],
        )
        check(!used, '这次专注已保存为学习记录，请直接编辑原记录。', 409)
      }
    }
    const blockerId = 'sourceBlockerId' in data ? data.sourceBlockerId : data.planId || op === 'restore' ? before?.sourceBlockerId : null
    if (kind === 'learningCard' && blockerId) {
      const blocker = await one(db, 'SELECT id,"planId","deletedAt" FROM learning_blockers WHERE id=$1', [
        blockerId,
      ])
      check(blocker && !blocker.deletedAt, '关联的卡点不存在或已在回收站。', 409)
      check(blocker.planId === planId, '所选卡点不属于当前学习计划。')
    }
    if (kind === 'learningResource' && 'recommenderId' in data && data.recommenderId) {
      const person = await one(db, 'SELECT id,"deletedAt" FROM people WHERE id=$1', [data.recommenderId])
      check(person && !person.deletedAt, '所选推荐人在回收站或已不存在。', 409)
    }
    if (kind === 'learningBlocker' && 'mentorId' in data && data.mentorId) {
      const person = await one(db, 'SELECT id,"deletedAt" FROM people WHERE id=$1', [data.mentorId])
      check(person && !person.deletedAt, '所选请教对象在回收站或已不存在。', 409)
    }
    return
  }

  if (kind === 'task') {
    const nextPlanId = 'learningPlanId' in data ? data.learningPlanId : before?.learningPlanId
    const nextStageId = 'learningStageId' in data ? data.learningStageId : before?.learningStageId

    if ('learningPlanId' in data && !data.learningPlanId && !('learningStageId' in data) && before?.learningStageId) {
      data.learningStageId = null
    }
    if ('learningStageId' in data && data.learningStageId) {
      const stage = await one(db, 'SELECT id,"planId","deletedAt" FROM learning_stages WHERE id=$1', [
        data.learningStageId,
      ])
      check(stage && !stage.deletedAt, '关联的学习阶段在回收站或已不存在，请先恢复或解除关联。', 409)
      if (!nextPlanId) data.learningPlanId = stage.planId
      else check(stage.planId === nextPlanId, '所选学习阶段不属于该学习计划。')
    } else if (
      'learningPlanId' in data &&
      data.learningPlanId &&
      nextStageId &&
      !('learningStageId' in data)
    ) {
      const stage = await one(db, 'SELECT "planId" FROM learning_stages WHERE id=$1', [nextStageId])
      if (!stage || stage.planId !== data.learningPlanId) data.learningStageId = null
    }

    const verifyPlanId =
      data.learningPlanId || (op === 'restore' ? before?.learningPlanId : null)
    if (verifyPlanId) {
      const plan = await one(db, 'SELECT id,"deletedAt" FROM learning_plans WHERE id=$1', [verifyPlanId])
      check(plan && !plan.deletedAt, '关联的学习计划在回收站或已不存在，请先恢复计划或解除关联。', 409)
    }
    const verifyStageId =
      data.learningStageId || (op === 'restore' ? before?.learningStageId : null)
    if (verifyStageId) {
      const stage = await one(db, 'SELECT id,"planId","deletedAt" FROM learning_stages WHERE id=$1', [
        verifyStageId,
      ])
      check(stage && !stage.deletedAt, '关联的学习阶段在回收站或已不存在，请先恢复阶段或解除关联。', 409)
    }
  }
}

// Keep the reverse link in sync through editing, soft deletion, restore and undo.
// Re-read instead of guessing, so old installations with multiple entries are safe.
export async function syncBlockerCard(db, before, after) {
  const ids = [...new Set([before?.sourceBlockerId,after?.sourceBlockerId].filter(Boolean))]
  if (!ids.length) return
  await db.query(`WITH chosen AS (
    SELECT b.id, (SELECT c.id FROM learning_cards c WHERE c."sourceBlockerId"=b.id
      AND c."planId"=b."planId" AND c."deletedAt" IS NULL
      ORDER BY (c.id=b."convertedCardId") DESC,c."createdAt",c.id LIMIT 1) AS card
    FROM learning_blockers b WHERE b.id=ANY($1::uuid[]))
    UPDATE learning_blockers b SET "convertedCardId"=s.card,version=version+1,"updatedAt"=now()
    FROM chosen s WHERE b.id=s.id AND b."convertedCardId" IS DISTINCT FROM s.card`,[ids])
}

export async function syncFocusEntry(db, before, after) {
  const ids = [...new Set([before?.focusSessionId, after?.focusSessionId].filter(Boolean))]
  if (!ids.length) return
  await db.query(
    `UPDATE focus_sessions s SET "loggedEntryId"=(
       SELECT e.id FROM learning_entries e WHERE e."focusSessionId"=s.id AND e."deletedAt" IS NULL
       ORDER BY e."createdAt" DESC, e.id LIMIT 1
     ), "updatedAt"=now() WHERE s.id=ANY($1::uuid[])`,
    [ids],
  )
}

export async function purgeLearningRecord(db, kind, id) {
  if (kind === 'learningPlan') {
    check(
      !(await one(db, 'SELECT id FROM learning_stages WHERE "planId"=$1', [id])),
      '请先处理关联的学习阶段，包括回收站中的阶段。',
    )
    check(
      !(await one(db, 'SELECT id FROM learning_entries WHERE "planId"=$1', [id])),
      '请先处理关联的学习记录（进度证据与心得），包括回收站中的记录。',
    )
    check(
      !(await one(db, 'SELECT id FROM learning_cards WHERE "planId"=$1', [id])),
      '请先处理关联的复习卡片，包括回收站中的卡片。',
    )
    check(
      !(await one(db, 'SELECT id FROM learning_resources WHERE "planId"=$1', [id])),
      '请先处理关联的学习资料，包括回收站中的资料。',
    )
    check(
      !(await one(db, 'SELECT id FROM learning_blockers WHERE "planId"=$1', [id])),
      '请先处理关联的疑问卡点，包括回收站中的卡点。',
    )
    await db.query(
      'UPDATE tasks SET "learningPlanId"=NULL,"learningStageId"=NULL,version=version+1,"updatedAt"=now() WHERE "learningPlanId"=$1',
      [id],
    )
    await db.query(
      'UPDATE task_series SET "learningPlanId"=NULL,"learningStageId"=NULL,version=version+1 WHERE "learningPlanId"=$1',
      [id],
    )
  } else if (kind === 'learningStage') {
    await db.query(
      'UPDATE tasks SET "learningStageId"=NULL,version=version+1,"updatedAt"=now() WHERE "learningStageId"=$1',
      [id],
    )
    await db.query(
      'UPDATE task_series SET "learningStageId"=NULL,version=version+1 WHERE "learningStageId"=$1',
      [id],
    )
    await db.query(
      'UPDATE learning_entries SET "stageId"=NULL,version=version+1,"updatedAt"=now() WHERE "stageId"=$1',
      [id],
    )
    await db.query(
      'UPDATE learning_cards SET "stageId"=NULL,version=version+1,"updatedAt"=now() WHERE "stageId"=$1',
      [id],
    )
    await db.query(
      'UPDATE learning_resources SET "stageId"=NULL,version=version+1,"updatedAt"=now() WHERE "stageId"=$1',
      [id],
    )
    await db.query(
      'UPDATE learning_blockers SET "stageId"=NULL,version=version+1,"updatedAt"=now() WHERE "stageId"=$1',
      [id],
    )
  } else if (kind === 'learningCard') {
    await db.query(
      'UPDATE learning_blockers SET "convertedCardId"=NULL,version=version+1,"updatedAt"=now() WHERE "convertedCardId"=$1',
      [id],
    )
  }
}

export async function restoredLearningLinks(db, id) {
  return one(
    db,
    `SELECT
      (SELECT count(*)::int FROM learning_stages WHERE "planId"=$1 AND "deletedAt" IS NULL) AS stages,
      (SELECT count(*)::int FROM tasks WHERE "learningPlanId"=$1 AND "deletedAt" IS NULL) AS tasks,
      (SELECT count(*)::int FROM learning_entries WHERE "planId"=$1 AND "deletedAt" IS NULL) AS entries,
      (SELECT count(*)::int FROM learning_cards WHERE "planId"=$1 AND "deletedAt" IS NULL) AS cards`,
    [id],
  )
}

const reorderSchema = z.strictObject({
  planId: uuid,
  stageIds: z.array(uuid).min(1).max(200),
})

export async function reorderStages(db, body) {
  const parsed = reorderSchema.safeParse(body)
  check(parsed.success, '请提供有效的阶段排序。')
  const { planId, stageIds } = parsed.data
  check(new Set(stageIds).size === stageIds.length, '阶段排序中包含重复项。')
  const plan = await one(db, 'SELECT id,"deletedAt" FROM learning_plans WHERE id=$1', [planId])
  check(plan && !plan.deletedAt, '学习计划不存在或已在回收站。', 404)
  const { rows } = await db.query(
    'SELECT id FROM learning_stages WHERE "planId"=$1 AND "deletedAt" IS NULL ORDER BY ordinal, "createdAt"',
    [planId],
  )
  const liveIds = new Set(rows.map((r) => r.id))
  check(
    stageIds.length === liveIds.size && stageIds.every((id) => liveIds.has(id)),
    '阶段列表已变化，请刷新后重试。',
    409,
  )
  for (const [index, id] of stageIds.entries()) {
    await db.query(
      'UPDATE learning_stages SET ordinal=$2,version=version+1,"updatedAt"=now() WHERE id=$1',
      [id, index],
    )
  }
  return { ok: true, planId, stageIds }
}

const templateCreateSchema = z.strictObject({
  templateId: z.string().min(1),
  changes: learningPlanFields.partial(),
})

export async function createPlanWithTemplate(db, body, mutate) {
  const parsed = templateCreateSchema.safeParse(body)
  check(parsed.success, '请检查学习计划内容与模板选择。')
  const template = learningTemplates.find((t) => t.id === parsed.data.templateId)
  check(template, '未找到所选学习模板。')
  const planResult = await mutate(db, { kind: 'learningPlan', op: 'create', changes: parsed.data.changes })
  const stages = []
  for (const [index, s] of template.stages.entries()) {
    const res = await mutate(db, {
      kind: 'learningStage',
      op: 'create',
      changes: { planId: planResult.record.id, title: s.title, goal: s.goal, ordinal: index },
    })
    stages.push(res.record)
  }
  return { ...planResult, stages }
}
