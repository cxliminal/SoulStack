import { validateChannelIds } from './notification-targets.mjs'
import { autoProjection, syncAutoReminders, syncProjectMilestones } from './auto-reminders.mjs'
import { z } from 'zod'
import { DateTime } from 'luxon'
import { check, local, one, zone } from './db.mjs'
import { changeRecordFiles, purgeRecordUploads, withRecordAttachments } from './attachments.mjs'
import { validRule } from '../shared/recurrence.mjs'
import { delayDays } from '../shared/task-status.mjs'
import { validateRecurrence, applyRecurrence, generateDue } from './recurrence.mjs'
import { fieldProjection, savePersonFields } from './person-fields.mjs'
import { guardBirthdayDelivery, scheduleBirthdays } from './birthdays.mjs'
import {
  personFields,
  relationFields,
  relationProjection,
  validateEndpoints,
  checkRelation,
  purgePersonRelations,
} from './people.mjs'
import {
  learningPlanFields,
  learningStageFields,
  learningEntryFields,
  learningCardFields,
  learningResourceFields,
  learningBlockerFields,
  validateLearning,
  checkLearningLinks,
  syncFocusEntry,
  syncBlockerCard,
  purgeLearningRecord,
  restoredLearningLinks,
} from './learning.mjs'
import { syncReviewAlert } from './learning-review.mjs'
import { holidayConfig } from './holidays.mjs'
import { checkProjectCategory, categoryPathMap } from './project-categories.mjs'
import { MEMORY_CATEGORY_IDS } from '../shared/memory.mjs'

const title = z.string().trim().min(1).max(500),
  day = z.iso.date().nullable()
const note = z.string().trim().max(4000),
  projectId = z.uuid()
const status = z.enum(['active', 'completed', 'cancelled'])
const attachmentIds = z.array(z.uuid().toLowerCase())
const fields = {
  person: personFields,
  relation: relationFields,
  task: z.strictObject({
    title,
    description: note,
    planDate: day,
    planTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
    dueDate: day,
    projectId: projectId.nullable(),
    learningPlanId: projectId.nullable(),
    learningStageId: projectId.nullable(),
    priority: z.enum(['low', 'medium', 'high']).nullable(),
    status,
    inProgress: z.boolean(),
    remindAt: z.iso.datetime({ local: true, precision: -1 }).nullable(),
    autoRemind: z.boolean(),
    repeatRule: z.string().refine(validRule).nullable(),
    repeatUntil: z.union([
      z.iso.date().transform((value) => value + 'T23:59'),
      z.iso.datetime({ local: true, precision: -1 }).length(16),
    ]).nullable(),
    repeatScope: z.enum(['once', 'series']),
    seriesVersion: z.number().int().positive(),
    tags: z.array(z.string().trim().min(1).max(32)).max(16),
    estimateMinutes: z.number().int().min(1).max(10080).nullable(),
    notifyChannelIds: z.array(z.string().trim().min(1).max(80)).max(24).nullable(),
  }),
  project: z.strictObject({
    autoRemind: z.boolean(),
    title,
    description: note,
    goal: note,
    categoryId: projectId.nullable(),
    startDate: day,
    dueDate: day,
    status,
  }),
  milestone: z.strictObject({ title, projectId, dueDate: day, status: z.enum(['active', 'completed']), autoRemind: z.boolean() }),
  learningPlan: learningPlanFields,
  learningStage: learningStageFields,
  learningEntry: learningEntryFields,
  learningCard: learningCardFields,
  learningResource: learningResourceFields,
  learningBlocker: learningBlockerFields,
  memory: z.strictObject({
    title,
    tags: z.array(z.string().trim().min(1).max(32)).max(16),
    scope: note,
    validFrom: day,
    validUntil: day,
    status: z.enum(['confirmed', 'candidate']),
    pinned: z.boolean(),
    category: z.enum(MEMORY_CATEGORY_IDS),
  }),
}
const tables = {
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
function table(kind) {
  check(Object.hasOwn(tables, kind), '未知记录类型')
  return tables[kind]
}
export function normalizeTags(tags) {
  return [...new Set(tags.map((t) => (['旅行', '出游', '旅游'].includes(t.trim()) ? '旅游' : t.trim())))]
}

export async function list(db, kind, id) {
  const extra =
    kind === 'task'
      ? `, s.version AS "seriesVersion",s.active AS "seriesActive",s.anchor AS "seriesAnchor",
        (SELECT to_jsonb(r) FROM reminders r WHERE r."taskId"=t.id AND r.status!='void') reminder,
        (SELECT count(*)::int FROM task_subtasks st WHERE st."taskId"=t.id) AS "subtaskTotal",
        (SELECT count(*)::int FROM task_subtasks st WHERE st."taskId"=t.id AND st.done) AS "subtaskDone",
        (SELECT count(*)::int FROM task_notes tn WHERE tn."taskId"=t.id) AS "noteCount",
        (SELECT count(*)::int FROM task_note_attachments tna JOIN task_notes tn ON tn.id=tna."noteId" WHERE tn."taskId"=t.id) AS "noteAttachmentCount",
        (SELECT count(*)::int FROM meetings m WHERE m."taskId"=t.id AND m."deletedAt" IS NULL) AS "meetingCount",
        (SELECT count(*)::int FROM task_people tp JOIN people p ON p.id=tp."personId" WHERE tp."taskId"=t.id AND p."deletedAt" IS NULL) AS "personCount",
        (SELECT count(*)::int FROM task_links tl WHERE tl."taskId"=t.id) AS "linkCount"`
      : kind === 'project'
        ? `, pc.name AS "categoryName", pc.color AS "categoryColor", pc.archived AS "categoryArchived"`
      : kind === 'memory'
        ? `, ARRAY(SELECT name FROM tags g JOIN memory_tags m ON m."tagId"=g.id WHERE m."memoryId"=t.id ORDER BY name) AS tags`
        : kind === 'person'
          ? fieldProjection
          : ''
  const projection =
    kind === 'relation'
      ? relationProjection
      : `SELECT t.* ${extra} ${autoProjection(kind)} FROM ${table(kind)} t
    ${kind === 'task' ? 'LEFT JOIN task_series s ON s.id=t."seriesId"' : kind === 'project' ? 'LEFT JOIN project_categories pc ON pc.id=t."categoryId"' : ''}`
  const order =
    kind === 'learningStage'
      ? 'ORDER BY t.ordinal ASC, t."createdAt" ASC, t.id'
      : kind === 'learningEntry'
        ? 'ORDER BY t."studiedOn" DESC, t."createdAt" DESC, t.id'
        : kind === 'learningCard'
          ? 'ORDER BY t."nextReviewDate" ASC, t."createdAt" DESC, t.id'
          : 'ORDER BY t."createdAt" DESC,t.id'
  const { rows } = await db.query(
    `${projection} ${id ? 'WHERE t.id=$1' : ''} ${order}`,
    id ? [id] : [],
  )
  const catPaths = kind === 'project' && rows.some((r) => r.categoryId) ? await categoryPathMap(db) : null
  return rows.map((row) => {
    row.kind = kind
    if (kind === 'project') {
      const catMeta = row.categoryId ? catPaths?.get(row.categoryId) : null
      row.categoryPath = catMeta?.path || row.categoryName || null
      row.categoryParentId = catMeta?.parentId || null
      row.categoryDepth = catMeta?.depth ?? null
    }
    if (kind === 'person' && !row.customFields) delete row.customFields
    if (kind === 'task' && !row.seriesId)
      for (const field of [
        'seriesId',
        'seriesIndex',
        'seriesActive',
        'seriesVersion',
        'seriesAnchor',
        'occurrenceDate',
        'occurrenceTime',
        'repeatRule',
        'repeatUntil',
      ])
        delete row[field]
    if (kind === 'task')
      row.remindAt = row.reminder
        ? DateTime.fromISO(row.reminder.scheduledAt, { zone }).toFormat("yyyy-MM-dd'T'HH:mm")
        : null
    return row
  })
}
export async function get(db, kind, id) {
  check(z.uuid().safeParse(id).success, '记录编号无效')
  return (await list(db, kind, id))[0]
}
export async function records(db, { includeHidden = false } = {}) {
  const result = []
  for (const kind of Object.keys(tables)) result.push(...(await list(db, kind)))
  // A trashed plan hides its live children until restored. Independent tasks
  // keep their own lifecycle, as do individually trashed children.
  const removedPlans = new Set(result.filter((r) => r.kind === 'learningPlan' && r.deletedAt).map((r) => r.id))
  const removedProjects = new Set(result.filter((r) => r.kind === 'project' && r.deletedAt).map((r) => r.id))
  for (const r of result) {
    if (!r.deletedAt && (removedPlans.has(r.planId) || (r.kind === 'milestone' && removedProjects.has(r.projectId))))
      r.hidden = true
  }
  return includeHidden ? result : result.filter((r) => !r.hidden)
}

export function validate(kind, changes, before = null, editingFiles = false, holidayCfg = null) {
  table(kind)
  const result = fields[kind].partial().safeParse(changes)
  if (!result.success) {
    const { code, path, maximum } = result.error.issues[0]
    const label = {
      title: '标题',
      goal: '目标',
      description: '说明',
      planDate: '计划日',
      planTime: '计划时间',
      startDate: '开始日期',
      dueDate: '截止日期',
      remindAt: '提醒时间',
      priority: '优先级',
      repeatRule: '重复规则',
      repeatUntil: '重复结束时间',
      projectId: '关联项目',
      categoryId: '项目分类',
      status: '状态',
      tags: '标签',
    }[path[0]]
    if (code === 'unrecognized_keys') check(false, '该记录类型不支持部分变更字段，请核对操作。')
    if (label && code === 'too_big' && ['title', 'goal', 'description'].includes(path[0]))
      check(false, label + '不能超过 ' + maximum + ' 字。')
    check(false, (label || '记录字段') + '的值或格式无效，请核对。')
  }
  const data = result.data
  check(Object.keys(data).length || editingFiles, '没有可保存的字段')
  if (!before) check(data.title, '请先填写标题或内容')
  if (data.tags) data.tags = normalizeTags(data.tags)
  const after = { ...before, ...data }
  if (kind === 'relation') validateEndpoints(after)
  if (kind === 'task') {
    if (data.planTime) check(after.planDate, '请先选择计划日期。')
    if (data.planDate === null && before?.planTime) data.planTime = null
    validateRecurrence(before, data, holidayCfg)
  }
  if (kind === 'project')
    check(
      !after.startDate || !after.dueDate || after.startDate <= after.dueDate,
      '项目截止日期不能早于开始日期',
    )
  if (kind === 'milestone') check(after.projectId, '里程碑需要关联项目')
  if (
    [
      'learningPlan',
      'learningStage',
      'learningEntry',
      'learningCard',
      'learningResource',
      'learningBlocker',
    ].includes(kind)
  )
    validateLearning(kind, data, before)
  if (kind === 'memory')
    check(
      !after.validFrom || !after.validUntil || after.validFrom <= after.validUntil,
      '适用结束日期不能早于开始日期',
    )
  if (data.remindAt && data.remindAt !== before?.remindAt) {
    const time = DateTime.fromISO(data.remindAt, { zone })
    check(time.isValid && time > local() && data.remindAt.length === 16, '请选一个尚未过去的北京时间')
    check(!after.status || after.status === 'active', '已完成或已取消的待办无法设置提醒')
  }
  return data
}

async function syncReminder(db, after, before, remindAt, effectiveAt = 0) {
  const active = after.status === 'active' && !after.deletedAt
  const at = remindAt && DateTime.fromISO(remindAt, { zone })
  const missed = at && at.toMillis() < effectiveAt
  if (missed && before?.reminder && before.reminder.status !== 'pending') return
  if (before?.reminder && before.reminder.status === 'sending' && (!active || remindAt !== before.remindAt))
    check(false, '该提醒正在投递，请稍后重试', 409)
  if (
    before?.reminder &&
    (remindAt !== before.remindAt || (!active && before.reminder.status === 'pending'))
  ) {
    await db.query(`UPDATE reminders SET status='void' WHERE "taskId"=$1 AND status!='void'`, [after.id])
  }
  if (active && remindAt && remindAt !== before?.remindAt) {
    await db.query(
      `INSERT INTO reminders ("taskId","scheduledAt",zone,status,error) VALUES ($1,$2,$3,$4,$5)`,
      [
        after.id,
        at.toUTC().toISO(),
        zone,
        missed ? 'missed' : 'pending',
        missed ? '重复安排生效时已过提醒时间，不补发。' : null,
      ],
    )
  }
}
async function syncTags(db, id, tags) {
  await db.query('DELETE FROM memory_tags WHERE "memoryId"=$1', [id])
  for (const name of tags) {
    const tag = await one(
      db,
      'INSERT INTO tags(name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name=EXCLUDED.name RETURNING id',
      [name],
    )
    await db.query('INSERT INTO memory_tags("memoryId","tagId") VALUES ($1,$2)', [id, tag.id])
  }
}

// Column names come only from strict per-module schemas and server-owned metadata.
async function persist(db, kind, data, id) {
  const cols = Object.keys(data).map((k) => `"${k}"`)
  const params = cols.map((_, i) => '$' + (i + 1))
  const values = Object.values(data)
  if (!id) return one(db, `INSERT INTO ${table(kind)} (${cols}) VALUES (${params}) RETURNING *`, values)
  const sets = cols.map((key, i) => `${key}=${params[i]}`)
  return one(
    db,
    `UPDATE ${table(kind)} SET ${sets.length ? sets.join(',') + ',' : ''}version=version+1,"updatedAt"=now() WHERE id=$${cols.length + 1} RETURNING *`,
    [...values, id],
  )
}
// Internal series operations use the same task, reminder and audit tables as
// manual edits. The generated patch never contains user-supplied column names.
async function saveOccurrence(db, patch, id, effectiveAt) {
  const before = id ? await get(db, 'task', id) : null
  const { remindAt, ...columns } = patch
  if (patch.status === 'cancelled') columns.cancelledAt = new Date()
  const saved = await persist(db, 'task', columns, id)
  await syncReminder(db, saved, before, remindAt === undefined ? before?.remindAt : remindAt, effectiveAt)
  // A wake-up may generate the current interval a few seconds late. Let the
  // delivery worker apply the same grace period as for a pre-queued alarm.
  await syncAutoReminders(db, 'task', saved.id, !id && patch.occurrenceTime ? effectiveAt : undefined)
  const after = await get(db, 'task', saved.id)
  await db.query(
    `INSERT INTO receipts(actor,kind,op,"targetId",title,before,after)
      VALUES ('system','task',$1,$2,$3,$4,$5)`,
    [
      !id ? 'create' : patch.status === 'cancelled' ? 'cancel' : 'update',
      saved.id,
      saved.title,
      before,
      after,
    ],
  )
}
export const generateRecurringTasks = async (db, now) => generateDue(db, now, saveOccurrence, await holidayConfig(db))

export async function checkMemoryCapacity(db, before, changes) {
  const next = { ...before, ...changes }
  if (!next.pinned || next.deletedAt || (before?.pinned && !before.deletedAt)) return
  const { n } = await one(db, 'SELECT count(*)::int AS n FROM memories WHERE pinned AND "deletedAt" IS NULL')
  check(n < 12, '常驻核心画像记忆最多固定 12 条，请先取消不常用的常驻项。', 409)
}

export async function mutate(
  db,
  { kind, op, id, version, changes = {}, confirm, files = [], removeAttachmentIds = [] },
  proposalId = null,
  source = '手动录入',
) {
  table(kind)
  const removals = attachmentIds.safeParse(removeAttachmentIds)
  check(
    removals.success && new Set(removals.data).size === removals.data.length,
    '请检查需要移除的附件编号。',
  )
  const removed = removals.data
  const editingFiles = files.length > 0 || removed.length > 0
  const manualFiles =
    ['task', 'project', 'learningPlan', 'learningEntry', 'learningCard'].includes(kind) && !proposalId
  if (editingFiles) {
    check(
      manualFiles && ['create', 'update'].includes(op),
      '只能在新建或编辑待办、项目、学习计划、学习记录或复习卡片时修改附件。',
    )
    check(!removed.length || op === 'update', '新建记录时不能移除附件。')
  }
  const before = op === 'create' ? null : await get(db, kind, id)
  if (op !== 'create') {
    check(before, '记录已不存在', 404)
    check(before.version === version, '内容已变化。请重新打开记录，核对后再操作。', 409)
    check(
      Boolean(before.deletedAt) === ['restore', 'purge'].includes(op),
      '记录状态已变化，请刷新后重试',
      409,
    )
    if (manualFiles) {
      await withRecordAttachments(db, [before])
      const current = new Set(before.attachments?.map((file) => file.id))
      check(
        removed.every((fileId) => current.has(fileId)),
        '附件不属于该记录或已移除，请刷新后重试。',
        409,
      )
    }
  }
  check(!proposalId || !['restore', 'purge'].includes(op), '该操作需要手动确认')
  if (
    kind === 'person' &&
    before &&
    (['delete', 'purge'].includes(op) || changes.title || changes.customFields)
  )
    await guardBirthdayDelivery(db, id)
  const holidayCfg = kind === 'task' ? await holidayConfig(db) : null
  let data,
    after = null,
    seriesBefore = null
  switch (op) {
    case 'attach':
      check(
        ['task', 'project', 'learningPlan', 'learningEntry', 'learningCard'].includes(kind) &&
          proposalId &&
          !Object.keys(changes).length,
        '请通过对话提案关联附件。',
      )
      // The approved receipt creates the link. Bump the target version without changing its text.
      data = {}
      break
    case 'create':
    case 'update':
      data = validate(kind, changes, before, editingFiles, holidayCfg)
      if (kind==='task' && data.notifyChannelIds != null)
        data.notifyChannelIds=await validateChannelIds(db,data.notifyChannelIds)
      break
    case 'complete':
    case 'cancel':
      check(
        Object.keys(changes).every(
          (k) => kind === 'task' && op === 'cancel' && ['repeatScope', 'seriesVersion'].includes(k),
        ),
        '操作包含多余字段。',
      )
      data = validate(kind, { ...changes, status: op === 'cancel' ? 'cancelled' : 'completed' }, before, false, holidayCfg)
      break
    case 'delete':
      data = { deletedAt: new Date() }
      break
    case 'restore':
      data = { deletedAt: null }
      break
    case 'purge':
      check(confirm === id, '请单独确认永久删除')
      if (kind === 'person') await purgePersonRelations(db, id)
      if (kind === 'learningPlan' || kind === 'learningStage' || kind === 'learningCard')
        await purgeLearningRecord(db, kind, id)
      if (kind === 'project') {
        check(
          !(await one(db, 'SELECT id FROM milestones WHERE "projectId"=$1', [id])),
          '请先处理关联的里程碑，包括回收站中的里程碑。',
        )
        await db.query(
          'UPDATE tasks SET "projectId"=NULL,version=version+1,"updatedAt"=now() WHERE "projectId"=$1',
          [id],
        )
      }
      if (manualFiles) await purgeRecordUploads(db, kind, id)
      await db.query(`DELETE FROM ${table(kind)} WHERE id=$1`, [id])
      break
    default:
      check(false, '操作不受支持')
  }
  if (data) {
    if (kind === 'project' && op !== 'delete') await checkProjectCategory(db, before, data)
    if (kind === 'relation' && op !== 'delete') await checkRelation(db, before, data)
    if (kind === 'relation' && before?.hidden && op !== 'restore')
      check(false, '这条关系已隐藏，请先恢复关联的联系人。', 409)
    if (data.projectId || (op === 'restore' && before.projectId)) {
      const project = await get(db, 'project', data.projectId || before.projectId)
      check(project && !project.deletedAt, '关联项目在回收站或已不存在，请先恢复项目或解除关联。', 409)
    }
    if (
      ['learningStage', 'learningEntry', 'learningCard', 'learningResource', 'learningBlocker', 'task'].includes(
        kind,
      ) &&
      op !== 'delete'
    ) {
      await checkLearningLinks(db, kind, op, before, data)
    }
    // Rebuild the live association summary rather than replaying child records.
    let links
    if (kind === 'project' && op === 'restore') {
      links = await one(
        db,
        `SELECT
        (SELECT count(*)::int FROM tasks WHERE "projectId"=$1 AND "deletedAt" IS NULL) AS tasks,
        (SELECT count(*)::int FROM milestones WHERE "projectId"=$1 AND "deletedAt" IS NULL) AS milestones`,
        [id],
      )
    }
    if (kind === 'learningPlan' && op === 'restore') {
      links = await restoredLearningLinks(db, id)
    }
    if (kind === 'task' && op === 'restore' && before.status === 'active' && !before.reminder) {
      const removed = await one(
        db,
        `SELECT before FROM receipts WHERE "targetId"=$1 AND kind='task' AND op IN ('delete','undo')
        AND after->>'deletedAt' IS NOT NULL AND (after->>'version')::integer=$2`,
        [id, before.version],
      )
      const savedPlan = removed?.before?.reminder
      if (savedPlan?.status === 'pending' && Date.parse(savedPlan.scheduledAt) > Date.now()) {
        data.remindAt = removed.before.remindAt
      }
    }
    if (kind === 'memory' && op === 'create') data.source = source
    if (kind === 'memory') await checkMemoryCapacity(db, before, data)
    if (kind === 'memory' && ['create', 'update'].includes(op)) {
      data.confirmedAt = (data.status || before?.status || 'confirmed') === 'confirmed' ? new Date() : null
    }
    if (
      ['task', 'project', 'milestone', 'learningPlan', 'learningStage', 'learningResource'].includes(kind) &&
      data.status &&
      data.status !== before?.status
    )
      data.completedAt = data.status === 'completed' ? new Date() : null
    if (kind === 'task' && data.status && data.status !== before?.status) {
      data.cancelledAt = data.status === 'cancelled' ? new Date() : null
      data.delayAtCompletion = data.completedAt
        ? delayDays({ planDate: before?.planDate, dueDate: before?.dueDate, ...data })
        : null
    }
    if (kind === 'learningBlocker' && data.status && data.status !== before?.status)
      data.resolvedAt = data.status === 'resolved' ? new Date() : null
    if (kind === 'task') {
      if (before?.seriesActive && data.repeatScope === 'series') {
        seriesBefore = await one(db, 'SELECT * FROM task_series WHERE id=$1', [before.seriesId])
      }
      await applyRecurrence(db, before, data, saveOccurrence, holidayCfg)
    }
    const { tags, remindAt, customFields, ...columns } = data
    if (kind === 'task' && tags !== undefined) columns.tags = tags
    const saved = await persist(db, kind, columns, before?.id)
    id = saved.id
    if (kind === 'person' && customFields) await savePersonFields(db, id, customFields, before?.customFields)
    if (kind === 'person' && (op === 'delete' || op === 'restore'))
      await scheduleBirthdays(db, { personId: id })
    if (kind === 'person' && before && (saved.title !== before.title || 'deletedAt' in data)) {
      // Invalidate open relation editors if an endpoint was renamed or removed.
      await db.query('UPDATE relations SET version=version+1 WHERE "fromId"=$1 OR "toId"=$1', [id])
    }
    if (kind === 'task')
      await syncReminder(db, saved, before, remindAt === undefined ? before?.remindAt : remindAt)
    await syncAutoReminders(db, kind, id)
    if (kind === 'project' && before && (before.status !== saved.status || before.deletedAt !== saved.deletedAt))
      await syncProjectMilestones(db, id)
    if (kind === 'memory' && tags) await syncTags(db, id, tags)
    if (kind === 'learningEntry') await syncFocusEntry(db, before, saved)
    if (kind === 'learningCard') await syncBlockerCard(db, before, saved)
    if (kind === 'learningCard' || kind === 'learningPlan') await syncReviewAlert(db)
    if (editingFiles) await changeRecordFiles(db, kind, saved, files, removed)
    after = await get(db, kind, id)
    if (manualFiles) await withRecordAttachments(db, [after])
    if (links) after.restoredLinks = links
  }
  const receipt = await one(
    db,
    `INSERT INTO receipts(actor,kind,op,"targetId",title,"proposalId",before,after,"seriesBefore")
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,actor,kind,op,"targetId",title,"proposalId","createdAt"`,
    [proposalId ? 'ai' : 'manual', kind, op, id, (after || before).title, proposalId, before, after, seriesBefore],
  )
  return { receipt, record: after }
}
