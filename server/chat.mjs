import { dayAdvice } from './day-advice.mjs'
import { localDayOffset } from '../shared/day-agenda.mjs'
import { guardExtensionRemoval, guardTaskDecision, readOnlyQuestion } from './chat-intent.mjs'
import { duplicates, sameTask } from './task-duplicates.mjs'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { check, one, tx, local, zone } from './db.mjs'
import {
  noteWriteIntent,
  localNoteCopy,
  attachmentNoteCopy,
  prepareNoteProposal,
  stageDirectoryProposals,
  publishDirectoryProposals,
  editNoteProposal,
  runNoteProposal,
} from './chat-notes.mjs'
import { directorySummary, readNoteDirectory } from './note-directory.mjs'
import { noteIntent, prepareNoteAnswer, verifyNoteSources } from './note-agent.mjs'
import { localLookup, answerLocalLookup, workspaceInquiry } from './workspace-search.mjs'
import { records, list, get, validate, mutate } from './store.mjs'
import { approvalSettings, permitsProposal } from './approval-settings.mjs'
import { applyDecisionGroups, batchDecisions } from './batch-decisions.mjs'
import { generate, CodexError } from './codex.mjs'
import { generateTurnProposals } from './proposal-generation.mjs'
import { projectCategoryContext, resolveProjectCategory } from './chat-project-categories.mjs'
import { contextFor, resolveTime } from './context.mjs'
import { applyScheduleIntent, checkReminderIntent } from './reminder-time.mjs'
import { recurrenceChanges, selectOccurrence } from './chat-recurrence.mjs'
import { holidayConfig } from './holidays.mjs'
import { preparePeople, relationReady, resolvePeople, checkPersonCreate } from './chat-people.mjs'
import {
  guardLearningAction,
  isLearningParent,
  learningGuards,
  verifyLearningGuards,
} from './chat-learning.mjs'
import { guardFieldPatch } from './person-fields.mjs'
import { guardRelationType } from './relation-types.mjs'
import { createTurn, attachmentContext } from './attachments.mjs'
import { checkMeetingEvidence } from './meeting-summary.mjs'
import { meetingDetail } from './meetings.mjs'
import { approveMeetingProposal } from './meeting-proposals.mjs'
import { ensureThreadForTurn, recordThreadTurn } from './threads.mjs'
import { ensureDefaultWorkspaceDirs, resolveThreadWorkspaceDirs } from './workspaces.mjs'
import { canVoiceConfirmProposals } from '../shared/voice.mjs'
import { canLinkAttachments } from '../shared/attachments.mjs'
import { DEFAULT_PROVIDER } from '../shared/providers.mjs'
import { removesExtensionData } from '../shared/approval-policy.mjs'
import {
  EXTENSION_ICON_NAMES,
  INDUSTRY_MAP,
  MODULE_MAP,
  isValidCustomSlug,
  normalizeExtensionSchema,
} from '../shared/modules.mjs'
import {
  extensionContextForChat,
  createCustomExtension,
  updateCustomExtension,
  deleteCustomExtension,
  manageModule,
} from './modules.mjs'
import { detectConflictsForCandidate } from './memory-conflicts.mjs'

const fields = { cancel: 'cancelled', complete: 'completed', pause: 'paused', resume: 'active' }
function compact(r) {
  return { id: r.id, title: r.title, version: r.version, kind: r.kind }
}
async function prepare(db, input, rows, result, now, files, holidayCfg, issues) {
  const { actions } = result
  const projectCount =
    result.projectCount ??
    actions.filter((a) => a.kind === 'project' && ['create', 'update'].includes(a.op)).length
  const categories = projectCount ? await projectCategoryContext(db) : []
  const { records, memories, coreMemories = [], text, workspace } = input
  const available = new Map(files.map((file) => [file.path, file.id]))
  const fileIds = (input.attachments || []).map((file) => available.get(file.path))
  const singleTarget = !issues.length && actions.filter(canLinkAttachments).length === 1
  // File indexes form one allocation across all targets. An out-of-range
  // assignment makes it unsafe to guess which target should receive a file.
  const allocationInvalid = actions.some((a) => {
    const indexes = a.attachmentIndexes
    return (
      indexes !== undefined &&
      (!Array.isArray(indexes) ||
        indexes.length > fileIds.length ||
        !indexes.every((n) => Number.isInteger(n) && fileIds[n]) ||
        (indexes.length && !canLinkAttachments(a)))
    )
  })
  const ids = actions.map(() => randomUUID())
  const newProjects = actions.filter((a) => a.kind === 'project' && a.op === 'create')
  const workspaceRecords = workspace
    ? [
        ...(workspace.activeTasks || []),
        ...(workspace.activeProjects || []),
        ...(workspace.activeLearningPlans || []),
      ]
    : []
  const knownRecords = [...records, ...workspaceRecords.filter((w) => !records.some((r) => r.id === w.id))]
  const allowed = [...knownRecords, ...memories, ...coreMemories]
  const build = (a, i) => {
    const { kind, op, evidence, targetId } = a
    check(kind !== 'note', '请明确说明要新建或追加笔记。')
    check(evidence && text.includes(evidence), '无法核对操作依据，请重新描述。')
    if (kind === 'extension') {
      check(['create', 'update', 'install', 'uninstall', 'delete'].includes(op), '不支持的扩展操作。')
      check(a.dependsOn == null, '扩展提案不支持依赖前置记录。')
      const extensions = input.extensions || []
      const raw = a.changes || {}
      if (op === 'create') {
        check(!targetId, '新建扩展不应指定已有编号。')
        const title = String(raw.title || raw.name || '').trim()
        check(title.length >= 1 && title.length <= 60, '请提供 1 至 60 字的扩展名称。')
        const industry = INDUSTRY_MAP.has(raw.industry) ? raw.industry : 'engineering'
        const rawSlug = typeof raw.moduleId === 'string' ? raw.moduleId.trim().toLowerCase() : ''
        const safeSlug =
          rawSlug && isValidCustomSlug(rawSlug) && !extensions.some((e) => e.id === rawSlug)
            ? rawSlug
            : undefined
        const schema = normalizeExtensionSchema({
          fields: raw.extensionFields ?? raw.fields ?? [],
          defaultView: raw.defaultView,
          groupByField: raw.groupByField,
        })
        const changes = {
          ...(safeSlug ? { moduleId: safeSlug } : {}),
          title,
          shortName: String(raw.shortName || title)
            .trim()
            .slice(0, 20),
          industry,
          icon: EXTENSION_ICON_NAMES.includes(raw.icon) ? raw.icon : 'Blocks',
          summary: String(raw.summary || '')
            .trim()
            .slice(0, 300),
          highlights: Array.isArray(raw.highlights)
            ? raw.highlights
                .map((s) =>
                  String(s || '')
                    .trim()
                    .slice(0, 120),
                )
                .filter(Boolean)
                .slice(0, 6)
            : [],
          tags: Array.isArray(raw.tags)
            ? raw.tags
                .map((s) =>
                  String(s || '')
                    .trim()
                    .slice(0, 30),
                )
                .filter(Boolean)
                .slice(0, 8)
            : [],
          extensionFields: schema.fields,
          defaultView: schema.defaultView,
          groupByField: schema.groupByField,
          autoInstall: raw.autoInstall !== false,
          pinned: raw.pinned !== false,
        }
        return {
          id: ids[i],
          kind: 'extension',
          op: 'create',
          targetId: null,
          evidence,
          changes,
          guards: {
            duplicates: [],
            project: null,
            extension: {
              industry,
              industryLabel: INDUSTRY_MAP.get(industry)?.label || '',
              builtin: false,
              autoInstall: changes.autoInstall,
            },
          },
          before: null,
          dependsOn: null,
        }
      }
      const modId = targetId || raw.moduleId
      const ext = extensions.find((e) => e.id === modId)
      check(ext, '未找到对应的扩展模块，请先确认扩展名称。')
      if (op === 'update' || op === 'delete') {
        check(!ext.builtin, '内置扩展不支持修改结构或删除。')
      }
      guardExtensionRemoval(text, a, ext)
      const changes = { moduleId: ext.id, title: ext.name }
      if (op === 'install') {
        changes.pinned = raw.pinned !== false
      } else if (op === 'uninstall') {
        check(ext.installed, '该扩展已经卸载。')
        check(raw.purgeData == null || typeof raw.purgeData === 'boolean', '请明确是否清除扩展数据。')
        changes.purgeData = raw.purgeData === true
      } else if (op === 'update') {
        if (raw.title !== undefined) changes.title = String(raw.title).trim().slice(0, 60) || ext.name
        if (raw.shortName !== undefined) changes.shortName = String(raw.shortName).trim().slice(0, 20)
        if (raw.industry !== undefined && INDUSTRY_MAP.has(raw.industry)) changes.industry = raw.industry
        if (raw.icon !== undefined && EXTENSION_ICON_NAMES.includes(raw.icon)) changes.icon = raw.icon
        if (raw.summary !== undefined)
          changes.summary = String(raw.summary || '')
            .trim()
            .slice(0, 300)
        if (raw.highlights !== undefined && Array.isArray(raw.highlights)) {
          changes.highlights = raw.highlights
            .map((s) =>
              String(s || '')
                .trim()
                .slice(0, 120),
            )
            .filter(Boolean)
            .slice(0, 6)
        }
        if (raw.tags !== undefined && Array.isArray(raw.tags)) {
          changes.tags = raw.tags
            .map((s) =>
              String(s || '')
                .trim()
                .slice(0, 30),
            )
            .filter(Boolean)
            .slice(0, 8)
        }
        if (
          raw.extensionFields !== undefined ||
          raw.fields !== undefined ||
          raw.defaultView !== undefined ||
          raw.groupByField !== undefined
        ) {
          const schema = normalizeExtensionSchema({
            fields: raw.extensionFields ?? raw.fields ?? ext.fields ?? [],
            defaultView: raw.defaultView ?? ext.defaultView,
            groupByField: raw.groupByField !== undefined ? raw.groupByField : ext.groupByField,
          })
          changes.extensionFields = schema.fields
          changes.defaultView = schema.defaultView
          changes.groupByField = schema.groupByField
        }
      }
      const before = {
        id: ext.id,
        version: ext.version,
        uid: ext.uid,
        revision: ext.revision,
        name: ext.name,
        title: ext.name,
        shortName: ext.shortName,
        summary: ext.summary,
        defaultView: ext.defaultView,
        groupByField: ext.groupByField,
        pinned: !!ext.pinned,
        industry: ext.industry,
        builtin: ext.builtin,
        installed: ext.installed,
        fields: ext.fields || [],
      }
      const route = ext.builtin ? MODULE_MAP.get(ext.id)?.route || null : 'ext/' + ext.id
      return {
        id: ids[i],
        kind: 'extension',
        op,
        targetId: null,
        evidence,
        changes,
        guards: {
          duplicates: [],
          project: null,
          extension: {
            moduleId: ext.id,
            industry: changes.industry || ext.industry,
            industryLabel: INDUSTRY_MAP.get(changes.industry || ext.industry)?.label || '',
            route,
            builtin: ext.builtin,
          },
        },
        before,
        dependsOn: null,
      }
    }
    check(kind !== 'personField', '全局字段变更请在字段管理中手动操作。')
    check(
      ['create', 'update', 'delete', 'cancel', 'complete', 'attach', 'pause', 'resume'].includes(op),
      '不支持的提案操作',
    )
    const canAttach = canLinkAttachments(a)
    const indexes = a.attachmentIndexes
    check(
      !allocationInvalid || (!canAttach && !indexes?.length),
      '附件序号越界或与目标记录不匹配，无法安全分配本轮附件。',
    )
    const attachmentIds = !canAttach
      ? []
      : indexes === undefined || (singleTarget && !indexes.length)
        ? fileIds
        : fileIds.filter((_, i) => indexes.includes(i))
    if (op === 'attach')
      check(attachmentIds.length && a.dependsOn == null, '请指定需要关联的项目或待办及附件。')
    const before = allowed.some((r) => r.id === targetId && r.kind === kind)
      ? rows.find((r) => r.id === targetId)
      : null
    check(op === 'create' ? !targetId : before, '目标不明确，请提供更具体的名称。')
    if (before) guardTaskDecision(input, before, a)
    if (before && kind !== 'memory' && kind !== 'relation')
      check(
        !allowed.some((r) => r.kind === kind && r.title === before.title && r.id !== targetId),
        '有多条同名记录，请先选定要操作的对象。',
      )
    let dep = a.dependsOn
    if (kind === 'project' && op === 'cancel' && newProjects.length && dep == null) {
      check(newProjects.length === 1, '请确认新旧项目的对应关系。')
      dep = actions.indexOf(newProjects[0])
    }
    const parent = dep == null ? null : actions[dep]
    if (dep != null)
      check(
        parent &&
          ((newProjects.includes(parent) &&
            ((kind === 'project' && op === 'cancel') ||
              (['task', 'milestone'].includes(kind) && ['create', 'update'].includes(op)))) ||
            isLearningParent(parent, kind, op)),
        '无法核对操作依赖。',
      )
    const changes = { ...a.changes }
    check(
      !('customFields' in changes) || (kind === 'person' && ['create', 'update'].includes(op)),
      '只有新建或修改指定联系人时可以更新其字段。',
    )
    check(!('status' in changes), '状态只能通过明确的操作修改。')
    if ('inProgress' in changes)
      check(
        kind === 'task' && op === 'update' && before?.status === 'active',
        '只能修改未完成且未取消的待办进度。',
      )
    const people =
      ['person', 'relation'].includes(kind) &&
      preparePeople({ input, rows, action: a, actions, index: i, ids, changes, before })
    guardLearningAction({ kind, op, evidence, text, before, changes, parent, now })
    const clockResolved = kind === 'task' && recurrenceChanges(a, changes, before, now, text, holidayCfg)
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
      if (['task', 'project', 'milestone'].includes(kind))
        applyScheduleIntent(
          text,
          evidence,
          before,
          changes,
          kind,
          clockResolved && changes.repeatRule?.startsWith('hourly:'),
        )
      if (Object.hasOwn(changes, 'remindAt')) {
        checkReminderIntent(text, evidence, before, changes.remindAt)
        if (changes.remindAt && !clockResolved) changes.remindAt = resolveTime(evidence, now, holidayCfg)
      }
      if (kind === 'memory' && 'memoryCategory' in changes) {
        changes.category = changes.memoryCategory
        delete changes.memoryCategory
      }
      if (kind === 'memory' && /这周|本周|这星期/.test(evidence)) {
        check(op === 'create' || before?.validUntil, '本周的临时安排需要另存，长期偏好保持不变。')
        changes.validFrom = now.toISODate()
        changes.validUntil = now.endOf('week').toISODate()
        if (!changes.category) changes.category = 'context'
      }
      if (parent?.kind === 'project') check(!changes.projectId, '不能同时关联两个项目。')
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
      const pending = people ? people.filter((p) => p.proposalId) : []
      const proposed = {
        ...changes,
        ...(needsProject ? { projectId: ids[dep] } : {}),
        ...(needsPlan ? { planId: ids[dep] } : {}),
        ...(needsTaskPlan ? { learningPlanId: ids[dep] } : {}),
        ...(needsStage ? { planId: ids[dep], stageId: ids[dep] } : {}),
        ...(needsTaskStage ? { learningPlanId: ids[dep], learningStageId: ids[dep] } : {}),
      }
      for (const endpoint of pending) proposed[endpoint.key] = endpoint.proposalId
      const valid = validate(kind, proposed, before, false, holidayCfg)
      for (const endpoint of pending) delete valid[endpoint.key]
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
      check(
        Object.keys(changes).every(
          (key) => kind === 'task' && op === 'cancel' && ['repeatScope', 'seriesVersion'].includes(key),
        ),
        '操作包含多余字段。',
      )
      if (fields[op]) {
        const nextStatus = kind === 'learningBlocker' && op === 'complete' ? 'resolved' : fields[op]
        validate(kind, { ...changes, status: nextStatus }, before, false, holidayCfg)
      }
    }
    const project =
      changes.projectId && knownRecords.find((r) => r.id === changes.projectId && r.kind === 'project')
    check(!changes.projectId || project, '请确认关联的项目。')
    const guards = {
      duplicates: duplicates(rows, { ...a, changes }),
      project: project ? compact(project) : null,
      ...learningGuards(knownRecords, changes, compact),
    }
    if (kind === 'project' && changes.categoryId) {
      const category = categories.find((c) => c.id === changes.categoryId)
      const original = input.projectCategories?.find((c) => c.id === changes.categoryId)
      check(
        category && (!input.projectCategories || original?.path === category.path),
        '项目分类已变化，请核对最新分类路径。',
      )
      guards.categoryPath = category.path
    }
    if (files.length && canAttach) guards.attachmentIds = attachmentIds
    if (people) guards.people = people
    if (kind === 'memory') {
      guards.related = memories.filter((m) => m.id !== targetId).map(compact)
      if (['create', 'update'].includes(op)) {
        const candidate = {
          id: targetId,
          title: changes.title ?? before?.title ?? '',
          scope: changes.scope ?? before?.scope ?? '',
          tags: changes.tags ?? before?.tags ?? [],
          validFrom: changes.validFrom !== undefined ? changes.validFrom : before?.validFrom,
          validUntil: changes.validUntil !== undefined ? changes.validUntil : before?.validUntil,
        }
        const conflicts = detectConflictsForCandidate(candidate, rows, now.toISODate())
        if (conflicts.length) guards.conflicts = conflicts
      }
    }
    return {
      id: ids[i],
      kind,
      op,
      targetId,
      evidence,
      changes,
      guards,
      before,
      dependsOn: parent ? ids[dep] : null,
    }
  }
  const accepted = []
  const acceptedIds = new Set()
  const failedPeople = new Set()
  const origin = (i) => result.origins?.[i] || { index: result.actionNumbers?.[i] ?? i + 1 }
  for (const [i, action] of actions.entries()) {
    try {
      const p = build(resolveProjectCategory(action, text, categories, projectCount), i)
      check(
        (!p.dependsOn || acceptedIds.has(p.dependsOn)) &&
          !p.guards.people?.some((person) => person.proposalId && !acceptedIds.has(person.proposalId)),
        '所依赖的前置提案未通过校验，已跳过关联操作。',
      )
      await guardRelationType(db, p)
      if (p.changes.customFields) await guardFieldPatch(db, p)
      if (p.kind === 'task' && p.op === 'create' && p.changes.repeatRule)
        check(
          !accepted.some(
            (q) =>
              q.kind === 'task' &&
              q.op === 'create' &&
              q.changes.repeatRule === p.changes.repeatRule &&
              q.changes.projectId === p.changes.projectId &&
              q.dependsOn === p.dependsOn &&
              q.evidence === p.evidence &&
              sameTask(q.changes, p.changes),
          ),
          '同一条重复待办已生成提案，无需按次数分别创建。',
        )
      accepted.push(p)
      acceptedIds.add(p.id)
    } catch (error) {
      if (!(error.status >= 400 && error.status < 500)) throw error
      if (['person', 'relation'].includes(action.kind)) failedPeople.add(action.evidence)
      issues.push({ ...origin(i), reason: error.message })
    }
  }
  // Do not split a single claim about people into a partial identity or relation.
  if (!failedPeople.size) return accepted
  const skippedIds = new Set(
    accepted.filter((p) => p.kind === 'person' && failedPeople.has(p.evidence)).map((p) => p.id),
  )
  return accepted.filter((p) => {
    if (!['person', 'relation'].includes(p.kind)) return true
    if (!failedPeople.has(p.evidence) && !p.guards.people?.some((x) => skippedIds.has(x.proposalId)))
      return true
    issues.push({ ...origin(ids.indexOf(p.id)), reason: '相关的联系人或关系无法核对，已一起跳过。' })
    return false
  })
}

function proposalSummary(proposals, issues, result) {
  if (!proposals.length && issues.length) return ''
  if (!result.proposalBatchCount && !issues.length) return result.summary
  if (!result.proposalBatchCount) return '已保留 ' + proposals.length + ' 项有效提案，请核对未通过的内容。'
  const counts = [
    ['project', '个项目'],
    ['task', '条待办'],
    ['milestone', '个里程碑'],
  ]
    .map(([kind, label]) => [proposals.filter((p) => p.kind === kind).length, label])
    .filter(([count]) => count)
    .map(([count, label]) => count + ' ' + label)
  return '已整理 ' + counts.join('、') + '。' + (issues.length ? '请核对未通过的内容。' : '')
}

export async function chat(
  pool,
  {
    text,
    focusId = null,
    selection,
    files = [],
    reuseFrom,
    threadId = null,
    channel = 'text',
    agentMode = 'readonly',
    agentEpoch,
    approvalRevision,
    noteBatchFrom,
    noteId,
    noteVersion,
    noteRange,
  },
  model = generate,
  now = local(),
  workAgent,
) {
  check(
    typeof text === 'string' && (text.trim() || files.length || reuseFrom) && text.length <= 8000,
    '请输入文字或添加附件，文字最多 8000 字。',
  )
  text = text.trim()
  check(!focusId || z.uuid().safeParse(focusId).success, '所选对象无效。')
  check(!threadId || z.uuid().safeParse(threadId).success, '对话分组编号无效。')
  const noteWrite =
    channel === 'text' && !focusId && !noteId && noteWriteIntent(text, !!(files.length || reuseFrom))
  check(
    !noteBatchFrom || (threadId && z.uuid().safeParse(noteBatchFrom).success && noteWrite?.directory),
    '请在原对话中继续同一个目录的导入。',
  )
  const provider = selection?.provider || DEFAULT_PROVIDER
  const dayOffset = localDayOffset({ text, channel, agentMode, noteId, focusId, attachments: files, reuseFrom })
  if (dayOffset === null) await ensureDefaultWorkspaceDirs(pool)
  const { thread, turn, approvalPolicy } = await tx(pool, async (db) => {
    const thread = await ensureThreadForTurn(db, {
      threadId,
      reuseFrom,
      text,
      hasFiles: files.length > 0,
      provider,
    })
    if (agentMode === 'work') {
      check(
        workAgent && thread.agentMode === 'work' && thread.agentEpoch === agentEpoch && channel === 'text',
        '对话的工作权限或资料目录已变化，请刷新后核对。',
        409,
      )
    }
    const turn = await createTurn(db, { text, focusId, files, reuseFrom, threadId: thread.id, channel })
    const policy = channel === 'text' && !noteId ? await approvalSettings(db) : null
    // Stale windows and retries can narrow, never expand, server-side grants.
    const approvalPolicy =
      approvalRevision === undefined || approvalRevision === policy?.revision ? policy : null
    return { thread, turn, approvalPolicy }
  })
  const existingSessionId =
    thread.cliSessions?.[provider] || (thread.provider === provider ? thread.cliSessionId : null)
  try {
    const lookup = !files.length && !focusId && channel === 'text' && !noteId && localLookup(text)
    const finishAnswer = (summary, sources = [], dayPlan = null) =>
      tx(pool, async (db) => {
        await verifyNoteSources(db, sources)
        const saved = await one(
          db,
          `UPDATE conversations SET summary=$2,status='ready',"noteSources"=$3,"dayPlan"=$4
          WHERE id=$1 AND status='generating' RETURNING *`,
          [turn.id, summary, JSON.stringify(sources), dayPlan],
        )
        if (saved)
          await recordThreadTurn(db, thread.id, {
            text,
            provider: saved.selection?.provider,
            hasFiles: !!files.length,
          })
        return saved
      })
    if (dayOffset !== null) {
      const { summary, dayPlan } = await tx(pool, (db) => dayAdvice(db, now, dayOffset), false)
      return await finishAnswer(summary, [], dayPlan)
    }
    if (lookup)
      return await finishAnswer(
        await answerLocalLookup(await resolveThreadWorkspaceDirs(pool, thread), lookup),
      )
    // A notebook question is an isolated, read-only turn in either assistant mode.
    // It never inherits a CLI session, file access, tools, or the workspace snapshot.
    const noteRequest =
      !noteWrite && !files.length && !focusId && !reuseFrom && noteIntent(text, noteId, agentMode)
    if (noteRequest) {
      const { summary, sources, notes } = await tx(
        pool,
        (db) => prepareNoteAnswer(db, { ...noteRequest, original: text }, noteVersion, noteRange, now),
        false,
      )
      if (summary) return await finishAnswer(summary, sources)
      await pool.query('UPDATE conversations SET selection=$2 WHERE id=$1', [turn.id, selection])
      if (sources?.length) await tx(pool, (db) => verifyNoteSources(db, sources), false)
      let result
      try {
        result = await model({ text, channel, readOnly: true, notes }, selection, {})
      } catch {
        // Upstream errors may echo the request, including private excerpts.
        check(false, '笔记模型未能完成请求，请检查引擎与登录状态后重试。', 502)
      }
      check(typeof result?.summary === 'string' && result.summary.trim(), '未收到笔记回答，请重试。')
      return await finishAnswer(result.summary, sources)
    }
    let attached
    const inquiry =
      workAgent &&
      channel === 'text' &&
      !focusId &&
      workspaceInquiry(text, { explicitOnly: agentMode === 'work' || !!files.length })
    if (!noteWrite && (agentMode === 'work' || inquiry)) {
      const dirs = await resolveThreadWorkspaceDirs(pool, thread)
      if (inquiry && !dirs.length && !files.length) return await finishAnswer('请先挂载本地资料目录。')
      attached = files.length ? await attachmentContext(pool, turn.id, files) : []
      if (files.length && !attached.length)
        return await finishAnswer('这些附件可能含有敏感信息，已保存在本机，没有发给模型。')
      await pool.query(`UPDATE conversations SET selection=$2,"agentMode"=$3,"agentEpoch"=$4 WHERE id=$1`, [
        turn.id,
        selection,
        inquiry ? 'readonly' : 'work',
        thread.agentEpoch,
      ])
      const answer = await workAgent.run({
        approvalPolicy,
        thread,
        turn,
        text,
        selection,
        dirs,
        attachments: attached,
        readOnly: inquiry,
      })
      if (!answer.records) return await finishAnswer(answer.summary)
      // Re-evaluate only the original user message through the normal business pipeline.
      await pool.query(`UPDATE conversations SET "agentMode"='readonly',"agentEpoch"=NULL WHERE id=$1`, [
        turn.id,
      ])
    }
    const { rows, holidays, extensions } = noteWrite
      ? { rows: [], extensions: [] }
      : await tx(
          pool,
          async (db) => ({
            rows: await records(db),
            holidays: await holidayConfig(db),
            extensions: await extensionContextForChat(db),
          }),
          false,
        )
    const input = noteWrite
      ? {
          text,
          channel,
          noteWrite,
          now: now.toISO(),
          timeZone: zone,
          candidates: [],
          records: [],
          memories: [],
          coreMemories: [],
        }
      : contextFor(rows, text, focusId, now, {
          hasFiles: files.length > 0,
          holidayCfg: holidays,
          channel,
        })
    input.extensions = extensions
    if (channel === 'voice') input.channel = 'voice'
    if (!noteWrite) selectOccurrence(input, rows)
    if (files.length && !noteWrite?.copy)
      input.attachments = attached ?? (await attachmentContext(pool, turn.id, files))
    const readOnly = readOnlyQuestion(input)
    if (readOnly) input.readOnly = true
    const discuss = !readOnly && /要不|要不要|是不是应该|考虑一下|假如|如果.*的话|能否考虑/.test(text)
    const onlyLocal = files.length && input.attachments?.length === 0
    const localCopy = noteWrite?.copy && !discuss && !readOnly
    const skipModel =
      localCopy || onlyLocal || (discuss && (!files.length || noteWrite)) || input.candidates.length
    const workspaceDirs =
      skipModel && (!localCopy || files.length) ? [] : await resolveThreadWorkspaceDirs(pool, thread)
    if (!noteWrite && !skipModel && !readOnly && /项目|归类|分类/.test(text))
      input.projectCategories = await projectCategoryContext(pool)
    if (selection && !skipModel) {
      await pool.query('UPDATE conversations SET selection=$2 WHERE id=$1', [turn.id, selection])
    }
    if (localCopy && noteWrite.directory) {
      const directory = await readNoteDirectory(
        pool,
        workspaceDirs,
        noteWrite.directory,
        thread,
        text,
        noteBatchFrom,
      )
      return await tx(
        pool,
        async (db) => {
          const active = await one(db, 'SELECT * FROM conversations WHERE id=$1 FOR UPDATE', [turn.id])
          if (active?.status !== 'generating') return active
          const count = await publishDirectoryProposals(db, active, directory, thread)
          const saved = await one(
            db,
            `UPDATE conversations SET summary=$2,status='ready' WHERE id=$1 RETURNING *`,
            [turn.id, directorySummary(directory, count)],
          )
          await recordThreadTurn(db, thread.id, { text, hasFiles: false, provider: thread.provider })
          return saved
        },
        true,
        (db) => stageDirectoryProposals(db, directory),
      )
    }
    const localResult = !localCopy
      ? null
      : files.length
        ? await attachmentNoteCopy(pool, turn.id, files, text, noteWrite)
        : await localNoteCopy(workspaceDirs, text, noteWrite)
    const result =
      localResult ||
      (onlyLocal
        ? { summary: '这些附件可能含有敏感信息，已保存在本机，没有发给模型。', actions: [] }
        : discuss && (!files.length || noteWrite)
          ? { summary: '这还是一个想法。需要我做出更改时，请明确告诉我要操作的对象和决定。', actions: [] }
          : input.candidates.length
            ? { summary: '找到了多个可能的对象。请选择要操作的记录，我会先生成提案。', actions: [] }
            : await generateTurnProposals(model, input, selection, {
                persistSession: true,
                sessionId: existingSessionId,
                ...(workspaceDirs.length ? { workspaceDirs } : {}),
              }))
    await tx(pool, async (db) => {
      const blocked = !text || discuss || readOnly
      const issues = blocked ? [] : [...(result.proposalIssues || [])]
      const proposals = blocked
        ? []
        : noteWrite
          ? await prepareNoteProposal(db, input, result, thread, localResult?.source)
          : await prepare(db, input, rows, result, now, files, holidays, issues)
      issues.sort((a, b) => (a.batch || 1) - (b.batch || 1) || (a.index || 0) - (b.index || 0))
      const failure = issues.length && !proposals.length ? issues[0].reason : null
      let summary = proposalSummary(proposals, issues, result)
      if (noteWrite && proposals.length) {
        const [p] = proposals
        summary =
          p.op === 'create'
            ? `已准备新建私密笔记「${p.changes.path}」，请核对并批准写入。`
            : `已准备追加到笔记「${p.changes.path}」末尾，请核对并批准写入。`
      } else if (noteWrite && !localResult && !blocked && !onlyLocal && !failure) {
        summary = '没有生成笔记提案，尚未写入。请提供笔记标题或路径，以及要写入的内容。'
      }
      if (input.truncated && !failure)
        summary += ' 本轮只参考了最相关的 12 条业务记录，请缩小范围或在列表中查看全部。'
      const resultWrite = await db.query(
        `UPDATE conversations SET summary=$2,status=$3,candidates=$4,"proposalIssues"=$5,
          "proposalBatchCount"=$6,error=$7 WHERE id=$1 AND status='generating'`,
        [
          turn.id,
          summary,
          failure ? 'failed' : 'ready',
          input.candidates,
          JSON.stringify(issues),
          result.proposalBatchCount || 1,
          failure,
        ],
      )
      if (!resultWrite.rowCount) return
      await recordThreadTurn(db, thread.id, {
        text,
        hasFiles: files.length > 0,
        provider: skipModel ? thread.provider : provider,
        sessionId: result.sessionId,
      })
      for (const [i, p] of proposals.entries()) {
        await db.query(
          `INSERT INTO proposals(id,"conversationId",kind,op,"targetId",before,changes,evidence,"dependsOn",guards,ordinal)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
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
      if (!noteWrite && !issues.length && proposals.length && approvalPolicy?.enabled.length)
        await approveNewProposals(db, proposals, approvalPolicy, now.toISODate())
    })
  } catch (e) {
    const message =
      e instanceof CodexError || e.status
        ? e.message
        : agentMode === 'work'
          ? '工作助手未能完成本次请求，请检查后重试。'
          : '提案生成出错，请稍后重试。'
    if (!e.status && !(e instanceof CodexError)) console.error(e)
    await tx(pool, async (db) => {
      if (files.length)
        await db.query(
          `UPDATE conversation_attachments SET mode='file', note='本轮未能读取，原件已保存。'
           WHERE "conversationId"=$1 AND mode='pending'`,
          [turn.id],
        )
      const failure = await db.query(
        `UPDATE conversations SET error=$2,status='failed',"proposalIssues"=$3 WHERE id=$1 AND status='generating'`,
        [turn.id, message, JSON.stringify(e.proposalIssues || [])],
      )
      if (!failure.rowCount) return
      if (e.workspaceUnavailable) {
        await db.query(`UPDATE chat_threads SET "cliSessionId"=NULL,"cliSessions"='{}'::jsonb WHERE id=$1`, [
          thread.id,
        ])
      }
      await recordThreadTurn(db, thread.id, { text, hasFiles: files.length > 0, provider })
    })
  }
  return one(pool, 'SELECT * FROM conversations WHERE id=$1', [turn.id])
}

// Called only inside the transaction inserting this text turn, never on a backlog.
async function approveNewProposals(db, proposals, policy, today) {
  const current = await approvalSettings(db)
  if (current.revision !== policy.revision) return
  const ids = proposals.filter((p) => permitsProposal(current.enabled, p)).map((p) => p.id)
  const before = new Map(proposals.map((p) => [p.id, { ...p, status: 'pending' }]))
  const skipped = await applyDecisionGroups(db, ids, 'approve', before, async (db, id) => {
    const p = before.get(id)
    // Inference and earlier approvals in the same batch can invalidate the initial snapshot.
    if (p.kind === 'memory' && ['create', 'update'].includes(p.op)) {
      const conflicts = detectConflictsForCandidate(
        { ...p.before, ...p.changes, id: p.targetId },
        await list(db, 'memory'),
        today,
      )
      check(!conflicts.length, '记忆内容出现新冲突，请核对后决定。', 409)
    }
    return applyDecision(db, id, 'approve', null, true, true)
  })
  for (const [id, reason] of skipped) {
    await db.query(
      `UPDATE proposals SET guards=guards || jsonb_build_object('reviewReason',$2::text)
       WHERE id=$1 AND status='pending'`,
      [id, reason],
    )
  }
}

async function runExtensionProposal(db, p) {
  const c = p.changes || {}
  if (p.op === 'delete' || p.op === 'uninstall') {
    if (removesExtensionData(p)) {
      const turn = await one(db, 'SELECT text FROM conversations WHERE id=$1', [p.conversationId])
      check(turn && p.before?.id === c.moduleId, '请重新核对要删除数据的扩展。', 409)
      guardExtensionRemoval(turn.text, p, p.before)
    }
    check(p.before?.revision, '扩展数据版本已变化，请重新生成提案。', 409)
  }
  let targetUuid = p.id
  let title = c.title || p.before?.title || c.moduleId || '行业扩展'
  let after = {}
  if (p.op === 'create') {
    const created = await createCustomExtension(null, { ...c, name: c.title, createdBy: 'chat' }, { db })
    const ext = created.extension
    targetUuid = ext.uid || p.id
    title = ext.name
    after = {
      moduleId: ext.id,
      route: 'ext/' + ext.id,
      name: ext.name,
      industry: ext.industry,
      installed: created.installed,
      pinned: Boolean(created.module?.pinned),
      fieldCount: ext.schema?.fields?.length || 0,
    }
  } else if (p.op === 'update') {
    const updated = await updateCustomExtension(
      null,
      c.moduleId,
      { ...c, name: c.title, version: p.before?.version, uid: p.before?.uid },
      { db },
    )
    const ext = updated.extension
    targetUuid = ext.uid || p.id
    title = ext.name
    after = {
      moduleId: ext.id,
      route: 'ext/' + ext.id,
      name: ext.name,
      industry: ext.industry,
      version: ext.version,
      fieldCount: ext.schema?.fields?.length || 0,
    }
  } else if (p.op === 'install') {
    const res = await manageModule(
      null,
      { op: 'install', moduleId: c.moduleId, pinned: c.pinned !== false },
      { db },
    )
    const meta = res.meta
    targetUuid = meta?.uid || p.id
    title = meta?.name || title
    after = {
      moduleId: c.moduleId,
      route: meta?.route || null,
      name: title,
      industry: meta?.industry || p.before?.industry || '',
      installed: true,
      pinned: Boolean(res.module?.pinned),
    }
  } else if (p.op === 'uninstall') {
    const res = await manageModule(
      null,
      { op: 'uninstall', moduleId: c.moduleId, purgeData: c.purgeData === true, revision: p.before.revision },
      { db },
    )
    const meta = res.meta
    targetUuid = meta?.uid || p.id
    title = meta?.name || title
    after = {
      moduleId: c.moduleId,
      route: meta?.route || null,
      name: title,
      installed: false,
      purged: Boolean(res.purged),
    }
  } else if (p.op === 'delete') {
    const res = await deleteCustomExtension(null, c.moduleId, {
      db,
      version: p.before?.version,
      uid: p.before?.uid,
      revision: p.before.revision,
    })
    targetUuid = res.extension?.uid || p.id
    title = res.extension?.name || title
    after = {
      moduleId: c.moduleId,
      name: title,
      deleted: true,
    }
  } else {
    check(false, '不支持的扩展提案操作。')
  }
  // Keep the full, non-sensitive definition in the history even after the module is removed.
  if (p.op !== 'delete') {
    const ext = (await extensionContextForChat(db)).find((e) => e.id === after.moduleId)
    if (ext) after = { ...after, ...ext, title: ext.name }
  }
  const receipt = await one(
    db,
    `INSERT INTO receipts(actor, kind, op, "targetId", title, "proposalId", before, after)
     VALUES ('ai', 'extension', $1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [p.op, targetUuid, title, p.id, p.before, after],
  )
  await db.query(`UPDATE proposals SET status='executed',receipt=$2 WHERE id=$1`, [p.id, receipt])
  return { ...p, status: 'executed', receipt }
}

async function run(db, p, parent, choice) {
  if (p.kind === 'extension') return runExtensionProposal(db, p)
  if (p.guards.meeting) await checkMeetingEvidence(db, p.guards.meeting)
  if (p.kind === 'note') return runNoteProposal(db, p)
  if (p.guards.noteSources) await verifyNoteSources(db, p.guards.noteSources)
  const changes = { ...p.changes }
  if (changes.customFields) await guardFieldPatch(db, p, true)
  if (p.kind === 'person' && p.op === 'create') await checkPersonCreate(db, p)
  if (p.kind === 'relation') await resolvePeople(db, p, changes)
  if (p.guards.categoryPath) {
    const category = (await projectCategoryContext(db)).find((c) => c.id === changes.categoryId)
    check(category?.path === p.guards.categoryPath, '项目分类路径已变化，请重新确认。', 409)
  }
  if (p.guards.project) {
    const project = await get(db, 'project', p.guards.project.id)
    check(project?.version === p.guards.project.version, '关联的项目已变化，请重新生成提案。', 409)
  }
  const handledLearningParent = await verifyLearningGuards(db, p, parent, changes)
  if (parent && !handledLearningParent) {
    check(parent.status === 'executed', '依赖的项目没有创建成功。', 409)
    const linked = await get(db, 'project', parent.receipt.targetId)
    check(linked?.version === 1, '新项目已变化，请重新确认。', 409)
    if (['task', 'milestone'].includes(p.kind)) changes.projectId = linked.id
  }
  const actualOp =
    ['pause', 'resume'].includes(p.op) || (p.kind === 'learningBlocker' && p.op === 'complete')
      ? 'update'
      : p.op
  const actualChanges = ['pause', 'resume'].includes(p.op)
    ? { ...changes, status: fields[p.op] }
    : p.kind === 'learningBlocker' && p.op === 'complete'
      ? { ...changes, status: 'resolved' }
      : changes
  if (p.op === 'create' && p.kind === 'task') {
    const existing = duplicates(await list(db, 'task'), p)
    if (existing.length) {
      check(
        choice === 'another' &&
          existing.every((e) => p.guards.duplicates.some((d) => d.id === e.id && d.version === e.version)),
        '已有同名同时间的待办，请核对后重新生成提案。',
        409,
      )
    }
  }
  const { receipt } = await mutate(
    db,
    { kind: p.kind, op: actualOp, id: p.targetId, version: p.before?.version, changes: actualChanges },
    p.id,
    p.evidence,
  )
  await db.query(`UPDATE proposals SET status='executed',receipt=$2 WHERE id=$1`, [p.id, receipt])
  return { ...p, status: 'executed', receipt }
}

// A dependent approval may arrive first. Save the decision, then execute the group
// in one savepoint when its prerequisite is approved. Preserve failures for replay.
async function requireVoiceTarget(db, id) {
  // A recording may arrive after a focus lock or a newer turn in another window.
  const { rows } = await db.query(
    `SELECT p.* FROM proposals p JOIN conversations c ON c.id=p."conversationId"
       JOIN chat_threads th ON c."threadId"=th.id
     WHERE c.id=(SELECT "conversationId" FROM proposals WHERE id=$1)
       AND c.channel='voice' AND c.status='ready' AND th."archivedAt" IS NULL
       AND c.id=(SELECT id FROM conversations WHERE "threadId"=th.id ORDER BY "createdAt" DESC,id DESC LIMIT 1)
       AND EXISTS(SELECT 1 FROM voice_config WHERE singleton AND "voiceApproveLowRisk")
       AND NOT EXISTS(SELECT 1 FROM focus_sessions
                      WHERE "focusMode"='strict' AND status IN ('running','paused','awaiting_next'))`,
    [id],
  )
  check(
    rows.length === 1 && canVoiceConfirmProposals(rows).proposal?.id === id,
    '语音审批条件已变化，请在屏幕核对最新提案。',
    409,
  )
}

export async function decide(
  pool,
  { id, decision, choice = null, parentId = null, voice = false, noteDraft, meetingDestination },
) {
  check(z.uuid().safeParse(id).success && ['approve', 'reject', 'pair'].includes(decision), '审批请求无效')
  const res = await tx(pool, async (db) => {
    if (voice) {
      check(voice === true && decision !== 'pair' && !choice, '请在屏幕核对这组关联提案。', 409)
      await requireVoiceTarget(db, id)
    }
    if (noteDraft !== undefined) {
      check(decision === 'approve' && !choice && !voice, '只能在手动批准时编辑笔记。')
      await editNoteProposal(db, id, noteDraft)
    }
    if (decision !== 'pair') return recordDecision(db, id, decision, choice, false, meetingDestination)
    const child = await one(db, 'SELECT * FROM proposals WHERE id=$1', [id])
    check(
      child?.kind === 'project' && child.op === 'cancel' && parentId && child.dependsOn === parentId,
      '请核对项目切换的两项提案。',
    )
    if (child.status !== 'pending') return child
    const parent = await one(db, 'SELECT * FROM proposals WHERE id=$1', [parentId])
    check(
      parent?.status === 'pending' &&
        parent.op === 'create' &&
        parent.kind === 'project' &&
        parent.conversationId === child.conversationId,
      '关联项目已处理，请刷新后重新核对。',
      409,
    )
    await recordDecision(db, id, 'approve')
    await recordDecision(db, parentId, 'approve')
    return one(db, 'SELECT * FROM proposals WHERE id=$1', [id])
  })
  return res
}

export async function decideBatch(pool, body) {
  const res = await batchDecisions(pool, body, recordDecision)
  return res
}

// A child can enter waiting without run() being called now. Check its current
// target and any duplicates before accepting the batch's approval.
async function checkWaitingChild(db, p, parent) {
  if (p.before) {
    const target = await get(db, p.kind, p.targetId)
    check(
      target &&
        !target.deletedAt &&
        target.version === p.before.version &&
        (p.changes.seriesVersion == null || target.seriesVersion === p.changes.seriesVersion),
      '目标已变化，请重新核对提案。',
      409,
    )
  }
  if (p.kind === 'task') {
    const link =
      parent?.kind === 'learningPlan'
        ? { learningPlanId: p.dependsOn }
        : parent?.kind === 'learningStage'
          ? { learningPlanId: p.dependsOn, learningStageId: p.dependsOn }
          : { projectId: p.dependsOn }
    validate('task', { ...p.changes, ...link }, p.before)
    if (p.op === 'create') {
      const waiting = await db.query(
        `
        SELECT changes FROM proposals WHERE "dependsOn"=$1
        AND kind='task' AND op='create' AND status='waiting'`,
        [p.dependsOn],
      )
      check(
        !waiting.rows.some((r) => sameTask(p.changes, r.changes)) &&
          !duplicates(await list(db, 'task'), p).length,
        '已有同名同时间的待办，请单独核对。',
        409,
      )
    }
  }
}

async function recordDecision(db, id, decision, choice, batch = false, meetingDestination) {
  const proposal = await applyDecision(db, id, decision, choice, batch, false, meetingDestination)
  if (!['pending', 'waiting'].includes(proposal.status)) {
    await db.query(
      `UPDATE automation_runs r
       SET status=CASE WHEN "archivedAt" IS NULL THEN 'completed' ELSE 'archived' END, "updatedAt"=now()
       WHERE r."conversationId"=$1 AND status='needs_review'
         AND NOT EXISTS (SELECT 1 FROM proposals p WHERE p."conversationId"=$1
           AND p.status IN ('pending','waiting'))`,
      [proposal.conversationId],
    )
  }
  return proposal
}

async function applyDecision(db, id, decision, choice, batch, automatic = false, meetingDestination) {
  const read = (id) => one(db, 'SELECT * FROM proposals WHERE id=$1', [id])
  const p = await read(id)
  check(p, '未找到提案', 404)
  if (p.status !== 'pending') return p
  const meetingReview = p.guards.meeting?.destination && decision === 'approve'
  check(meetingDestination === undefined || meetingReview, '该提案不支持选择会议行动项去向。')
  if (meetingReview)
    check(!batch && !automatic && !choice, '请逐项核对会议行动项的去向并批准。', 409)
  if (batch && decision === 'approve' && removesExtensionData(p))
    check(false, '清空扩展数据不可撤销，请核对后单独确认。')
  if (p.kind === 'relation' && decision === 'approve') await relationReady(db, p)
  if (p.guards.duplicates.length && decision === 'approve')
    check(choice === 'another', '请选择复用已有待办或另建一条。')
  await db.query('INSERT INTO approvals("proposalId",decision,automatic) VALUES ($1,$2,$3)', [
    id,
    decision === 'approve' && choice === 'another' ? 'another' : decision,
    automatic,
  ])
  const block = async (reason) => {
    if (p.kind === 'person' && p.op === 'create') {
      await db.query(
        `UPDATE proposals SET status='failed',error=$2
        WHERE "conversationId"=$1 AND kind='relation' AND status='pending'
          AND guards->'people' @> $3::jsonb`,
        [p.conversationId, '依赖的联系人未创建，关系未建立。', JSON.stringify([{ proposalId: id }])],
      )
      return
    }
    await db.query(
      `WITH RECURSIVE tree AS (
         SELECT id FROM proposals WHERE "dependsOn"=$1 AND status IN ('pending','waiting')
         UNION ALL
         SELECT c.id FROM proposals c JOIN tree t ON c."dependsOn"=t.id WHERE c.status IN ('pending','waiting')
       )
       UPDATE proposals SET status='failed',error=$2 WHERE id IN (SELECT id FROM tree)`,
      [id, reason],
    )
  }
  if (decision === 'reject') {
    await db.query(
      `UPDATE proposals SET status='rejected',changes=CASE WHEN kind='note' THEN changes-'markdown' ELSE changes END WHERE id=$1`,
      [id],
    )
    const depLabel = p.kind === 'learningPlan' ? '学习计划' : p.kind === 'learningStage' ? '学习阶段' : '项目'
    await block(`所依赖的新建${depLabel}已被拒绝，未执行。`)
    return read(id)
  }
  if (meetingReview) {
    const detail = await meetingDetail(db, p.guards.meeting.meetingId)
    return approveMeetingProposal(db, p, detail, meetingDestination)
  }
  const parent = p.dependsOn ? await read(p.dependsOn) : null
  if (batch && p.dependsOn) {
    check(
      ['project', 'learningPlan', 'learningStage'].includes(parent?.kind) &&
        parent.op === 'create' &&
        parent.conversationId === p.conversationId &&
        ['pending', 'waiting', 'executed'].includes(parent.status),
      '依赖的前置提案已失效，请重新核对。',
      409,
    )
    if (['pending', 'waiting'].includes(parent.status)) await checkWaitingChild(db, p, parent)
  }
  if (parent && ['pending', 'waiting'].includes(parent.status)) {
    await db.query(`UPDATE proposals SET status='waiting' WHERE id=$1`, [id])
    return read(id)
  }
  await db.query('SAVEPOINT execute')
  let current = p
  try {
    const queue = [[p, parent, choice]]
    while (queue.length) {
      const [item, itemParent, itemChoice] = queue.shift()
      current = item
      const executed = await run(db, item, itemParent, itemChoice)
      const children = (
        await db.query(
          `SELECT p.*,a.decision FROM proposals p JOIN approvals a ON p.id=a."proposalId"
           WHERE p."dependsOn"=$1 AND status='waiting' ORDER BY ordinal`,
          [item.id],
        )
      ).rows
      for (const child of children) queue.push([child, executed, child.decision])
    }
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT execute')
    // Batch validation conflicts are skips, not decisions. The outer group
    // rolls back the provisional approval too. A failure while executing a
    // previously approved child still uses the ordinary all-or-nothing path.
    if (batch && current === p && e.status) throw e
    const error = `「${current.before?.title || current.changes.title || current.changes.path}」执行失败。${e.status ? e.message : '数据库写入未成功。'} 本次没有改动业务数据。`
    await db.query(
      `UPDATE proposals SET status='failed',error=$2,changes=CASE WHEN kind='note' THEN changes-'markdown' ELSE changes END WHERE id=$1`,
      [id, error],
    )
    await block(error)
  }
  await db.query('RELEASE SAVEPOINT execute')
  return read(id)
}
