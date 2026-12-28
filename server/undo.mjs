import { z } from 'zod'
import { check, local, one, zone } from './db.mjs'
import { get, checkMemoryCapacity } from './store.mjs'
import { checkProjectCategory } from './project-categories.mjs'
import { savePersonFields } from './person-fields.mjs'
import { guardBirthdayDelivery, scheduleBirthdays } from './birthdays.mjs'
import { checkRelation } from './people.mjs'
import { checkLearningLinks, syncBlockerCard, syncFocusEntry } from './learning.mjs'
import { validateChannelIds } from './notification-targets.mjs'
import { syncReviewAlert } from './learning-review.mjs'
import { delayDays } from '../shared/task-status.mjs'
import { syncAutoReminders, syncProjectMilestones } from './auto-reminders.mjs'

const uuid = z.uuid()

const TABLES = {
  task: 'tasks',
  project: 'projects',
  milestone: 'milestones',
  learningPlan: 'learning_plans',
  learningStage: 'learning_stages',
  learningEntry: 'learning_entries',
  learningCard: 'learning_cards',
  learningResource: 'learning_resources',
  learningBlocker: 'learning_blockers',
  memory: 'memories',
  person: 'people',
  relation: 'relations',
}

// Restorable scalar/array DB columns per entity kind (excluding id, version, createdAt, updatedAt).
const RESTORE_COLUMNS = {
  task: [
    'title',
    'description',
    'priority',
    'planDate',
    'planTime',
    'dueDate',
    'completedAt',
    'inProgress',
    'delayAtCompletion',
    'projectId',
    'learningPlanId',
    'learningStageId',
    'status',
    'tags',
    'estimateMinutes',
    'notifyChannelIds',
    'autoRemind',
    'cancelledAt',
    'occurrenceDate',
    'occurrenceTime',
    'repeatRule',
    'repeatUntil',
    'deletedAt',
  ],
  project: ['title', 'completedAt', 'goal', 'description', 'categoryId', 'startDate', 'dueDate', 'status', 'deletedAt', 'autoRemind'],
  milestone: ['title', 'completedAt', 'dueDate', 'projectId', 'status', 'deletedAt', 'autoRemind'],
  memory: ['title', 'category', 'pinned', 'scope', 'validFrom', 'validUntil', 'source', 'status', 'confirmedAt', 'deletedAt'],
  person: ['title', 'organization', 'jobTitle', 'phone', 'email', 'handle', 'description', 'deletedAt'],
  relation: ['fromId', 'toId', 'title', 'typeId', 'description', 'deletedAt'],
  learningPlan: [
    'title',
    'goal',
    'description',
    'startDate',
    'targetDate',
    'weeklyGoalMinutes',
    'weeklyGoalDays',
    'completedAt',
    'status',
    'deletedAt',
  ],
  learningStage: ['planId', 'title', 'goal', 'ordinal', 'startDate', 'targetDate', 'completedAt', 'status', 'deletedAt'],
  learningEntry: [
    'planId',
    'stageId',
    'taskId',
    'focusSessionId',
    'title',
    'entryType',
    'studiedOn',
    'durationMinutes',
    'evidenceText',
    'evidenceUrl',
    'reflection',
    'deletedAt',
  ],
  learningCard: [
    'planId',
    'stageId',
    'sourceBlockerId',
    'title',
    'cardType',
    'front',
    'back',
    'scheduleMode',
    'ebbinghausSteps',
    'ebbinghausIndex',
    'easeFactor',
    'intervalDays',
    'repetitions',
    'lapses',
    'nextReviewDate',
    'lastReviewedAt',
    'suspended',
    'deletedAt',
  ],
  learningResource: [
    'planId',
    'stageId',
    'recommenderId',
    'title',
    'resourceType',
    'url',
    'unit',
    'progressCurrent',
    'progressTotal',
    'status',
    'notes',
    'completedAt',
    'deletedAt',
  ],
  learningBlocker: [
    'planId',
    'stageId',
    'mentorId',
    'title',
    'detail',
    'status',
    'resolution',
    'resolvedAt',
    'convertedCardId',
    'deletedAt',
  ],
}

const UNDOABLE_OPS = new Set(['create', 'update', 'complete', 'cancel', 'delete', 'restore'])

function attachmentsChanged(before, after) {
  const bIds = (before?.attachments || []).map((a) => a.id).sort()
  const aIds = (after?.attachments || []).map((a) => a.id).sort()
  if (bIds.length !== aIds.length) return true
  return bIds.some((id, i) => id !== aIds[i])
}

async function syncTags(db, memoryId, tags = []) {
  await db.query('DELETE FROM memory_tags WHERE "memoryId"=$1', [memoryId])
  for (const name of tags) {
    const tag = await one(
      db,
      'INSERT INTO tags(name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name=EXCLUDED.name RETURNING id',
      [name],
    )
    await db.query('INSERT INTO memory_tags("memoryId","tagId") VALUES ($1,$2)', [memoryId, tag.id])
  }
}

async function evaluateUndo(db, receipt) {
  if (!receipt) return { undoable: false, undoReason: '未找到该操作回执。' }
  if (receipt.revertedBy) return { undoable: false, undoReason: '该操作已撤回过。' }
  if (receipt.op === 'undo') return { undoable: false, undoReason: '撤回操作本身不可再次撤回；如需恢复请到回收站或重新编辑。' }
  if (receipt.actor === 'system') return { undoable: false, undoReason: '系统自动生成的重复期次或批量同步记录不支持单条撤回。' }
  if (receipt.kind === 'note') return { undoable: false, undoReason: '请在笔记中查看历史版本或移到回收站。' }
  if (!Object.hasOwn(TABLES, receipt.kind)) return { undoable: false, undoReason: '该类型配置请直接在对应设置面板调整。' }
  if (!UNDOABLE_OPS.has(receipt.op)) {
    return {
      undoable: false,
      undoReason:
        receipt.op === 'purge'
          ? '永久删除不可撤回。'
          : receipt.op === 'attach'
            ? '附件关联请在记录详情中手动移除。'
            : '该操作类型不支持一键撤回。',
    }
  }
  if (attachmentsChanged(receipt.before, receipt.after)) {
    return { undoable: false, undoReason: '本次操作包含附件增删，请在记录详情中手动调整。' }
  }

  const current = await get(db, receipt.kind, receipt.targetId)
  if (!current) return { undoable: false, undoReason: '目标记录已被永久删除。' }
  const afterVer = receipt.after?.version
  if (typeof afterVer !== 'number' || current.version !== afterVer) {
    return { undoable: false, undoReason: '该记录在这之后已有更新修改，请先撤回更新的记录或手动编辑。' }
  }

  // Recurring series guardrails
  if (receipt.kind === 'task' && (receipt.after?.seriesId || receipt.before?.seriesId)) {
    const seriesId = receipt.after?.seriesId || receipt.before?.seriesId
    const series = await one(db, 'SELECT * FROM task_series WHERE id=$1', [seriesId])
    if (series) {
      const idx = receipt.after?.seriesIndex || receipt.before?.seriesIndex || 1
      if (series.headIndex > idx) {
        return { undoable: false, undoReason: '该重复待办已生成后续期次，请在待办详情中调整。' }
      }
      if (receipt.after?.seriesVersion !== series.version) {
        return { undoable: false, undoReason: '重复系列在此之后已变化，请在待办详情中调整。' }
      }
      if (receipt.before?.seriesId && !receipt.seriesBefore &&
          (receipt.before.seriesActive !== receipt.after.seriesActive ||
           receipt.before.repeatRule !== receipt.after.repeatRule ||
           receipt.before.repeatUntil !== receipt.after.repeatUntil ||
           receipt.before.seriesAnchor !== receipt.after.seriesAnchor)) {
        return { undoable: false, undoReason: '旧回执缺少系列设置，无法完整恢复，请在待办详情中调整。' }
      }
    }
  }

  if (current.autoReminders?.some((a) => a.status === 'sending') || (receipt.kind === 'task' && current.reminder?.status === 'sending')) {
    return { undoable: false, undoReason: '该待办的提醒正在投递中，请稍后再试。' }
  }

  // Validate person custom field definitions still exist when reverting person edits
  if (receipt.kind === 'person' && receipt.before?.customFields?.length) {
    const fieldIds = receipt.before.customFields.map((f) => f.fieldId).filter(Boolean)
    if (fieldIds.length) {
      const { rows } = await db.query('SELECT id, type FROM person_fields WHERE id = ANY($1::uuid[])', [fieldIds])
      const liveMap = new Map(rows.map((r) => [r.id, r.type]))
      for (const cf of receipt.before.customFields) {
        if (!liveMap.has(cf.fieldId)) {
          return { undoable: false, undoReason: `自定义字段「${cf.name}」已被删除，无法自动撤回。` }
        }
        if (cf.type && liveMap.get(cf.fieldId) !== cf.type) {
          return { undoable: false, undoReason: `自定义字段「${cf.name}」的类型已被修改，无法自动撤回。` }
        }
      }
    }
  }

  const summary =
    receipt.op === 'create'
      ? `将新创建的「${current.title}」移入回收站`
      : receipt.op === 'delete'
        ? `从回收站恢复「${current.title}」`
        : receipt.op === 'restore'
          ? `将「${current.title}」重新放回回收站`
          : `将「${current.title}」恢复至本次修改前的状态`

  return { undoable: true, undoReason: null, summary, current }
}

export async function inspectReceipt(db, receiptId) {
  check(uuid.safeParse(receiptId).success, '回执编号无效。')
  const receipt = await one(
    db,
    `SELECT id, actor, kind, op, "targetId", title, "proposalId", before, after,
            "revertedBy", "revertedReceiptId", "createdAt", "seriesBefore"
     FROM receipts WHERE id=$1`,
    [receiptId],
  )
  check(receipt, '未找到回执', 404)
  const checkResult = await evaluateUndo(db, receipt)
  return {
    before: receipt.before,
    after: receipt.after,
    revertedBy: receipt.revertedBy,
    revertedReceiptId: receipt.revertedReceiptId,
    undoable: checkResult.undoable,
    undoReason: checkResult.undoReason,
    undoSummary: checkResult.summary || null,
    expectedVersion: checkResult.current?.version ?? null,
  }
}

export async function undoReceipt(db, receiptId, { expectedVersion } = {}, now = local()) {
  check(uuid.safeParse(receiptId).success, '回执编号无效。')
  const receipt = await one(db, 'SELECT * FROM receipts WHERE id=$1 FOR UPDATE', [receiptId])
  check(receipt, '未找到该操作回执。', 404)

  const checkResult = await evaluateUndo(db, receipt)
  check(checkResult.undoable, checkResult.undoReason || '该操作当前不可撤回。', 409)
  const { current } = checkResult
  if (expectedVersion !== undefined) {
    check(current.version === expectedVersion, '记录内容已变化，请刷新后再确认撤回。', 409)
  }

  const tableName = TABLES[receipt.kind]
  // Lock target row inside the same transaction
  await one(db, `SELECT id FROM ${tableName} WHERE id=$1 FOR UPDATE`, [receipt.targetId])

  const warnings = []
  const nowDate = now instanceof Date ? now : now.toJSDate()
  const kind = receipt.kind
  const id = receipt.targetId

  if (kind === 'person') await guardBirthdayDelivery(db, id)

  if (receipt.op === 'create') {
    // Soft-delete created record (never hard delete)
    await db.query(`UPDATE ${tableName} SET "deletedAt"=$2, version=version+1, "updatedAt"=now() WHERE id=$1`, [
      id,
      nowDate,
    ])
    if (kind === 'task') {
      await db.query(`UPDATE reminders SET status='void' WHERE "taskId"=$1 AND status='pending'`, [id])
      if (current.seriesId) {
        await db.query(`UPDATE task_series SET active=false, "nextDate"=NULL, "generateOn"=NULL, "nextTime"=NULL, "generateTime"=NULL, version=version+1 WHERE id=$1`, [
          current.seriesId,
        ])
      }
    }
    if (kind === 'person') {
      await scheduleBirthdays(db, { personId: id })
      await db.query('UPDATE relations SET version=version+1 WHERE "fromId"=$1 OR "toId"=$1', [id])
    }
  } else {
    const targetSnap = receipt.before
    check(targetSnap && typeof targetSnap === 'object', '缺少可恢复的修改前快照。', 409)

    // Pre-flight relational integrity checks before restoring
    if (kind === 'project') await checkProjectCategory(db, current, targetSnap)
    if (kind === 'memory') await checkMemoryCapacity(db, current, targetSnap)
    if (!targetSnap.deletedAt) {
      if (kind === 'relation') await checkRelation(db, current, targetSnap)
      if (targetSnap.projectId && (current.deletedAt || targetSnap.projectId !== current.projectId)) {
        const project = await get(db, 'project', targetSnap.projectId)
        check(project && !project.deletedAt, '关联项目仍在回收站或已删除，请先恢复该项目。', 409)
      }
      if (['learningStage', 'learningEntry', 'learningCard', 'learningResource', 'learningBlocker', 'task'].includes(kind)) {
        const links = ['planId','stageId','taskId','learningPlanId','learningStageId','focusSessionId',
          'sourceBlockerId','recommenderId','mentorId']
        const changed = Object.fromEntries(links.filter((key) => targetSnap[key] !== current[key])
          .map((key) => [key, targetSnap[key]]))
        await checkLearningLinks(db, kind, current.deletedAt ? 'restore' : 'update', current, changed)
      }
    }

    if (kind === 'task') {
      // Old receipts omitted both fields. Preserve migrated progress and the
      // original completion snapshot when undoing an unrelated edit.
      targetSnap.inProgress ??= current.inProgress
      if (targetSnap.status !== 'completed') targetSnap.delayAtCompletion = null
      else if (targetSnap.delayAtCompletion == null) {
        const sameCompletion = current.completedAt && targetSnap.completedAt === current.completedAt
        targetSnap.delayAtCompletion = delayDays(sameCompletion ? current : targetSnap)
      }
      const removed = new Set()
      for (const snapshot of [targetSnap, receipt.seriesBefore?.template]) {
        const ids = snapshot?.notifyChannelIds
        if (!Array.isArray(ids) || !ids.length) continue
        const existing = await validateChannelIds(db, ids, { dropMissing: true })
        for (const id of ids) if (!existing.includes(id)) removed.add(id)
        // Keep [] when every original destination has gone. null would widen the audience.
        snapshot.notifyChannelIds = existing
      }
      if (removed.size) warnings.push(`${removed.size} 个原通知通道已移除，未恢复这些通道，请核对推送设置。`)
    }
    const cols = RESTORE_COLUMNS[kind]
    const sets = []
    const params = []
    for (const col of cols) {
      if (Object.hasOwn(targetSnap, col)) {
        params.push(targetSnap[col])
        sets.push(`"${col}"=$${params.length}`)
      }
    }

    // Restore the exact series schedule, not the previous occurrence's one-off overrides.
    if (kind === 'task' && receipt.seriesBefore) {
      const series = receipt.seriesBefore
      check(series.id === current.seriesId, '该回执与当前重复系列不匹配。', 409)
      if (series.projectId) {
        const project = await get(db, 'project', series.projectId)
        check(project && !project.deletedAt, '原系列关联的项目已删除，请先恢复。', 409)
      }
      await checkLearningLinks(db, kind, 'restore', series, {})
      await db.query(
        `UPDATE task_series SET rule=$2, anchor=$3, template=$4, "projectId"=$5, "learningPlanId"=$6,
            "learningStageId"=$7, active=$8, "nextDate"=$9, "generateOn"=$10,
            "nextTime"=$11, "generateTime"=$12, version=version+1 WHERE id=$1`,
        [series.id, series.rule, series.anchor, series.template, series.projectId, series.learningPlanId,
          series.learningStageId, series.active, series.nextDate, series.generateOn, series.nextTime, series.generateTime],
      )
    } else if (kind === 'task' && targetSnap.seriesId) {
      await db.query('UPDATE task_series SET version=version+1 WHERE id=$1', [targetSnap.seriesId])
    }

    // If an update converted a plain task into a recurring series (headIndex === 1), roll back series link cleanly
    if (kind === 'task' && !targetSnap.seriesId && current.seriesId) {
      await db.query(
        `UPDATE task_series SET active=false, "nextDate"=NULL, "generateOn"=NULL, "nextTime"=NULL, "generateTime"=NULL, version=version+1 WHERE id=$1`,
        [current.seriesId],
      )
      sets.push('"seriesId"=NULL', '"seriesIndex"=NULL', '"occurrenceDate"=NULL', '"occurrenceTime"=NULL', '"repeatRule"=NULL', '"repeatUntil"=NULL')
    }

    params.push(id)
    await db.query(
      `UPDATE ${tableName} SET ${sets.join(',')}, version=version+1, "updatedAt"=now() WHERE id=$${params.length}`,
      params,
    )

    // Sync side tables
    if (kind === 'memory') {
      await syncTags(db, id, Array.isArray(targetSnap.tags) ? targetSnap.tags : [])
    }

    if (kind === 'person') {
      const beforeFields = Array.isArray(targetSnap.customFields) ? targetSnap.customFields : []
      const afterFields = Array.isArray(receipt.after?.customFields) ? receipt.after.customFields : []
      const beforeIds = new Set(beforeFields.map((f) => f.fieldId))
      const patch = []
      for (const f of beforeFields) {
        patch.push({
          fieldId: f.fieldId,
          name: f.name,
          value: f.value,
          alerts: f.useDefault ? null : f.alerts ?? null,
        })
      }
      for (const f of afterFields) {
        if (!beforeIds.has(f.fieldId)) {
          patch.push({ fieldId: f.fieldId, name: f.name, value: null })
        }
      }
      if (patch.length) {
        await savePersonFields(db, id, patch, current.customFields)
      }
      await scheduleBirthdays(db, { personId: id })
      if (targetSnap.title !== current.title || Boolean(targetSnap.deletedAt) !== Boolean(current.deletedAt)) {
        await db.query('UPDATE relations SET version=version+1 WHERE "fromId"=$1 OR "toId"=$1', [id])
      }
    }

    // A delivery can finish without changing the task version. An unrelated undo
    // must neither replace its job id nor requeue a notification already delivered.
    if (kind === 'task' && targetSnap.reminder?.id !== current.reminder?.id) {
      await db.query(`UPDATE reminders SET status='void' WHERE "taskId"=$1 AND status!='void'`, [id])
      const original = targetSnap.reminder
      if (original && original.status !== 'pending' && original.status !== 'sending') {
        await db.query(`UPDATE reminders SET status=$3 WHERE id=$1 AND "taskId"=$2 AND status='void'`,
          [original.id, id, original.status])
      } else if (original?.status === 'pending' && targetSnap.status === 'active' && !targetSnap.deletedAt) {
        const planned = Date.parse(original.scheduledAt)
        if (planned > nowDate.getTime()) {
          await db.query(
            `INSERT INTO reminders ("taskId","scheduledAt",zone,status) VALUES ($1,$2,$3,'pending')`,
            [id, original.scheduledAt, zone],
          )
        } else {
          warnings.push('原提醒时刻已过去，未重新安排过期提醒。')
        }
      }
    }


  }

  await syncAutoReminders(db, kind, id, nowDate)
  if (kind === 'project') await syncProjectMilestones(db, id)
  const after = await get(db, kind, id)
  if (kind === 'learningEntry') await syncFocusEntry(db, current, after)
  if (kind === 'learningCard') await syncBlockerCard(db, current, after)
  if (kind === 'learningCard' || kind === 'learningPlan') await syncReviewAlert(db, nowDate)
  const newReceipt = await one(
    db,
    `INSERT INTO receipts(actor, kind, op, "targetId", title, before, after, "revertedReceiptId")
     VALUES ('manual', $1, 'undo', $2, $3, $4, $5, $6)
     RETURNING id, actor, kind, op, "targetId", title, "proposalId", "revertedReceiptId", "createdAt"`,
    [kind, id, (after || current).title, current, after, receipt.id],
  )
  await db.query('UPDATE receipts SET "revertedBy"=$2 WHERE id=$1', [receipt.id, newReceipt.id])

  return { receipt: newReceipt, record: after, warnings }
}
