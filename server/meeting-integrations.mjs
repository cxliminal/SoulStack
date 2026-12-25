import { check, one, tx } from './db.mjs'
import { manageNotes } from './notes.mjs'
import { noteKey, notePath } from '../shared/note-links.mjs'
import { formatTimestampMs } from '../shared/meetings.mjs'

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
      .slice(0, 180) || '会议'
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

function noteBlock(detail) {
  const { meeting } = detail
  const options = meeting.speechOptions || {}
  const relationLinks = [`[打开会议](#meetings/${meeting.id})`]
  if (meeting.projectId) relationLinks.push(`[打开项目](#project/${meeting.projectId})`)
  if (meeting.taskId) relationLinks.push(`[打开待办](#task/${meeting.taskId})`)
  const lines = [
    NOTE_START(meeting.id),
    `# ${meeting.title}`,
    '',
    `> 会议自动同步 · ${relationLinks.join(' · ')} · 逐字稿 ${detail.segments.length} 段`,
    '',
    ...summaryLines(meeting.summary),
  ]
  if (options.includeTranscriptInNote !== false) {
    const transcript = transcriptLines(detail)
    if (transcript.length) {
      // Notes are capped at 1 MB.  Bound the rendered transcript by characters
      // so Chinese text and long ASR segments cannot make the sync fail.
      const transcriptText = transcript.join('\n')
      const maxTranscriptChars = 280_000
      const clipped = transcriptText.length > maxTranscriptChars
      lines.push('', '## 逐字稿', '', transcriptText.slice(0, maxTranscriptChars))
      if (clipped) lines.push('', '> 逐字稿较长，完整内容请回到会议页查看。')
    }
  }
  lines.push('', NOTE_END(meeting.id))
  return lines.join('\n')
}

function noteTarget(meeting) {
  const options = meeting.speechOptions || {}
  const folder = notePath(options.noteFolder || '会议') || '会议'
  return notePath(folder + '/' + safeTitle(meeting.title)) || '会议/' + safeTitle(meeting.title)
}

export async function syncMeetingNote(db, detail) {
  const { meeting } = detail
  const options = meeting.speechOptions || {}
  if (options.autoNoteSync === false) return null
  const path = noteTarget(meeting)
  const existing = await one(
    db,
    'SELECT id,path,version,markdown,"agentAllowed" FROM note_pages WHERE "pathKey"=$1 AND "deletedAt" IS NULL',
    [noteKey(path)],
  )
  const block = noteBlock(detail)
  const start = NOTE_START(meeting.id)
  const end = NOTE_END(meeting.id)
  const markdown = existing
    ? existing.markdown.includes(start)
      ? existing.markdown.replace(new RegExp(`${start}[\\s\\S]*?${end}`), block)
      : existing.markdown.trimEnd() + '\n\n' + block
    : block
  const result = await manageNotes(
    db,
    existing
      ? { op: 'update', id: existing.id, version: existing.version, path: existing.path, markdown }
      : { op: 'create', path, markdown },
  )
  return { note: result.note, path: result.note.path, created: !existing }
}

async function loadDetail(db, meetingId) {
  const meeting = await one(db, 'SELECT * FROM meetings WHERE id=$1', [meetingId])
  check(meeting, '未找到该会议记录。', 404)
  const speakers = (
    await db.query('SELECT id,label,"displayName" FROM meeting_speakers WHERE "meetingId"=$1', [meetingId])
  ).rows
  const segments = (
    await db.query(
      `SELECT g.id,g."startMs",g."endMs",g.text,s."displayName" AS "speakerName"
       FROM meeting_segments g JOIN meeting_speakers s ON s.id=g."speakerId"
       WHERE g."meetingId"=$1 ORDER BY g."startMs",g.ordinal,g."createdAt"`,
      [meetingId],
    )
  ).rows
  return { meeting, speakers, segments }
}

export async function syncMeetingTranscriptNote(pool, meetingId) {
  return tx(pool, async (db) => syncMeetingNote(db, await loadDetail(db, meetingId)))
}
