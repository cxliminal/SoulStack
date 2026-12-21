import { check } from './db.mjs'
import { get } from './store.mjs'

const futureIntent =
  /(?:想|打算|准备|计划|希望|预计|争取|争取在|目标|下周|明天|后天|以后|接下来|下个月).{0,12}(?:学完|完成|做完|搞定|读完|刷完|结课|掌握|打卡|推进)/
const completedFact =
  /(?:学完了|完成了|做完了|搞定了|读完了|刷完了|结课了|通过了|已学完|已完成|已做完|已读完|已掌握|已经学完|已经完成|已经做完|已经读完|已经搞定|打完卡了|打卡完成|考完了|背完了|写完了|看完了|听完了)/

export const LEARNING_PLAN_CHILDREN = [
  'learningStage',
  'task',
  'learningEntry',
  'learningCard',
  'learningResource',
  'learningBlocker',
]
export const LEARNING_STAGE_CHILDREN = [
  'task',
  'learningEntry',
  'learningCard',
  'learningResource',
  'learningBlocker',
]

export function isLearningParent(parent, kind, op) {
  if (!parent || parent.op !== 'create') return false
  if (parent.kind === 'learningPlan')
    return LEARNING_PLAN_CHILDREN.includes(kind) && ['create', 'update'].includes(op)
  if (parent.kind === 'learningStage')
    return LEARNING_STAGE_CHILDREN.includes(kind) && ['create', 'update'].includes(op)
  return false
}

export function guardLearningAction({ kind, op, evidence, text, before, changes, parent, now }) {
  const isLearningTask = kind === 'task' && (before?.learningPlanId || changes.learningPlanId)
  if (
    op === 'complete' &&
    (kind === 'learningPlan' || kind === 'learningStage' || kind === 'learningResource' || isLearningTask)
  ) {
    const sample = evidence + ' ' + text
    if (futureIntent.test(sample) && !completedFact.test(sample)) {
      check(false, '学习进度以实际完成为准，尚未完成的内容不能直接标记为完成。')
    }
  }
  if ((op === 'pause' || op === 'resume') && kind !== 'learningPlan') {
    check(false, '只有学习计划支持暂停或恢复。')
  }
  if (kind === 'learningEntry' && op === 'create' && !changes.studiedOn) {
    changes.studiedOn = now.toISODate()
  }
  if (kind === 'learningEntry' && op === 'create' && !changes.entryType) {
    const hasEv = Boolean(changes.evidenceText?.trim() || changes.evidenceUrl?.trim())
    const hasRef = Boolean(changes.reflection?.trim())
    changes.entryType = hasEv && hasRef ? 'both' : hasEv ? 'evidence' : hasRef ? 'reflection' : 'both'
  }
  if (kind === 'learningCard' && op === 'create') {
    if (!changes.nextReviewDate) changes.nextReviewDate = now.toISODate()
    if (!changes.cardType) changes.cardType = 'concept'
    if (!changes.scheduleMode) changes.scheduleMode = 'sm2'
    if (!changes.title && changes.front) changes.title = changes.front.split('\n')[0].slice(0, 120)
  }
  if (parent?.kind === 'learningPlan') {
    if (['learningStage', 'learningEntry', 'learningCard', 'learningResource', 'learningBlocker'].includes(kind))
      check(!changes.planId, '不能同时关联两个学习计划。')
    if (kind === 'task') check(!changes.learningPlanId, '不能同时关联两个学习计划。')
  }
  if (parent?.kind === 'learningStage') {
    if (['learningEntry', 'learningCard', 'learningResource', 'learningBlocker'].includes(kind))
      check(!changes.stageId, '不能同时关联两个学习阶段。')
    if (kind === 'task') check(!changes.learningStageId, '不能同时关联两个学习阶段。')
  }
}

export function learningGuards(records, changes, compact) {
  const guards = {}
  const planId = changes.planId || changes.learningPlanId
  if (planId) {
    const plan = records.find((r) => r.id === planId && r.kind === 'learningPlan')
    check(plan, '请确认关联的学习计划。')
    guards.learningPlan = compact(plan)
  }
  const stageId = changes.stageId || changes.learningStageId
  if (stageId) {
    const stage = records.find((r) => r.id === stageId && r.kind === 'learningStage')
    check(stage, '请确认关联的学习阶段。')
    guards.learningStage = compact(stage)
  }
  return guards
}

export async function verifyLearningGuards(db, p, parent, changes) {
  if (p.guards.learningPlan) {
    const plan = await get(db, 'learningPlan', p.guards.learningPlan.id)
    check(
      plan && !plan.deletedAt && plan.version === p.guards.learningPlan.version,
      '关联的学习计划已变化，请重新生成提案。',
      409,
    )
  }
  if (p.guards.learningStage) {
    const stage = await get(db, 'learningStage', p.guards.learningStage.id)
    check(
      stage && !stage.deletedAt && stage.version === p.guards.learningStage.version,
      '关联的学习阶段已变化，请重新生成提案。',
      409,
    )
  }
  if (!parent) return false
  if (parent.kind === 'learningPlan') {
    check(parent.status === 'executed', '依赖的学习计划没有创建成功。', 409)
    const linked = await get(db, 'learningPlan', parent.receipt.targetId)
    check(linked && !linked.deletedAt && linked.version === 1, '新学习计划已变化，请重新确认。', 409)
    if (['learningStage', 'learningEntry', 'learningCard', 'learningResource', 'learningBlocker'].includes(p.kind))
      changes.planId = linked.id
    if (p.kind === 'task') changes.learningPlanId = linked.id
    return true
  }
  if (parent.kind === 'learningStage') {
    check(parent.status === 'executed', '依赖的学习阶段没有创建成功。', 409)
    const linked = await get(db, 'learningStage', parent.receipt.targetId)
    check(linked && !linked.deletedAt && linked.version === 1, '新学习阶段已变化，请重新确认。', 409)
    if (['learningEntry', 'learningCard', 'learningResource', 'learningBlocker'].includes(p.kind)) {
      changes.stageId = linked.id
      changes.planId = linked.planId
    }
    if (p.kind === 'task') {
      changes.learningStageId = linked.id
      changes.learningPlanId = linked.planId
    }
    return true
  }
  return false
}
