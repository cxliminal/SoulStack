import { createHash } from 'node:crypto'
import { z } from 'zod'
import { sourceDigest } from './meeting-summary.mjs'
import { check, one, tx } from './db.mjs'
import { manageNotes, noteLimit } from './notes.mjs'
import { noteKey, notePath } from '../shared/note-links.mjs'
import { formatTimestampMs, meetingLocalOnly } from '../shared/meetings.mjs'

const NOTE_START = (id) => `<!-- soulstack:meeting:${id}:start -->`
const NOTE_END = (id) => `<!-- soulstack:meeting:${id}:end -->`

export async function findMeetingNote(db, meetingId) {
  const marker = NOTE_START(meetingId)
  return one(
    db,
    `SELECT id,path,version,"updatedAt"
       FROM note_pages
      WHERE "deletedAt" IS NULL AND markdown LIKE $1
      ORDER BY "updatedAt" DESC
      LIMIT 1`,
    ['%' + marker + '%'],
  )
}

function safeTitle(value) {
  return (
    String(value || '会议')
      .replace(/[\\/:*?"<>|#[\]^]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 168)
      .toWellFormed() || '会议'
  )
}

function summaryLines(summary) {
  if (!summary) return []
  const lines = ['## 智能纪要', '', summary.overview || '']
  const sections = [
    ['主题章节', summary.chapters, (item) => `${item.title}${item.text ? '：' + item.text : ''}`],
    ['核心决策', summary.decisions, (item) => item.title || item.text],
    ['信息同步', summary.information, (item) => item.text],
    ['讨论要点', summary.discussions, (item) => item.topic || item.text],
    [
      '行动项',
      summary.actionItems,
      (item) =>
        `${item.title}${item.ownerSpeaker ? '（负责人：' + item.ownerSpeaker + '）' : ''}${item.dueDate ? '，截止 ' + item.dueDate : ''}${item.detail ? '：' + item.detail : ''}`,
    ],
    ['待确认问题', summary.openQuestions, (item) => item.question || item.text],
  ]
  for (const [title, items, render] of sections) {
    if (!items?.length) continue
    lines.push('', '### ' + title, ...items.map((item) => '- ' + render(item)))
  }
  return lines
}

function transcriptLines(detail) {
  return detail.segments.flatMap((segment) => [
    `- **${formatTimestampMs(segment.startMs)} · ${segment.speakerName}**　${segment.text}`,
  ])
}

function noteBody(detail) {
  const { meeting } = detail
  const options = meeting.speechOptions || {}
  const relationLinks = [`[打开会议](#meetings/${meeting.id})`]
  if (meeting.projectId) relationLinks.push(`[打开项目](#project/${meeting.projectId})`)
  if (meeting.taskId) relationLinks.push(`[打开待办](#task/${meeting.taskId})`)
  const lines = [
    `# ${meeting.title}`,
    '',
    `> 会议自动同步 · ${relationLinks.join(' · ')} · 逐字稿 ${detail.segments.length} 段`,
    '',
    ...(meeting.summary?.sourceDigest && meeting.summary.sourceDigest !== sourceDigest(detail)
      ? ['> 会议记录已校对，以下纪要基于修改前的逐字稿，请回到会议页更新。', '']
      : []),
    ...summaryLines(meeting.summary),
  ]
  if (options.includeTranscriptInNote !== false) {
    const transcript = transcriptLines(detail)
    if (transcript.length) {
      lines.push('', '## 逐字稿', '', transcript.join('\n'))
    }
  }
  // A spoken or pasted marker must never end the managed block.
  return lines.join('\n').replaceAll('<!-- soulstack:meeting:', '&lt;!-- soulstack:meeting:')
}

const fingerprint = (text) => createHash('sha256').update(text).digest('hex')
function managedMarkdown(id, body, current = '') {
  const start = NOTE_START(id)
  const end = NOTE_END(id)
  const from = current.indexOf(start)
  const to = current.indexOf(end, from + start.length)
  let prefix = current
  let suffix = ''
  if (from >= 0 && to >= 0) {
    prefix = current.slice(0, from)
    suffix = current.slice(to + end.length)
    const prior = current.slice(from + start.length, to).replace(/^\n|\n$/g, '')
    const tag = /^<!-- soulstack:meeting:content:([0-9a-f]{64}) -->\n/.exec(prior)
    const content = tag ? prior.slice(tag[0].length) : prior
    // Retain a manually edited block just once, outside the section we own.
    // Legacy notes have no fingerprint. Preserve changed text conservatively.
    if (content !== body && (!tag || fingerprint(content) !== tag[1])) {
      prefix += '> 已保留上次同步后修改的笔记内容。\n\n' + content + '\n\n---\n\n'
    }
  } else if (current) {
    prefix += '\n\n'
  }
  const limit = noteLimit - Buffer.byteLength(prefix + suffix + start + end) - 256
  check(limit > 128, '笔记空间不足，请拆分后再同步。', 413)
  if (Buffer.byteLength(body) > limit) {
    const bytes = Buffer.from(body).subarray(0, limit)
    body = new TextDecoder().decode(bytes, { stream: true }) + '\n\n> 笔记已截短，完整内容请回到会议页查看。'
  }
  return (
    prefix + [start, `<!-- soulstack:meeting:content:${fingerprint(body)} -->`, body, end].join('\n') + suffix
  )
}

function noteTarget(meeting) {
  const options = meeting.speechOptions || {}
  const folder = notePath(options.noteFolder || '会议') || '会议'
  return notePath(folder + '/' + safeTitle(meeting.title)) || folder + '/会议-' + meeting.id.slice(0, 8)
}

export async function syncMeetingNote(db, detail) {
  const { meeting } = detail
  const options = meeting.speechOptions || {}
  if (options.autoNoteSync === false || meeting.deletedAt) return null
  const linked = detail.linkedNote === undefined ? await findMeetingNote(db, meeting.id) : detail.linkedNote
  if (!linked && !meeting.summary && (!detail.segments.length || options.includeTranscriptInNote === false))
    return null
  // Follow a note that its owner moved or renamed. A similarly named meeting
  // or a pre-existing personal note must not receive this transcript.
  const existing = linked
    ? await one(db, 'SELECT id,path,version,markdown,"agentAllowed" FROM note_pages WHERE id=$1 AND "deletedAt" IS NULL', [
        linked.id,
      ])
    : null
  let path = existing?.path || noteTarget(meeting)
  if (
    !existing &&
    (await one(
      db,
      'SELECT 1 FROM note_pages WHERE "pathKey"=$1 AND "deletedAt" IS NULL UNION ALL SELECT 1 FROM note_assets WHERE "pathKey"=$1 LIMIT 1',
      [noteKey(path)],
    ))
  )
    path += ' · ' + meeting.id.slice(0, 8)
  const markdown = managedMarkdown(meeting.id, noteBody(detail), existing?.markdown)
  const hasAudio = meeting.hasAudio ?? (detail.audios ? detail.audios.length > 0 : true)
  const privateNote = meetingLocalOnly(meeting, hasAudio)
  const permission = privateNote ? { agentAllowed: false } : {}
  if (existing?.markdown === markdown && !(privateNote && existing.agentAllowed))
    return { note: existing, path: existing.path, created: false }
  const result = await manageNotes(
    db,
    existing
      ? { op: 'update', id: existing.id, version: existing.version, path: existing.path, markdown, ...permission }
      : { op: 'create', path, markdown, ...permission },
  )
  return { note: result.note, path: result.note.path, created: !existing }
}

async function loadDetail(db, meetingId) {
  check(z.uuid().safeParse(meetingId).success, '会议编号无效。')
  const meeting = await one(db,
    `SELECT m.*, EXISTS (SELECT 1 FROM meeting_audios a WHERE a."meetingId"=m.id) AS "hasAudio"
      FROM meetings m WHERE m.id=$1`, [meetingId])
  check(meeting, '未找到该会议记录。', 404)
  const speakers = (
    await db.query(
      'SELECT id,label,"displayName","personId" FROM meeting_speakers WHERE "meetingId"=$1 ORDER BY ordinal,"createdAt"',
      [meetingId],
    )
  ).rows
  const segments = (
    await db.query(
      `SELECT g.id,g."speakerId",g."startMs",g."endMs",g.text,g."alternativeText",s."displayName" AS "speakerName"
       FROM meeting_segments g JOIN meeting_speakers s ON s.id=g."speakerId"
       WHERE g."meetingId"=$1 ORDER BY g."startMs",g.ordinal,g."createdAt"`,
      [meetingId],
    )
  ).rows
  return { meeting, speakers, segments }
}

export async function syncMeetingTranscriptNote(pool, meetingId) {
  return tx(pool, async (db) => {
    const detail = await loadDetail(db, meetingId)
    const result = await syncMeetingNote(db, detail)
    if (result && detail.meeting.summary?.noteSyncError) {
      await db.query(`UPDATE meetings SET summary=(summary-'noteSyncError') || $2::jsonb WHERE id=$1`, [
        meetingId,
        { noteId: result.note.id, notePath: result.path, noteSyncedAt: new Date().toISOString() },
      ])
    }
    return result
  })
}

// Preserve a valid AI result if a personal note is too large or conflicts.
// The user can retry just the local note write without invoking the model.
export async function syncSummaryNote(db, detail) {
  await db.query('SAVEPOINT sync_summary_note')
  try {
    const note = await syncMeetingNote(db, detail)
    return note ? { noteId: note.note.id, notePath: note.path, noteSyncedAt: new Date().toISOString() } : {}
  } catch (error) {
    await db.query('ROLLBACK TO SAVEPOINT sync_summary_note')
    if (![400, 409, 413].includes(error.status)) throw error
    return { noteSyncError: error.message }
  } finally {
    await db.query('RELEASE SAVEPOINT sync_summary_note')
  }
}
