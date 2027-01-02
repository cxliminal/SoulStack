import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { check, one } from './db.mjs'

export const speechOptions = z.strictObject({
  speakers: z.number().int().min(0).max(16).default(0),
  terms: z.string().max(2400).default(''),
  source: z.enum(['mic', 'system', 'both']).default('mic'),
  localOnly: z.boolean().optional(),
  autoSummary: z.boolean().default(false),
  template: z.enum(['meeting', 'interview', 'lecture', 'brief']).default('meeting'),
  autoTranscribe: z.boolean().default(true),
  webCaption: z.boolean().default(false),
  autoNoteSync: z.boolean().default(true),
  includeTranscriptInNote: z.boolean().default(true),
  noteFolder: z.string().trim().max(200).default('会议'),
}).transform((settings) => ({
  ...settings,
  webCaption: false,
  autoSummary: settings.localOnly === false && settings.autoSummary,
}))

const control = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('mark'),
    time: z.number().int().min(0).max(86400000),
    text: z.string().trim().max(600),
    audioId: z.uuid().nullish(),
  }),
  z.strictObject({ op: z.literal('unmark'), id: z.uuid() }),
  z.strictObject({ op: z.literal('merge'), from: z.uuid(), to: z.uuid() }),
  z.strictObject({
    op: z.literal('split'),
    id: z.uuid(),
    at: z.number().int().positive(),
    text: z.string().min(2).max(4000),
    speakerId: z.uuid(),
  }),
  z.strictObject({
    op: z.literal('replace'),
    from: z.string().trim().min(1).max(80),
    to: z.string().trim().min(1).max(80),
  }),
])

export async function activeMeeting(db, id) {
  check(z.uuid().safeParse(id).success, '会议编号无效。')
  const meeting = await one(db, 'SELECT * FROM meetings WHERE id=$1 AND "deletedAt" IS NULL FOR UPDATE', [id])
  check(meeting, '会议不存在或已移入回收站。', 404)
  return meeting
}

export async function changeTranscript(db, id, body) {
  const parsed = control.safeParse(body)
  check(parsed.success, '请检查会议编辑内容。')
  const action = parsed.data
  const meeting = await activeMeeting(db, id)
  if (action.op === 'mark' || action.op === 'unmark') {
    const markers = meeting.markers
    if (action.op === 'mark') {
      check(markers.length < 500, '单场会议最多可设置 500 个标记。')
      if (action.audioId)
        check(
          await one(db, 'SELECT 1 FROM meeting_audios WHERE "meetingId"=$1 AND id=$2', [id, action.audioId]),
          '标记音频不属于当前会议。',
        )
      markers.push({
        id: randomUUID(),
        time: action.time,
        text: action.text || '重点',
        audioId: action.audioId || null,
      })
      markers.sort((a, b) => a.time - b.time)
    } else {
      const index = markers.findIndex((m) => m.id === action.id)
      check(index >= 0, '标记已不存在。', 404)
      markers.splice(index, 1)
    }
    // Independent of the metadata version used by pause/resume.
    await db.query('UPDATE meetings SET markers=$2,"updatedAt"=now() WHERE id=$1', [
      id,
      JSON.stringify(markers),
    ])
    return { markers }
  }
  if (action.op === 'replace') {
    check(action.from !== action.to, '新旧用词相同。')
    const args = [id, action.from, action.to]
    check(
      !(await one(
        db,
        'SELECT 1 FROM meeting_segments WHERE "meetingId"=$1 AND length(replace(text,$2,$3))>4000 LIMIT 1',
        args,
      )),
      '替换后发言过长，请逐句修改。',
    )
    const result = await db.query(
      'UPDATE meeting_segments SET text=replace(text,$2,$3),edited=true,"updatedAt"=now() WHERE "meetingId"=$1 AND strpos(text,$2)>0',
      args,
    )
    return { count: result.rowCount }
  }
  const speakers = await db.query('SELECT * FROM meeting_speakers WHERE "meetingId"=$1', [id])
  const belongs = (key) => speakers.rows.find((s) => s.id === key)
  if (action.op === 'merge') {
    check(
      action.to !== action.from && belongs(action.from) && belongs(action.to),
      '请选择同一场会议的两位说话人。',
    )
    const result = await db.query(
      'UPDATE meeting_segments SET "speakerId"=$2,edited=true,"updatedAt"=now() WHERE "meetingId"=$1 AND "speakerId"=$3',
      [id, action.to, action.from],
    )
    await db.query('DELETE FROM meeting_speakers WHERE "meetingId"=$1 AND id=$2', [id, action.from])
    return { count: result.rowCount }
  }
  check(belongs(action.speakerId), '说话人不属于本场会议。')
  const row = await one(db, 'SELECT * FROM meeting_segments WHERE "meetingId"=$1 AND id=$2 FOR UPDATE', [
    id,
    action.id,
  ])
  check(row && row.text === action.text, '原发言已变化，请刷新。', 409)
  const left = row.text.slice(0, action.at).trim()
  const right = row.text.slice(action.at).trim()
  check(left && right && !/[\uD800-\uDBFF]$/.test(left), '请把光标放在两句话中间。')
  const ratio = action.at / row.text.length
  const time = Math.round(row.startMs + (row.endMs - row.startMs) * ratio)
  const original = Array.from(row.originalText)
  const cut = Math.round(original.length * ratio)
  await db.query(
    'UPDATE meeting_segments SET text=$2,"originalText"=$3,"endMs"=$4,edited=true,"alternativeText"=\'\',"reviewReason"=\'\',"updatedAt"=now() WHERE id=$1',
    [row.id, left, original.slice(0, cut).join(''), time],
  )
  await db.query(
    `INSERT INTO meeting_segments ("meetingId","audioId","speakerId","startMs","endMs",text,"originalText",language,source,edited,ordinal,"inputChannel")
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,$11)`,
    [
      id,
      row.audioId,
      action.speakerId,
      time,
      row.endMs,
      right,
      original.slice(cut).join('') || right,
      row.language,
      row.source,
      row.ordinal + 1,
      row.inputChannel,
    ],
  )
  return { count: 2 }
}
