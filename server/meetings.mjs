import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import { z } from 'zod'
import { afterCommit, check, local, one, tx, zone } from './db.mjs'
import { list, validate } from './store.mjs'
import { createThread, getThread } from './threads.mjs'
import { summarizeMeeting } from './codex.mjs'
import { containsQuote, sourceDigest, summarizeTranscript } from './meeting-summary.mjs'
import { removeAudioFile } from './meeting-audio.mjs'
import {
  formatTimestampMs,
  MEETING_LANGUAGES,
  MEETING_STATUSES,
  parseTranscriptText,
  speakerLabelFor,
} from '../shared/meetings.mjs'

const uuid = z.uuid()

const createMeetingSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  language: z.enum(MEETING_LANGUAGES).default('zh-en'),
  status: z.enum(['recording', 'completed']).default('recording'),
  consentConfirmed: z.boolean().default(false),
  notes: z.string().trim().max(4000).default(''),
  taskId: uuid.nullable().optional(),
})

const updateMeetingSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  language: z.enum(MEETING_LANGUAGES).optional(),
  status: z.enum(MEETING_STATUSES).optional(),
  notes: z.string().trim().max(4000).optional(),
  durationSeconds: z.number().int().min(0).max(86_400).optional(),
  taskId: uuid.nullable().optional(),
})

const manageMeetingSchema = z.strictObject({
  op: z.enum(['create', 'update', 'delete', 'restore', 'purge']),
  id: uuid.optional(),
  version: z.number().int().positive().optional(),
  confirm: uuid.optional(),
  changes: z.record(z.string(), z.any()).optional(),
})

const speakerOpSchema = z.strictObject({
  op: z.enum(['create', 'update']),
  id: uuid.optional(),
  displayName: z.string().trim().min(1).max(60).optional(),
  personId: uuid.nullable().optional(),
})

const segmentOpSchema = z.strictObject({
  op: z.enum(['append', 'import', 'update', 'delete']),
  id: uuid.optional(),
  speakerId: uuid.optional(),
  startMs: z.number().int().min(0).max(86_400_000).optional(),
  endMs: z.number().int().min(0).max(86_400_000).optional(),
  text: z.string().trim().min(1).max(4000).optional(),
  rawText: z.string().trim().min(1).max(200_000).optional(),
  language: z.enum(MEETING_LANGUAGES).optional(),
  source: z.enum(['live', 'import', 'manual', 'asr']).optional(),
})

const enqueueSchema = z.strictObject({
  itemIds: z.array(z.string().min(1)).min(1).max(500),
})

export async function meetingsList(db) {
  const { rows } = await db.query(
    `SELECT m.id, m.title, m.status, m.language, m."consentConfirmed", m."startedAt", m."endedAt",
       m."durationSeconds", m.notes, m.summary, m."threadId", m."taskId", t.title AS "taskTitle", t."projectId",
       m.version, m."createdAt", m."updatedAt", m."deletedAt",
       (SELECT count(*)::int FROM meeting_audios a WHERE a."meetingId"=m.id) AS "audioCount",
       (SELECT count(*)::int FROM meeting_speakers s WHERE s."meetingId"=m.id) AS "speakerCount",
       (SELECT count(*)::int FROM meeting_segments g WHERE g."meetingId"=m.id) AS "segmentCount",
       COALESCE((SELECT json_agg(json_build_object('id',s.id,'label',s.label,'displayName',s."displayName",'personId',s."personId") ORDER BY s.ordinal)
         FROM meeting_speakers s WHERE s."meetingId"=m.id), '[]') AS speakers
     FROM meetings m
     LEFT JOIN tasks t ON t.id = m."taskId" AND t."deletedAt" IS NULL
     ORDER BY m."deletedAt" NULLS FIRST, m."startedAt" DESC, m.id`,
  )
  return rows
}

export async function meetingDetail(db, id) {
  check(uuid.safeParse(id).success, '会议编号无效。')
  const meeting = await one(db, 'SELECT * FROM meetings WHERE id=$1', [id])
  check(meeting, '未找到该会议记录。', 404)
  const { rows: audios } = await db.query(
    `SELECT id, "meetingId", "originalName", "mimeType", "sizeBytes"::bigint::double precision AS "sizeBytes",
       "durationSeconds", "captureId", "offsetMs", sha256, "createdAt"
     FROM meeting_audios WHERE "meetingId"=$1 ORDER BY "createdAt" ASC`,
    [id],
  )
  const { rows: speakers } = await db.query(
    `SELECT s.*, p.title AS "personName"
     FROM meeting_speakers s LEFT JOIN people p ON p.id=s."personId" AND p."deletedAt" IS NULL
     WHERE s."meetingId"=$1 ORDER BY s.ordinal ASC, s."createdAt" ASC`,
    [id],
  )
  const { rows: segments } = await db.query(
    `SELECT g.*, s.label AS "speakerLabel", s."displayName" AS "speakerName", s."personId"
     FROM meeting_segments g JOIN meeting_speakers s ON s.id=g."speakerId"
     WHERE g."meetingId"=$1 ORDER BY g."startMs" ASC, g.ordinal ASC, g."createdAt" ASC`,
    [id],
  )
  const { rows: proposals } = await db.query(
    `SELECT * FROM proposals
     WHERE guards->'meeting'->>'meetingId' = $1
     ORDER BY "createdAt" DESC, ordinal ASC`,
    [id],
  )
  const linkedTask = meeting.taskId
    ? await one(db, `SELECT id, title, status, "projectId" FROM tasks WHERE id=$1 AND "deletedAt" IS NULL`, [
        meeting.taskId,
      ])
    : null
  return { meeting, linkedTask, audios, speakers, segments, proposals }
}

export async function manageMeeting(db, body, now = local()) {
  const parsed = manageMeetingSchema.safeParse(body)
  check(parsed.success, '请检查会议操作参数。')
  const { op, id, version, confirm, changes = {} } = parsed.data
  const nowDate = now instanceof Date ? now : now.toJSDate()

  const before = op === 'create' ? null : await one(db, 'SELECT * FROM meetings WHERE id=$1 FOR UPDATE', [id])
  if (op !== 'create') {
    check(before, '会议记录不存在。', 404)
    check(before.version === version, '会议记录已变化，请刷新后再操作。', 409)
    check(
      Boolean(before.deletedAt) === ['restore', 'purge'].includes(op),
      '会议状态已变化，请刷新后重试。',
      409,
    )
  }

  let after = null
  let purgeKeys = []
  if (op === 'create') {
    const valid = createMeetingSchema.safeParse(changes)
    check(valid.success, '请填写会议标题并确认录制设置。')
    const data = valid.data
    if (data.status === 'recording') {
      check(data.consentConfirmed, '开启会议录音前，请先确认当前为有权录制的场合。')
    }
    const taskId = data.taskId ?? null
    if (taskId) {
      const taskRow = await one(db, 'SELECT id FROM tasks WHERE id=$1 AND "deletedAt" IS NULL', [taskId])
      check(taskRow, '关联的待办不存在或已在回收站中。', 404)
    }
    after = await one(
      db,
      `INSERT INTO meetings(title, status, language, "consentConfirmed", notes, "taskId", "startedAt", "endedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        data.title,
        data.status,
        data.language,
        data.consentConfirmed,
        data.notes,
        taskId,
        nowDate,
        data.status === 'completed' ? nowDate : null,
      ],
    )
    // Seed default neutral speakers (never auto-bound to real people!)
    for (const i of [0, 1]) {
      const label = speakerLabelFor(i)
      await db.query(
        `INSERT INTO meeting_speakers("meetingId", label, "displayName", ordinal) VALUES ($1,$2,$2,$3)`,
        [after.id, label, i],
      )
    }
  } else if (op === 'update') {
    const valid = updateMeetingSchema.safeParse(changes)
    check(valid.success, '请检查修改后的会议内容。')
    const data = valid.data
    const nextTaskId = data.taskId === undefined ? before.taskId : data.taskId
    if (nextTaskId && nextTaskId !== before.taskId) {
      const taskRow = await one(db, 'SELECT id FROM tasks WHERE id=$1 AND "deletedAt" IS NULL', [nextTaskId])
      check(taskRow, '关联的待办不存在或已在回收站中。', 404)
    }
    const nextStatus = data.status ?? before.status
    if (['recording', 'paused'].includes(nextStatus))
      check(before.consentConfirmed, '请先确认已获授权且有权录制本次会议。')
    const endedAt =
      ['completed', 'cancelled'].includes(nextStatus) && !before.endedAt
        ? nowDate
        : nextStatus === 'recording'
          ? null
          : before.endedAt
    after = await one(
      db,
      `UPDATE meetings
       SET title=$2, language=$3, status=$4, notes=$5, "durationSeconds"=$6, "endedAt"=$7, "taskId"=$8,
           version=version+1, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [
        id,
        data.title ?? before.title,
        data.language ?? before.language,
        nextStatus,
        data.notes ?? before.notes,
        data.durationSeconds ?? before.durationSeconds,
        endedAt,
        nextTaskId,
      ],
    )
  } else if (op === 'delete') {
    after = await one(
      db,
      `UPDATE meetings SET "deletedAt"=now(), version=version+1, "updatedAt"=now() WHERE id=$1 RETURNING *`,
      [id],
    )
  } else if (op === 'restore') {
    after = await one(
      db,
      `UPDATE meetings SET "deletedAt"=NULL, version=version+1, "updatedAt"=now() WHERE id=$1 RETURNING *`,
      [id],
    )
  } else if (op === 'purge') {
    check(confirm === id, '请单独确认永久删除该会议及其本机录音。')
    const { rows } = await db.query('SELECT "storageKey" FROM meeting_audios WHERE "meetingId"=$1', [id])
    purgeKeys = rows.map((r) => r.storageKey)
    await db.query('DELETE FROM meetings WHERE id=$1', [id])
  }

  const receipt = await one(
    db,
    `INSERT INTO receipts(actor,kind,op,"targetId",title,before,after)
     VALUES ('manual','meeting',$1,$2,$3,$4,$5)
     RETURNING id,actor,kind,op,"targetId",title,"proposalId","createdAt"`,
    [op, (after || before).id, (after || before).title, before, after],
  )
  for (const key of purgeKeys) afterCommit(db, () => removeAudioFile(key))
  return { meeting: after, receipt }
}

const captureOptions = z.object({
  captureId: z.uuid(),
  offsetMs: z.coerce.number().int().min(0).max(86_400_000),
  status: z.enum(['paused','completed']),
})

export async function attachMeetingAudio(db, meetingId, audioMeta, options={}) {
  check(uuid.safeParse(meetingId).success, '会议编号无效。')
  const meeting = await one(db, 'SELECT * FROM meetings WHERE id=$1 AND "deletedAt" IS NULL FOR UPDATE', [
    meetingId,
  ])
  check(meeting, '会议不存在或已在回收站。', 404)
  let capture=null
  if (options.captureId!==undefined) {
    check(meeting.consentConfirmed,'需要先确认会议录音授权。')
    const parsed=captureOptions.safeParse(options)
    check(parsed.success,'录音编号或时间范围无效。')
    capture=parsed.data
    const previous=await one(db,'SELECT * FROM meeting_audios WHERE "meetingId"=$1 AND "captureId"=$2',[meetingId,capture.captureId])
    if (previous) {
      check(previous.sha256===audioMeta.sha256 && previous.offsetMs===capture.offsetMs,'同一录音编号已保存了其他内容。',409)
      // Only the new upload is redundant. Preserve the original after a lost response.
      afterCommit(db,()=>removeAudioFile(audioMeta.storageKey))
      return previous
    }
  }
  const saved = await one(
    db,
    `INSERT INTO meeting_audios(id,"meetingId","storageKey","originalName","mimeType","sizeBytes","durationSeconds",sha256,"captureId","offsetMs")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [
      audioMeta.id,
      meetingId,
      audioMeta.storageKey,
      audioMeta.originalName,
      audioMeta.mimeType,
      audioMeta.sizeBytes,
      audioMeta.durationSeconds || 0,
      audioMeta.sha256,
      capture?.captureId ?? null,
      capture?.offsetMs ?? 0,
    ],
  )
  const endSeconds=Math.ceil((capture?.offsetMs||0)/1000)+(audioMeta.durationSeconds||0)
  if(capture && ['recording','paused'].includes(meeting.status)){
    // Store both the captured audio and the state transition in this transaction.
    await manageMeeting(db,{op:'update',id:meetingId,version:meeting.version,changes:{
      durationSeconds:Math.min(86400,Math.max(endSeconds,meeting.durationSeconds)),
      status:capture.status,
    }})
  } else {
    await db.query(
      `UPDATE meetings SET "durationSeconds"=GREATEST("durationSeconds", $2), version=version+1, "updatedAt"=now()
        WHERE id=$1`,
      [meetingId,endSeconds],
    )
  }
  return saved
}

export async function getMeetingAudio(db, meetingId, audioId) {
  check(uuid.safeParse(meetingId).success && uuid.safeParse(audioId).success, '音频编号无效。')
  const row = await one(
    db,
    'SELECT a.* FROM meeting_audios a JOIN meetings m ON m.id=a."meetingId" WHERE a."meetingId"=$1 AND a.id=$2',
    [meetingId, audioId],
  )
  check(row, '未找到该会议音频。', 404)
  return row
}

export async function manageMeetingSpeaker(db, meetingId, body) {
  check(uuid.safeParse(meetingId).success, '会议编号无效。')
  const parsed = speakerOpSchema.safeParse(body)
  check(parsed.success, '请检查说话人信息。')
  const meeting = await one(db, 'SELECT id FROM meetings WHERE id=$1 AND "deletedAt" IS NULL', [meetingId])
  check(meeting, '会议不存在或已在回收站。', 404)

  const { op, id, displayName, personId } = parsed.data
  if (personId) {
    const person = await one(db, 'SELECT id FROM people WHERE id=$1 AND "deletedAt" IS NULL', [personId])
    check(person, '所选联系人不存在或已在回收站。', 404)
  }

  if (op === 'create') {
    const countRow = await one(db, 'SELECT count(*)::int AS n FROM meeting_speakers WHERE "meetingId"=$1', [
      meetingId,
    ])
    let idx = countRow.n
    let label = speakerLabelFor(idx)
    while (
      await one(db, 'SELECT id FROM meeting_speakers WHERE "meetingId"=$1 AND label=$2', [meetingId, label])
    ) {
      idx++
      label = speakerLabelFor(idx)
    }
    const created = await one(
      db,
      `INSERT INTO meeting_speakers("meetingId", label, "displayName", "personId", ordinal)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [meetingId, label, displayName || label, personId || null, idx],
    )
    return created
  }

  check(id, '请指定要更新的说话人。')
  const existing = await one(db, 'SELECT * FROM meeting_speakers WHERE id=$1 AND "meetingId"=$2 FOR UPDATE', [
    id,
    meetingId,
  ])
  check(existing, '未找到该说话人。', 404)
  return one(
    db,
    `UPDATE meeting_speakers
     SET "displayName"=$2, "personId"=$3, "updatedAt"=now()
     WHERE id=$1 RETURNING *`,
    [id, displayName ?? existing.displayName, personId === undefined ? existing.personId : personId],
  )
}

export async function manageMeetingSegment(db, meetingId, body) {
  check(uuid.safeParse(meetingId).success, '会议编号无效。')
  const parsed = segmentOpSchema.safeParse(body)
  check(parsed.success, '请检查发言转写内容。')
  const meeting = await one(db, 'SELECT * FROM meetings WHERE id=$1 AND "deletedAt" IS NULL FOR UPDATE', [
    meetingId,
  ])
  check(meeting, '会议不存在或已在回收站。', 404)

  const { op, id, speakerId, startMs, endMs, text, rawText, language, source } = parsed.data

  if (op === 'append') {
    check(text, '发言内容不能为空。')
    let resolvedSpeakerId = speakerId
    if (!resolvedSpeakerId) {
      const first = await one(
        db,
        'SELECT id FROM meeting_speakers WHERE "meetingId"=$1 ORDER BY ordinal ASC LIMIT 1',
        [meetingId],
      )
      resolvedSpeakerId = first?.id
    }
    check(resolvedSpeakerId, '请先选择说话人。')
    const spk = await one(db, 'SELECT id FROM meeting_speakers WHERE id=$1 AND "meetingId"=$2', [
      resolvedSpeakerId,
      meetingId,
    ])
    check(spk, '所选说话人不属于当前会议。')
    const start = startMs ?? 0
    const end = Math.max(start, endMs ?? start)
    const ord = await one(
      db,
      'SELECT COALESCE(MAX(ordinal), -1) + 1 AS next FROM meeting_segments WHERE "meetingId"=$1',
      [meetingId],
    )
    const saved = await one(
      db,
      `INSERT INTO meeting_segments("meetingId","speakerId","startMs","endMs",text,"originalText",language,source,ordinal)
       VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8) RETURNING *`,
      [
        meetingId,
        resolvedSpeakerId,
        start,
        end,
        text,
        language || meeting.language,
        source || 'live',
        ord.next,
      ],
    )
    const endSec = Math.ceil(end / 1000)
    if (endSec > meeting.durationSeconds) {
      await db.query('UPDATE meetings SET "durationSeconds"=$2, "updatedAt"=now() WHERE id=$1', [
        meetingId,
        endSec,
      ])
    }
    return saved
  }

  if (op === 'import') {
    check(rawText, '请粘贴需要导入的会议逐字稿。')
    const entries = parseTranscriptText(rawText).flatMap((entry) => {
      const parts = []
      let text = entry.text
      while (text.length > 4000) {
        const end = /[\uD800-\uDBFF]/u.test(text[3999]) ? 3999 : 4000
        if (text.slice(0, end).trim()) parts.push({ ...entry, text: text.slice(0, end) })
        text = text.slice(end)
      }
      if (text.trim()) parts.push({ ...entry, text })
      return parts
    })
    check(entries.length > 0, '未能识别出有效发言行，请检查格式。')
    const { rows: existingSpeakers } = await db.query(
      'SELECT * FROM meeting_speakers WHERE "meetingId"=$1 ORDER BY ordinal ASC',
      [meetingId],
    )
    const speakerByName = new Map()
    for (const s of existingSpeakers) {
      speakerByName.set(s.label.toLowerCase(), s)
      speakerByName.set(s.displayName.toLowerCase(), s)
    }
    let nextSpkOrd = existingSpeakers.length
    const ordRow = await one(
      db,
      'SELECT COALESCE(MAX(ordinal), -1) + 1 AS next FROM meeting_segments WHERE "meetingId"=$1',
      [meetingId],
    )
    let nextSegOrd = ordRow.next
    let maxEndMs = 0
    const inserted = []

    for (const entry of entries) {
      const key = entry.speaker.toLowerCase()
      let spk = speakerByName.get(key)
      if (!spk) {
        const label = entry.speaker.slice(0, 40)
        spk = await one(
          db,
          `INSERT INTO meeting_speakers("meetingId", label, "displayName", ordinal)
           VALUES ($1,$2,$2,$3)
           ON CONFLICT ("meetingId", label) DO UPDATE SET "updatedAt"=now()
           RETURNING *`,
          [meetingId, label, nextSpkOrd++],
        )
        speakerByName.set(key, spk)
      }
      const seg = await one(
        db,
        `INSERT INTO meeting_segments("meetingId","speakerId","startMs","endMs",text,"originalText",language,source,ordinal)
         VALUES ($1,$2,$3,$4,$5,$5,$6,'import',$7) RETURNING *`,
        [meetingId, spk.id, entry.startMs, entry.endMs, entry.text, meeting.language, nextSegOrd++],
      )
      inserted.push(seg)
      if (entry.endMs > maxEndMs) maxEndMs = entry.endMs
    }
    const maxSec = Math.ceil(maxEndMs / 1000)
    await db.query(
      `UPDATE meetings SET "durationSeconds"=GREATEST("durationSeconds", $2), version=version+1, "updatedAt"=now() WHERE id=$1`,
      [meetingId, maxSec],
    )
    return { imported: inserted.length, segments: inserted }
  }

  if (op === 'update') {
    check(id, '请指定要编辑的发言条目。')
    const existing = await one(
      db,
      'SELECT * FROM meeting_segments WHERE id=$1 AND "meetingId"=$2 FOR UPDATE',
      [id, meetingId],
    )
    check(existing, '未找到该条发言。', 404)
    if (speakerId) {
      const spk = await one(db, 'SELECT id FROM meeting_speakers WHERE id=$1 AND "meetingId"=$2', [
        speakerId,
        meetingId,
      ])
      check(spk, '所选说话人不属于当前会议。')
    }
    const nextStart = startMs ?? existing.startMs
    const nextEnd = Math.max(nextStart, endMs ?? existing.endMs)
    const nextText = text ?? existing.text
    const edited = existing.edited || nextText !== existing.originalText
    if (nextEnd > meeting.durationSeconds * 1000) {
      await db.query('UPDATE meetings SET "durationSeconds"=$2,"updatedAt"=now() WHERE id=$1', [
        meetingId,
        Math.ceil(nextEnd / 1000),
      ])
    }
    return one(
      db,
      `UPDATE meeting_segments
       SET "speakerId"=$2, "startMs"=$3, "endMs"=$4, text=$5, edited=$6, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [id, speakerId ?? existing.speakerId, nextStart, nextEnd, nextText, edited],
    )
  }

  check(id, '请指定要删除的发言条目。')
  await db.query('DELETE FROM meeting_segments WHERE id=$1 AND "meetingId"=$2', [id, meetingId])
  return { deleted: id }
}

export async function generateMeetingSummary(
  pool,
  meetingId,
  { model = summarizeMeeting, resolveSelection = null, now = local() } = {},
) {
  check(uuid.safeParse(meetingId).success, '会议编号无效。')
  const dt = now instanceof Date ? DateTime.fromJSDate(now, { zone }) : now.setZone(zone)
  const detail = await tx(pool, (db) => meetingDetail(db, meetingId), false)
  check(!detail.meeting.deletedAt, '会议已在回收站，请先恢复后再生成总结。', 409)
  check(detail.segments.length > 0, '还没有会议转写内容，请先录音或导入逐字稿。')

  const selection = resolveSelection
    ? await resolveSelection()
    : { provider: 'codex', model: null, effort: 'low' }

  const summary = await summarizeTranscript(detail, model, selection, dt, zone)
  return tx(pool, async (db) => {
    const before = await one(db, 'SELECT * FROM meetings WHERE id=$1 FOR UPDATE', [meetingId])
    check(
      before &&
        !before.deletedAt &&
        before.version === detail.meeting.version &&
        sourceDigest(await meetingDetail(db, meetingId)) === summary.sourceDigest,
      '生成期间会议已变化，请核对最新逐字稿后重新生成。',
      409,
    )
    const after = await one(
      db,
      `UPDATE meetings SET summary=$2, version=version+1, "updatedAt"=now() WHERE id=$1 RETURNING *`,
      [meetingId, summary],
    )
    await db.query(
      `INSERT INTO receipts(actor,kind,op,"targetId",title,before,after)
       VALUES ('ai','meeting','update',$1,$2,$3,$4)`,
      [meetingId, after.title, before, after],
    )
    return after
  })
}

const equalTitle = (a, b) => a.replace(/^(去|要|记得)|\s+/g, '') === b.replace(/^(去|要|记得)|\s+/g, '')

export async function enqueueMeetingProposals(db, meetingId, body) {
  check(uuid.safeParse(meetingId).success, '会议编号无效。')
  const parsed = enqueueSchema.safeParse(body)
  check(parsed.success, '请选择要加入待审批清单的会议事项。')

  const detail = await meetingDetail(db, meetingId)
  const { meeting, segments } = detail
  check(!meeting.deletedAt, '会议已在回收站，请先恢复。', 409)
  const summary = meeting.summary
  check(
    !summary?.sourceDigest || summary.sourceDigest === sourceDigest(detail),
    '逐字稿或会议资料已变化，请重新生成总结。',
    409,
  )
  check(summary?.actionItems?.length, '当前会议总结里没有可转提案的事项。')

  const segById = new Map(segments.map((s) => [s.id, s]))
  const wanted = [...new Set(parsed.data.itemIds)]
    .map((itemId) => summary.actionItems.find((item) => item.id === itemId))
    .filter((item) => item && !item.proposalId)
  check(wanted.length > 0, '所选事项已加入待审批清单或不存在。')

  let thread = meeting.threadId ? await getThread(db, meeting.threadId) : null
  if (!thread) {
    thread = await createThread(db, { title: `[会议] ${meeting.title}`.slice(0, 80) })
    await db.query('UPDATE meetings SET "threadId"=$2, "updatedAt"=now() WHERE id=$1', [meetingId, thread.id])
  }

  const turnText =
    `[会议「${meeting.title}」转待审批]\n` + wanted.map((w) => `- ${w.title}：${w.quote}`).join('\n')
  const turn = await one(
    db,
    `INSERT INTO conversations("threadId", text, summary, status) VALUES ($1,$2,$3,'ready') RETURNING id`,
    [
      thread.id,
      turnText,
      `从会议「${meeting.title}」提取了 ${wanted.length} 项待审批提案，请逐项核对或批量批准。`,
    ],
  )

  const existingTasks = (await list(db, 'task')).filter((t) => !t.deletedAt && t.status === 'active')
  const createdProposals = []

  for (const [i, item] of wanted.entries()) {
    const references = (item.segmentIds || []).map((sid) => segById.get(sid))
    check(containsQuote(references, item.quote), '无法在当前发言中核对引文，请重新生成总结。', 409)
    const firstSeg = references[0]
    const ts = firstSeg ? formatTimestampMs(firstSeg.startMs) : '00:00'
    const speakerName = firstSeg?.speakerName || item.ownerSpeaker || '说话人'
    const evidence = `[会议「${meeting.title}」 ${ts} ${speakerName}] ${item.quote}`

    const isoDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : null)
    const planDate = isoDate(item.planDate)
    const dueDate = isoDate(item.dueDate)

    // Map meeting action item to valid Soul Stack proposal changes
    let kind = item.kind
    let changes = {}
    if (kind === 'task') {
      changes = validate('task', {
        title: item.title,
        description: item.detail || '',
        ...(planDate ? { planDate } : {}),
        ...(dueDate ? { dueDate } : {}),
      })
    } else if (kind === 'project') {
      changes = validate('project', {
        title: item.title,
        goal: item.detail || '',
        ...(dueDate ? { dueDate } : {}),
      })
    } else if (kind === 'learningPlan') {
      changes = validate('learningPlan', {
        title: item.title,
        goal: item.detail || '',
        ...(dueDate ? { targetDate: dueDate } : {}),
      })
    } else if (kind === 'person') {
      changes = validate('person', {
        title: item.title,
        description: item.detail || '',
      })
    } else {
      // relation requires two explicit person endpoints; fall back safely to a task reminding to link relation
      kind = 'task'
      changes = validate('task', {
        title: `录入人脉关系：${item.title}`,
        description: item.detail || item.quote,
      })
    }

    const duplicates =
      kind === 'task'
        ? existingTasks
            .filter((t) => equalTitle(t.title, changes.title) && !t.remindAt)
            .map((t) => ({ id: t.id, title: t.title, version: t.version, kind: 'task' }))
        : []

    const guards = {
      duplicates,
      project: null,
      meeting: {
        meetingId: meeting.id,
        meetingTitle: meeting.title,
        segmentId: firstSeg?.id || null,
        segmentIds: item.segmentIds || [],
        startMs: firstSeg?.startMs ?? 0,
        speakerName,
        quote: item.quote,
      },
    }

    const proposalId = randomUUID()
    const inserted = await one(
      db,
      `INSERT INTO proposals(id,"conversationId",kind,op,"targetId",before,changes,evidence,"dependsOn",guards,ordinal)
       VALUES ($1,$2,$3,'create',NULL,NULL,$4,$5,NULL,$6,$7) RETURNING *`,
      [proposalId, turn.id, kind, changes, evidence, guards, i],
    )
    item.proposalId = proposalId
    createdProposals.push(inserted)
  }

  await db.query(`UPDATE meetings SET summary=$2, version=version+1, "updatedAt"=now() WHERE id=$1`, [
    meetingId,
    summary,
  ])

  return { threadId: thread.id, conversationId: turn.id, proposals: createdProposals }
}
