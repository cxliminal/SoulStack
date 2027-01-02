import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { check, one } from './db.mjs'
import { list, mutate, validate } from './store.mjs'
import { containsQuote, checkMeetingEvidence } from './meeting-summary.mjs'
import { appendSubtask } from './task-details.mjs'
import { formatTimestampMs, sameActionTitle } from '../shared/meetings.mjs'

const destinationSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('project'), targetId: z.uuid() }),
  z.strictObject({ mode: z.literal('subtask'), targetId: z.uuid() }),
  z.strictObject({ mode: z.literal('newProject') }),
  z.strictObject({ mode: z.literal('task') }),
])

function suggestDestination({ linkedTask, linkedProject }, item) {
  if (item.kind === 'project') return { mode: 'newProject' }
  if (linkedTask) return { mode: 'subtask', targetId: linkedTask.id }
  if (linkedProject) return { mode: 'project', targetId: linkedProject.id }
  return { mode: 'task' }
}

function actionChanges(item, destination, projectId) {
  const due = z.iso.date().safeParse(item.dueDate).success ? { dueDate: item.dueDate } : {}
  const plan = z.iso.date().safeParse(item.planDate).success ? { planDate: item.planDate } : {}
  const { title, detail = '' } = item
  if (destination) {
    const description = [detail, item.ownerSpeaker && '负责人：' + item.ownerSpeaker]
      .filter(Boolean)
      .join('\n')
    if (destination.mode === 'newProject')
      return { kind: 'project', changes: validate('project', { title, goal: description, ...due }) }
    if (destination.mode === 'subtask') return { kind: 'task', changes: validate('task', { title }) }
    return {
      kind: 'task',
      changes: validate('task', {
        title,
        description,
        ...plan,
        ...due,
        ...(destination.mode === 'project' ? { projectId: destination.targetId } : {}),
      }),
    }
  }
  // Older summaries can still be submitted manually, including contact and learning actions.
  switch (item.kind) {
    case 'task':
      return {
        kind: 'task',
        changes: validate('task', {
          title,
          description: detail,
          ...plan,
          ...due,
          ...(projectId ? { projectId } : {}),
        }),
      }
    case 'project':
      return { kind: 'project', changes: validate('project', { title, goal: detail, ...due }) }
    case 'learningPlan':
      return {
        kind: 'learningPlan',
        changes: validate('learningPlan', {
          title,
          goal: detail,
          ...(due.dueDate ? { targetDate: due.dueDate } : {}),
        }),
      }
    case 'person':
      return { kind: 'person', changes: validate('person', { title, description: detail }) }
    default:
      return {
        kind: 'task',
        changes: validate('task', {
          title: '录入人脉关系：' + title,
          description: detail || item.quote,
        }),
      }
  }
}

// Only verified actions from the saved transcript are eligible. Meeting proposals
// stay pending even when ordinary chat task or project creation is auto-approved.
export async function insertMeetingProposals(db, detail, turnId, wanted, { review = false, projectId } = {}) {
  const { meeting, segments } = detail
  if (review) {
    // A replacement report supersedes only its own unreviewed proposals.
    const retained = meeting.summary.actionItems.map((item) => item.proposalId).filter(Boolean)
    const superseded = detail.proposals.filter(
      (p) => p.status === 'pending' && p.guards.meeting?.destination && !retained.includes(p.id),
    )
    if (superseded.length)
      await db.query(
        `UPDATE proposals SET status='failed', error='已被新的会议纪要替代，未执行。'
         WHERE id=ANY($1::uuid[]) AND status='pending'`,
        [superseded.map((p) => p.id)],
      )
  }
  if (!wanted.length) return []
  const segById = new Map(segments.map((s) => [s.id, s]))
  const existingTasks = review
    ? []
    : (await list(db, 'task')).filter((t) => !t.deletedAt && t.status === 'active')
  const created = []
  const { next } = await one(
    db,
    'SELECT COALESCE(MAX(ordinal), -1)+1 AS next FROM proposals WHERE "conversationId"=$1',
    [turnId],
  )
  for (const item of wanted) {
    const references = (item.segmentIds || []).map((id) => segById.get(id))
    check(containsQuote(references, item.quote), '无法在当前发言中核对引文，请重新生成总结。', 409)
    const first = references[0]
    const evidence = `[会议「${meeting.title}」 ${formatTimestampMs(first.startMs)} ${first.speakerName}] ${item.quote}`
    const destination = review ? suggestDestination(detail, item) : null
    const { kind, changes } = actionChanges(item, destination, projectId)
    const duplicates =
      kind === 'task'
        ? existingTasks
            .filter((t) => sameActionTitle(t.title, changes.title) && !t.remindAt)
            .map((t) => ({ id: t.id, title: t.title, version: t.version, kind: 'task' }))
        : []
    const guards = {
      duplicates,
      project: null,
      meeting: {
        meetingId: meeting.id,
        meetingTitle: meeting.title,
        segmentId: first.id,
        segmentIds: item.segmentIds,
        startMs: first.startMs,
        speakerName: first.speakerName,
        quote: item.quote,
        ...(review ? { actionId: item.id, destination } : {}),
      },
    }
    const inserted = await one(
      db,
      `INSERT INTO proposals(id,"conversationId",kind,op,changes,evidence,guards,ordinal)
       VALUES ($1,$2,$3,'create',$4,$5,$6,$7) RETURNING *`,
      [randomUUID(), turnId, kind, changes, evidence, guards, next + created.length],
    )
    item.proposalId = inserted.id
    created.push(inserted)
  }
  return created
}

async function checkDestination(db, detail, destination, title) {
  const { linkedTask, linkedProject } = detail
  const { mode, targetId } = destination
  let rows, location
  if (mode === 'subtask') {
    check(linkedTask?.id === targetId, '会议关联的待办已变化，请刷新后重新选择。', 409)
    rows = await db.query('SELECT title FROM task_subtasks WHERE "taskId"=$1', [targetId])
    location = '原待办中'
  } else if (mode === 'newProject') {
    rows = await db.query('SELECT title FROM projects WHERE "deletedAt" IS NULL')
    location = '项目列表中'
  } else {
    if (mode === 'project')
      check(linkedProject?.id === targetId, '会议关联的项目已变化，请刷新后重新选择。', 409)
    rows = await db.query(
      'SELECT title FROM tasks WHERE "deletedAt" IS NULL AND "projectId" IS NOT DISTINCT FROM $1::uuid',
      [targetId || null],
    )
    location = mode === 'project' ? '关联项目中' : '独立待办中'
  }
  const duplicate = rows.rows.find((row) => sameActionTitle(row.title, title))
  check(!duplicate, `${location}已有「${duplicate?.title}」，为避免重复，未创建。请更换去向或拒绝提案。`, 409)
}

// Called inside the same transaction as the explicit approval. Never take a
// proposed title, evidence or arbitrary project/task association from the client.
export async function approveMeetingProposal(db, p, detail, input) {
  const guard = p.guards.meeting
  const parsed = destinationSchema.safeParse(input ?? guard.destination)
  check(parsed.success, '请选择有效的会议行动项去向。')
  const destination = parsed.data
  const item = detail.meeting.summary?.actionItems?.find(
    (a) => a.id === guard.actionId && a.proposalId === p.id,
  )
  check(item && !detail.summaryStale && !item.linkedRecord, '会议纪要已变化，请重新生成总结后审查。', 409)
  check(
    !detail.audios.some((a) => ['queued', 'running', 'review'].includes(a.transcription?.status)),
    '会议逐字稿正在更新，请在转写完成后核对。',
    409,
  )
  await checkMeetingEvidence(db, guard)
  await checkDestination(db, detail, destination, item.title)
  const { kind, changes } = actionChanges(item, destination)
  let receipt
  if (destination.mode === 'subtask') {
    const subtask = await appendSubtask(db, destination.targetId, changes.title)
    receipt = await one(
      db,
      `INSERT INTO receipts(actor,kind,op,"targetId",title,"proposalId",after)
       VALUES ('ai','task','addSubtask',$1,$2,$3,$4)
       RETURNING id,actor,kind,op,"targetId",title,"proposalId","createdAt"`,
      [destination.targetId, changes.title, p.id, subtask],
    )
  } else {
    const result = await mutate(db, { kind, op: 'create', changes }, p.id, p.evidence)
    receipt = result.receipt
  }
  const guards = { ...p.guards, meeting: { ...guard, destination } }
  return one(
    db,
    `UPDATE proposals SET status='executed', kind=$2, changes=$3, guards=$4, receipt=$5 WHERE id=$1 RETURNING *`,
    [p.id, kind, changes, guards, receipt],
  )
}
