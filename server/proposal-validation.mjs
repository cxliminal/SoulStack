import { z } from 'zod'
import { notePath } from '../shared/note-links.mjs'

// The CLI still gets the strict item schema. Parse the envelope first, then
// validate each item against that exact schema before accepting any changes.
export function proposalEnvelope(schema) {
  const { $schema, ...item } = z.toJSONSchema(schema.shape.actions.element)
  return schema.extend({ actions: z.array(z.unknown().meta(item)) })
}

// Preserve provider-specific codes. Never forward a raw parser exception,
// which can include the user's original text or CLI diagnostics.
export function modelOutputError(schema, error, cause) {
  if (!schema.shape?.actions || !schema.shape?.summary || !error.code?.endsWith('_invalid')) return error
  const issue = cause?.issues?.[0]
  if (issue?.path[0] === 'actions') error.message = '模型回复缺少提案列表，或列表不是数组，请重新生成。'
  else if (issue?.path[0] === 'summary') error.message = '模型回复缺少文字摘要，请重新生成。'
  else if (issue?.code === 'unrecognized_keys') error.message = '模型回复包含协议之外的额外字段，已停止处理。'
  else error.message = '未收到完整的 JSON 回复，请重新生成。'
  return error
}

class InvalidProposal extends Error {}
function requireValid(ok, reason) {
  if (!ok) throw new InvalidProposal(reason)
}
const paths = {
  kind: '记录类型',
  op: '操作类型',
  targetId: '目标编号',
  evidence: '原文依据',
  dependsOn: '依赖序号',
  changes: '变更字段',
  attachmentIndexes: '附件序号',
}
function schemaReason(error) {
  const { path, code } = error.issues[0]
  if (code === 'unrecognized_keys') return '包含不支持的额外字段。'
  if (path[0] === 'changes' && Number.isInteger(path[1]))
    return '第 ' + (path[1] + 1) + ' 个变更字段的名称或值类型无效。'
  return (paths[path[0]] || '提案结构') + '缺失或格式无效。'
}
const fieldNames = {
  title: '标题',
  planDate: '计划日',
  planTime: '计划时间',
  autoRemind: '自动提醒',
  startDate: '开始日期',
  dueDate: '截止日期',
  remindAt: '提醒时间',
  priority: '优先级',
  categoryId: '项目分类',
  projectId: '关联项目',
  repeatRule: '重复规则',
  repeatUntil: '重复结束时间',
  tags: '标签',
  targetDate: '目标日期',
  studiedOn: '学习日期',
}
const learningChildren = {
  learningPlan: [
    'learningStage',
    'task',
    'learningEntry',
    'learningCard',
    'learningResource',
    'learningBlocker',
  ],
  learningStage: ['task', 'learningEntry', 'learningCard', 'learningResource', 'learningBlocker'],
}
const referenceKinds = {
  projectId: 'project',
  planId: 'learningPlan',
  stageId: 'learningStage',
  taskId: 'task',
  learningPlanId: 'learningPlan',
  learningStageId: 'learningStage',
  mentorId: 'person',
  recommenderId: 'person',
}

function normalizeNote(action, noteWrite) {
  requireValid(noteWrite?.op === action.op, '本轮未请求此笔记操作。')
  const changes = {}
  for (const { field, value } of action.changes) {
    requireValid(!Object.hasOwn(changes, field), '笔记提案包含重复字段。')
    if (field === 'path') {
      changes.path = notePath(value)
      requireValid(changes.path, '请使用有效的笔记库相对路径或标题。')
    } else {
      requireValid(
        field === 'markdown' && value.trim() && value.isWellFormed() && !value.includes('\0'),
        '笔记正文为空或格式无效。',
      )
      changes.markdown = value
    }
  }
  requireValid(changes.markdown, '笔记提案缺少正文或原文来源。')
  if (action.op === 'create')
    requireValid(changes.path && action.targetId === null, '新建笔记必须指定路径且不能指向已有笔记。')
  else
    requireValid(Boolean(changes.path) !== Boolean(action.targetId), '请通过路径或编号指定唯一的追加目标。')
  return { ...action, changes }
}

function normalize(action, { text, fields, matches, extensions, batchProject, noteWrite }, prior) {
  const { op, kind, targetId, evidence, dependsOn } = action
  requireValid(evidence.trim() && text.includes(evidence), '在本轮原文中找不到对应的操作依据。')
  if (kind === 'note') return normalizeNote(action, noteWrite)
  if (op === 'install' || op === 'uninstall') requireValid(kind === 'extension', '只有扩展支持安装或卸载。')
  if (op === 'create') requireValid(targetId === null, '新建操作不能指向已有记录。')
  else requireValid(targetId && matches(kind, targetId), '找不到与操作类型匹配的目标记录。')
  if (kind === 'extension') {
    requireValid(['create', 'update', 'install', 'uninstall', 'delete'].includes(op), '扩展不支持此操作。')
    requireValid(dependsOn === null, '扩展不支持依赖其他提案。')
    if (op === 'update' || op === 'delete') {
      const target = extensions.find((e) => e.id === targetId)
      requireValid(target && !target.builtin, '内置扩展不能修改结构或删除。')
    }
  }
  if (dependsOn !== null) {
    const parent = prior.get(dependsOn)?.action
    requireValid(
      parent?.op === 'create' && (parent.kind === 'project' || learningChildren[parent.kind]?.includes(kind)),
      '依赖的前置提案缺失、无效或类型不匹配。',
    )
  }
  if (op === 'pause' || op === 'resume') requireValid(kind === 'learningPlan', '只有学习计划支持暂停或恢复。')
  const changes = {}
  for (const { field, value } of action.changes) {
    const name = fieldNames[field] || field
    const parsed = fields[field].safeParse(value)
    requireValid(!Object.hasOwn(changes, field), name + '重复出现。')
    requireValid(parsed.success, name + '的值或格式无效。')
    changes[field] = parsed.data
  }
  for (const [field, type] of Object.entries(referenceKinds)) {
    if (!changes[field]) continue
    if (
      field === 'projectId' &&
      batchProject &&
      changes[field] === '__batch_project__' &&
      op === 'create' &&
      kind === 'task' &&
      dependsOn === null
    )
      continue
    requireValid(
      matches(type, changes[field]),
      '无法核对' + (fieldNames[field] || field) + '对应的已有记录。',
    )
  }
  if ('customFields' in changes)
    requireValid(kind === 'person' && ['create', 'update'].includes(op), '只有联系人可使用自定义字段。')
  if (kind === 'person' || kind === 'relation')
    requireValid(
      dependsOn === null && ['create', 'update', 'delete'].includes(op),
      '人脉操作类型或依赖无效。',
    )
  for (const key of ['fromId', 'toId']) {
    if (!(key in changes)) continue
    requireValid(kind === 'relation', '只有关系提案可指定关系双方。')
    const ref = changes[key]
    if (ref?.startsWith('@')) {
      const parent = prior.get(Number(ref.slice(1)))
      requireValid(
        parent?.action.kind === 'person' && parent.action.op === 'create',
        '关系依赖的前置联系人无效。',
      )
      changes[key] = '@' + parent.index
    } else requireValid(ref === null || matches('person', ref), '无法核对关系中的联系人。')
  }
  if (op === 'create') {
    requireValid(changes.title, '新建记录缺少标题。')
    if (kind === 'memory') requireValid(changes.tags?.length, '新建记忆缺少标签。')
  }
  if (op === 'update') requireValid(action.changes.length, '更新缺少变更内容。')
  if ('inProgress' in changes) requireValid(kind === 'task' && op === 'update', '只有更新待办时能修改进度。')
  if ('repeatRule' in changes || 'repeatScope' in changes || 'repeatUntil' in changes)
    requireValid(kind === 'task', '只有待办可设置重复规则。')
  if (op !== 'create' && op !== 'update')
    requireValid(
      !action.changes.length || (op === 'cancel' && action.changes.length === 1 && changes.repeatScope),
      '操作包含多余的变更字段。',
    )
  return { ...action, dependsOn: dependsOn === null ? null : prior.get(dependsOn).index, changes }
}

export function decodeProposals(raw, schema, context) {
  const actions = [],
    actionNumbers = [],
    proposalIssues = []
  // Keep references in original numbering until the parent has passed validation.
  const prior = new Map()
  const projectCount = raw.filter(
    (item) => item?.kind === 'project' && ['create', 'update'].includes(item.op),
  ).length
  const newProjectIndexes = raw.flatMap((item, i) =>
    item?.kind === 'project' && item.op === 'create' ? [i] : [],
  )
  for (const [index, item] of raw.entries()) {
    const parsed = schema.shape.actions.element.safeParse(item)
    if (!parsed.success) {
      proposalIssues.push({ index: index + 1, reason: schemaReason(parsed.error) })
      continue
    }
    try {
      const action = normalize(parsed.data, context, prior)
      if (
        newProjectIndexes.length &&
        action.kind === 'project' &&
        action.op === 'cancel' &&
        action.dependsOn === null
      )
        requireValid(
          newProjectIndexes.length === 1 && prior.has(newProjectIndexes[0]),
          '无法核对要切换的新项目，已跳过取消旧项目。',
        )
      prior.set(index, { index: actions.length, action })
      actions.push(action)
      actionNumbers.push(index + 1)
    } catch (error) {
      if (!(error instanceof InvalidProposal)) throw error
      proposalIssues.push({ index: index + 1, reason: error.message })
    }
  }
  return proposalIssues.length ? { actions, actionNumbers, proposalIssues, projectCount } : { actions }
}
