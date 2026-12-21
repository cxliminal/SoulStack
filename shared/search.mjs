import { contactNumbers, matchesContactNumber } from './contact-search.mjs'
import { TASK_STATE_ORDER, taskStatus } from './task-status.mjs'
// Keep indexing explicit. Credentials, model selections, raw file contents and
// the original (pre-correction) meeting transcript are never search sources.
export function normalizeSearch(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim()
}

export function parseSearch(query) {
  const terms = new Set()
  const tags = new Set()
  const input = normalizeSearch(query).replace(/[“”]/gu, '"')
  for (const [, quotedTag, phrase, word] of input.matchAll(/#"([^"]*)"|"([^"]*)"|([^\s"]+)/gu)) {
    if (quotedTag?.trim()) tags.add(quotedTag.trim())
    else if (word?.startsWith('#') && word.length > 1) tags.add(word.slice(1))
    else if (phrase || word) terms.add(phrase || word)
  }
  return { terms: [...terms], tags: [...tags] }
}

function strings(value) {
  if (Array.isArray(value)) return value.map(strings).join(' ')
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .filter(([k]) => !/(?:Id|Ids|generatedAt)$/.test(k))
      .map(([, v]) => strings(v))
      .join(' ')
  }
  return typeof value === 'string' ? value : ''
}

function indexItem(item, cat, type, fields) {
  const tags = Array.isArray(item.tags) ? item.tags : []
  return {
    ...item,
    _entityType: type,
    _cat: item.deletedAt ? 'trash' : cat,
    ...(item.kind === 'person' ? { _numbers: contactNumbers(item) } : {}),
    _title: normalizeSearch(item.title),
    _tags: tags.map(normalizeSearch),
    _hay: normalizeSearch(
      [item.title, ...fields, ...tags, ...(item.attachments || []).map((a) => a.path)]
        .filter(Boolean)
        .join(' '),
    ),
    _fileCount: (item.attachments?.length || 0) + (item.noteAttachmentCount || 0) + (item.audioCount || 0),
  }
}

const category = {
  project: 'project',
  milestone: 'project',
  task: 'task',
  person: 'people',
  relation: 'people',
  memory: 'memory',
  learningPlan: 'learning',
  learningStage: 'learning',
  learningEntry: 'learning',
  learningResource: 'learning',
  learningBlocker: 'learning',
  learningCard: 'learning',
}

export function indexWorkspace(data) {
  const records = (data.records || []).filter((r) => !r.hidden)
  const byId = new Map(records.filter((r) => !r.deletedAt).map((r) => [r.id, r]))
  const name = (id) => byId.get(id)?.title
  const indexed = records.map((r) => {
    const fromName = r.kind === 'relation' ? name(r.fromId) || '我' : ''
    const toName = r.kind === 'relation' ? name(r.toId) || '' : ''
    return indexItem({ ...r, fromName, toName }, category[r.kind] || 'other', 'record', [
      r.goal,
      r.description,
      r.scope,
      r.front,
      r.back,
      r.evidenceText,
      r.evidenceUrl,
      r.reflection,
      r.detail,
      r.resolution,
      r.notes,
      r.note,
      r.url,
      r.organization,
      r.jobTitle,
      r.phone,
      r.email,
      r.handle,
      strings(r.customFields),
      r.categoryPath,
      r.categoryName,
      byId.get(r.projectId)?.categoryPath,
      r.typeName,
      fromName,
      toName,
      r.planDate,
      r.planTime,
      r.dueDate,
      r.startDate,
      r.targetDate,
      r.studiedOn,
      r.remindAt,
      ...(r.autoReminders || []).map((alert) => alert.time),
      r.nextReviewDate,
      ...[
        r.projectId,
        r.taskId,
        r.planId,
        r.learningPlanId,
        r.stageId,
        r.learningStageId,
        r.mentorId,
        r.recommenderId,
      ].map(name),
    ])
  })
  for (const m of data.meetings || []) {
    if (m.deletedAt) continue
    indexed.push(
      indexItem({ ...m, kind: 'meeting' }, 'meeting', 'meeting', [
        m.taskTitle,
        m.notes,
        strings(m.summary),
        strings(m.speakers),
      ]),
    )
  }
  for (const a of data.automations?.rules || []) {
    if (a.deletedAt) continue
    indexed.push(
      indexItem({ ...a, title: a.name, kind: 'automation' }, 'automation', 'automation', [a.prompt, a.rrule]),
    )
  }
  for (const r of data.automations?.runs || []) {
    if (r.archivedAt) continue
    indexed.push(
      indexItem(
        { ...r, title: r.inboxTitle || r.automationName, description: r.inboxSummary, kind: 'automationRun' },
        'automation',
        'automationRun',
        [r.automationName, r.inboxSummary, strings(r.report?.sections), r.error],
      ),
    )
  }
  const threads = new Map((data.threads || []).filter((t) => !t.archivedAt).map((t) => [t.id, t.title]))
  for (const turn of data.conversations || []) {
    if (!threads.has(turn.threadId)) continue
    const title = turn.text?.slice(0, 120) || threads.get(turn.threadId)
    indexed.push(
      indexItem(
        {
          id: turn.id,
          threadId: turn.threadId,
          title,
          kind: 'conversation',
          attachments: turn.attachments,
          updatedAt: turn.createdAt,
          description: turn.summary || turn.text,
        },
        'conversation',
        'conversation',
        [turn.text, turn.summary, threads.get(turn.threadId)],
      ),
    )
  }
  return indexed
}

export function dueToday(item, today) {
  if (!item || !today || item.deletedAt) return false
  // A task can be completed today or delayed and still be scheduled for today.
  if (item.kind === 'task')
    return [item.planDate, item.dueDate, item.remindAt?.slice(0, 10)].includes(today)
  if (item.suspended || ['completed', 'resolved', 'cancelled', 'paused'].includes(item.status)) return false
  return [item.planDate, item.dueDate, item.targetDate, item.nextReviewDate, item.remindAt?.slice(0, 10), item.studiedOn]
    .includes(today)
}

function matchesAttribute(item, attr, today) {
  if (item.kind === 'task' && TASK_STATE_ORDER.includes(attr)) return taskStatus(item, today) === attr
  if (attr === 'notStarted' || attr === 'delayed') return false
  if (attr === 'active' || attr === 'inProgress')
    return ['active', 'in_progress', 'open', 'running', 'recording'].includes(item.status)
  if (attr === 'cancelled') return item.status === 'cancelled'
  if (attr === 'completed') return ['completed', 'resolved'].includes(item.status)
  if (attr === 'today') return dueToday(item, today)
  if (attr === 'reminder') return Boolean(item.remindAt || item.autoReminders?.length)
  if (attr === 'attachments') return item._fileCount > 0
  return true
}

export function searchWorkspace(index, query, { today, attr = 'all', details = [] } = {}) {
  const { terms, tags } = parseSearch(query)
  const joined = terms.join(' ')
  const linked = new Map()
  const extra = []
  for (const d of details) {
    if (d.kind === 'extension' || d.kind === 'githubRepo' || d.kind === 'note') {
      const item = indexItem(
        {
          id: d.id,
          title: d.title,
          kind: d.kind,
          description: d.snippet,
          updatedAt: d.updatedAt,
          extensionId: d.extensionId,
          tags: d.tags,
        },
        d.kind === 'note' ? 'note' : 'extension',
        d.kind,
        [d.snippet],
      )
      extra.push(item)
    }
    linked.set(d.id, d)
  }
  const results = []
  for (const item of extra.length ? [...index, ...extra] : index) {
    if (
      !matchesAttribute(item, attr, today) ||
      !tags.every(
        (tag) =>
          item._tags.includes(tag) ||
          (item.kind === 'note' && item._tags.some((own) => own.startsWith(tag + '/'))),
      )
    )
      continue
    const hit = linked.get(item.id)
    const localMatch = (term) => item._hay.includes(term) || matchesContactNumber(item._numbers, term)
    if (!terms.every((term) => localMatch(term) || hit?.terms?.includes(term))) continue
    let score = 0
    if (joined) {
      if (item._title === joined) score += 1000
      else if (item._title.startsWith(joined)) score += 400
      else if (item._title.includes(joined)) score += 250
      for (const term of terms) {
        if (item._title.includes(term)) score += 40
        if (item._tags.includes(term)) score += 30
      }
    }
    const showHit =
      hit && ((['meeting', 'note'].includes(item.kind) && hit.segmentId) || !terms.every(localMatch))
    results.push({
      score,
      item: showHit ? { ...item, _segmentId: hit.segmentId, _snippet: hit.snippet } : item,
    })
  }
  if (joined || tags.length)
    results.sort(
      (a, b) =>
        b.score - a.score ||
        Number(Boolean(b.item.status === 'active')) - Number(Boolean(a.item.status === 'active')) ||
        String(b.item.updatedAt || b.item.createdAt || '').localeCompare(
          String(a.item.updatedAt || a.item.createdAt || ''),
        ),
    )
  return results.map((r) => r.item)
}
