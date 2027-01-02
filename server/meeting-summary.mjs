import { createHash, randomUUID } from 'node:crypto'
import { check } from './db.mjs'

// A speaker edit and a live segment don't change the main meeting's optimistic
// version. Bind each generated report to the actual inputs used by the model.
export function sourceDigest({ meeting, speakers, segments }) {
  const source = [
    meeting.title,
    meeting.language,
    meeting.notes,
    meeting.speechOptions?.template || 'meeting',
    meeting.markers || [],
    speakers.map((s) => [s.id, s.displayName, s.personId]),
    segments.map((s) => [
      s.id,
      s.speakerId,
      s.startMs,
      s.endMs,
      s.text,
      ...(s.alternativeText ? ['review'] : []),
    ]),
  ]
  return createHash('sha256').update(JSON.stringify(source)).digest('hex')
}

function transcriptBatches(segments) {
  const batches = []
  let current = []
  let size = 0
  for (const segment of segments) {
    if (current.length && (current.length >= 180 || size + segment.text.length > 24000)) {
      batches.push(current)
      size = 0
      current = []
    }
    // Only send edited text, not originalText or unrelated internal identifiers.
    current.push({
      id: segment.id,
      startMs: segment.startMs,
      speakerName: segment.speakerName,
      text: segment.text,
    })
    size += segment.text.length
  }
  if (current.length) batches.push(current)
  return batches
}

const canonical = (value) =>
  String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/gu, '')
export function containsQuote(segments, quote) {
  const text = canonical(quote)
  return Boolean(
    text &&
    segments.length &&
    segments.every(Boolean) &&
    canonical(segments.map((s) => s.text).join(' ')).includes(text),
  )
}

function identity(item) {
  return JSON.stringify([
    item.kind,
    item.title,
    canonical(item.quote),
    item.segmentIds,
    item.dueDate,
    item.planDate,
  ])
}

export async function summarizeTranscript(detail, model, selection, dt, zone) {
  const { meeting, segments, speakers } = detail
  const previous = new Map(
    (meeting.summary?.actionItems || []).filter((a) => a.proposalId || a.linkedRecord).map((a) => [identity(a), a]),
  )
  const uncertain = segments.filter((s) => s.alternativeText)
  const batches = transcriptBatches(segments.filter((s) => !s.alternativeText))
  const items = new Map()
  const overviews = []
  const summary = {
    chapters: [],
    discussions: [],
    information: [],
    decisions: [],
    actionItems: [],
    openQuestions: [],
    generatedAt: dt.toUTC().toISO(),
    sourceDigest: sourceDigest(detail),
    provider: selection.provider,
  }
  if (uncertain.length) {
    overviews.push(uncertain.length + ' 段识别有分歧，暂未纳入纪要与行动。校对后可重新生成。')
    summary.openQuestions.push({ question: '请听原声核对有分歧的发言', segmentIds: uncertain.map((s) => s.id) })
  }
  let unmatched = 0
  for (const [i, batch] of batches.entries()) {
    const ai = await model(
      {
        meetingTitle: meeting.title,
        language: meeting.language,
        notes: meeting.notes,
        template: meeting.speechOptions?.template || 'meeting',
        marks: (meeting.markers || [])
          .filter((mark) => mark.time >= batch[0].startMs && mark.time <= batch.at(-1).startMs + 60000)
          .map(({ time, text }) => ({ time, text })),
        speakers: speakers.map(({ label, displayName }) => ({ label, displayName })),
        segments: batch,
        now: dt.toFormat('yyyy-MM-dd HH:mm'),
        timeZone: zone,
        ...(batches.length > 1 ? { part: i + 1, parts: batches.length } : {}),
      },
      selection,
    )
    const byId = new Map(batch.map((s) => [s.id, s]))
    const linked = (entry) => ({
      ...entry,
      segmentIds: [...new Set(entry.segmentIds || [])].filter((id) => byId.has(id)),
    })
    for (const chapter of ai.chapters || []) {
      const entry = linked(chapter)
      if (!entry.segmentIds.length) continue
      entry.startMs = Math.min(...entry.segmentIds.map((id) => byId.get(id).startMs))
      summary.chapters.push(entry)
    }
    overviews.push(ai.overview)
    summary.provider = ai.provider || summary.provider
    for (const d of ai.discussions || []) summary.discussions.push({ ...linked(d), topic: d.topic || d.text })
    for (const d of ai.information || []) summary.information.push({ ...linked(d), text: d.text })
    for (const d of ai.decisions || []) summary.decisions.push({ ...linked(d), title: d.title || d.text })
    for (const q of ai.openQuestions || [])
      summary.openQuestions.push({ ...linked(q), question: q.question || q.text })
    for (const input of ai.actionItems || []) {
      const item = linked(input)
      if (
        !containsQuote(
          item.segmentIds.map((id) => byId.get(id)),
          item.quote,
        )
      ) {
        unmatched++
        continue
      }
      const key = identity(item)
      if (items.has(key)) continue
      let old = previous.get(key)
      const proposal = old?.proposalId && detail.proposals?.find((p) => p.id === old.proposalId)
      if (
        proposal?.guards.meeting?.destination &&
        proposal.status === 'pending' &&
        (old.detail !== item.detail ||
          old.ownerSpeaker !== item.ownerSpeaker ||
          proposal.guards.meeting.speakerName !== byId.get(item.segmentIds[0]).speakerName)
      )
        old = null
      // A repeated summary must not turn an already confirmed action back
      // into a new one. Only the database can supply a prior sync result.
      delete item.linkedRecord
      items.set(key, {
        ...item,
        id: old?.id || randomUUID(),
        proposalId: old?.proposalId || null,
        ...(old?.linkedRecord ? { linkedRecord: old.linkedRecord } : {}),
      })
    }
  }
  if (unmatched) overviews.push(`${unmatched} 项行动无法在所引原文中核实，已从拟议行动排除。`)
  summary.chapters.sort((a, b) => a.startMs - b.startMs)
  summary.overview = overviews.join('\n')
  summary.actionItems = [...items.values()]
  return summary
}

// Revalidate evidence at approval as well as at enqueue. An old quotation must
// not authorize a task after its source was removed or corrected.
export async function checkMeetingEvidence(db, guard) {
  const ids = guard.segmentIds?.length ? guard.segmentIds : [guard.segmentId].filter(Boolean)
  const { rows } = await db.query(
    `SELECT s.id,s.text,s."startMs",sp."displayName" AS speaker
    FROM meeting_segments s JOIN meetings m ON m.id=s."meetingId"
    JOIN meeting_speakers sp ON sp.id=s."speakerId"
    WHERE s."meetingId"=$1 AND s.id=ANY($2::uuid[]) AND m."deletedAt" IS NULL AND m.status<>'cancelled'`,
    [guard.meetingId, ids],
  )
  const refs = ids.map((id) => rows.find((s) => s.id === id))
  check(
    containsQuote(refs, guard.quote) &&
      refs[0].speaker === guard.speakerName &&
      refs[0].startMs === guard.startMs,
    '会议原话、说话人或时间已变化，请重新核对会议记录后生成提案。',
    409,
  )
}
