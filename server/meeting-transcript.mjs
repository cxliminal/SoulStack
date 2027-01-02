import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { check, one, tx } from './db.mjs'
import { audioPathFor } from './meeting-audio.mjs'
import { getMeetingAudio, manageMeetingSpeaker, meetingDetail } from './meetings.mjs'
import { mediaTools } from './media/tools.mjs'
import { speechStatus } from './speech-models.mjs'
import { createSpeechWorker } from './speech-runtime.mjs'
import { MEETING_LANGUAGES, meetingLocalOnly } from '../shared/meetings.mjs'

import { activeMeeting, speechOptions } from './meeting-controls.mjs'
import { syncMeetingTranscriptNote } from './meeting-integrations.mjs'

const action = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('start'),
    language: z.enum(MEETING_LANGUAGES).optional(),
    options: speechOptions.optional(),
  }),
  z.strictObject({ op: z.literal('apply'), runId: z.uuid(), restoreRemoved: z.boolean().optional() }),
  ...['discard', 'cancel'].map((op) => z.strictObject({ op: z.literal(op), runId: z.uuid() })),
])

async function saveState(db, audio, state) {
  const { draft: _draft, ...metadata } = state
  await db.query('UPDATE meeting_audios SET transcription=$2 WHERE id=$1', [audio.id, state])
  return metadata
}

// Reruns replace only this take's uncorrected machine output. Edits, pasted
// transcripts, other tracks and manually linked people are not disposable.
export async function applyTranscript(db, meeting, audio, state, manual = false, restoreRemoved = false) {
  const { draft, ...metadata } = state
  check(draft?.length, '录音中未检测到清晰发言，请检查输入设备或选择其他录音。', 422)
  const rows = (
    await db.query('SELECT * FROM meeting_segments WHERE "meetingId"=$1 ORDER BY ordinal', [meeting.id])
  ).rows
  const target = rows.filter((r) => r.audioId === audio.id)
  const linked = await db.query(
    `SELECT id FROM meeting_speakers WHERE "meetingId"=$1 AND ("personId" IS NOT NULL OR ("displayName"<>label AND "displayName"<>'待核对声源'))`,
    [meeting.id],
  )
  const mapped = new Set(linked.rows.map((s) => s.id))
  const edited = target.filter((r) => r.edited || r.source !== 'asr' || mapped.has(r.speakerId))
  const protectedIds = new Set(edited.map((s) => s.id))
  const removable = target.filter((s) => !protectedIds.has(s.id))
  const existing = rows.filter(
    (s) =>
      !s.audioId &&
      s.source === 'live' &&
      s.startMs >= (audio.offsetMs || 0) &&
      s.startMs < (audio.offsetMs || 0) + state.durationMs,
  )
  const removed = audio.removedSpans || []
  if (
    !manual &&
    (target.length || removed.length || existing.length || (!audio.captureId && rows.some((r) => !r.audioId)))
  ) {
    return saveState(db, audio, {
      ...state,
      status: 'review',
      protected: edited.length,
      previous: removable.length,
      hasLive: existing.length > 0,
    })
  }
  if (manual && audio.captureId) {
    for (const row of existing) {
      if (row.edited) edited.push(row)
      else removable.push(row)
    }
  }
  const keep = [...edited, ...(restoreRemoved ? [] : removed)].sort((a, b) => a.startMs - b.startMs)
  // An edit to local speech must not erase the remote person talking
  // over it. A legacy mono edit protects both sides at that time.
  const lanes = new Map()
  const additions = draft.filter((s) => {
    const key = s.inputChannel || 'mix'
    if (!lanes.has(key))
      lanes.set(key, {
        i: 0,
        list: keep.filter((k) => !s.inputChannel || !k.inputChannel || s.inputChannel === k.inputChannel),
      })
    const lane = lanes.get(key)
    while (lane.i < lane.list.length && lane.list[lane.i].endMs <= s.startMs) lane.i++
    return !lane.list[lane.i] || lane.list[lane.i].startMs >= s.endMs
  })
  check(additions.length, '新稿与已校对或已移除的时段完全重合，原稿未改动。', 409)
  if (restoreRemoved)
    await db.query('UPDATE meeting_audios SET "removedSpans"=$2 WHERE id=$1', [audio.id, '[]'])
  if (removable.length)
    await db.query('DELETE FROM meeting_segments WHERE "meetingId"=$1 AND id=ANY($2::uuid[])', [
      meeting.id,
      removable.map((s) => s.id),
    ])
  const empty = (
    await db.query(
      `SELECT * FROM meeting_speakers s WHERE "meetingId"=$1 AND s."personId" IS NULL AND s.label=s."displayName"
     AND NOT EXISTS (SELECT 1 FROM meeting_segments g WHERE g."speakerId"=s.id)
     ORDER BY s.ordinal`,
      [meeting.id],
    )
  ).rows
  const actors = new Map()
  // A neutral speaker might already own a corrected line. Preserve a
  // unique, unambiguous match by time instead of creating a duplicate.
  const anchors = new Map()
  for (const s of edited)
    if (!mapped.has(s.speakerId) && s.audioId === audio.id)
      anchors.set((s.inputChannel || '') + '/' + s.startMs, s.speakerId)
  const matches = new Map()
  for (const part of draft) {
    const speaker = anchors.get((part.inputChannel || '') + '/' + part.startMs)
    if (!speaker || part.speaker < 0) continue
    if (!matches.has(part.speaker)) matches.set(part.speaker, new Set())
    matches.get(part.speaker).add(speaker)
  }
  for (const [label, ids] of matches) {
    if (ids.size !== 1) continue
    const [actor] = ids
    if ([...matches.values()].filter((group) => group.has(actor)).length === 1) actors.set(label, actor)
  }
  for (const s of additions) {
    if (actors.has(s.speaker)) continue
    const speaker =
      s.speaker === -1
        ? await manageMeetingSpeaker(db, meeting.id, { op: 'create', displayName: '待核对声源' })
        : empty.shift() || (await manageMeetingSpeaker(db, meeting.id, { op: 'create' }))
    actors.set(s.speaker, speaker.id)
  }
  // Drop only untouched seed placeholders, never user-created speakers.
  if (!rows.length && empty.length)
    await db.query('DELETE FROM meeting_speakers WHERE "meetingId"=$1 AND id=ANY($2::uuid[]) AND ordinal<2', [
      meeting.id,
      empty.map((s) => s.id),
    ])
  // No voice profile or human identity is reused across recordings.
  const data = additions.map((s, i) => ({
    ...s,
    speakerId: actors.get(s.speaker),
    ordinal: i + (rows.at(-1)?.ordinal ?? -1) + 1,
  }))
  await db.query(
    `INSERT INTO meeting_segments ("meetingId","audioId","speakerId","startMs","endMs",text,"originalText",language,source,ordinal,"reviewReason","inputChannel","alternativeText")
    SELECT $1,$2,x."speakerId",x."startMs",x."endMs",x.text,x."originalText",$3,'asr',x.ordinal,x."reviewReason",x."inputChannel",coalesce(x."alternativeText",'')
    FROM jsonb_to_recordset($4::jsonb) AS x("speakerId" uuid,"startMs" int,"endMs" int,text text,"originalText" text,ordinal int,"reviewReason" text,"inputChannel" text,"alternativeText" text)`,
    [meeting.id, audio.id, state.language, JSON.stringify(data)],
  )
  await db.query(
    `UPDATE meetings SET version=version+1, "updatedAt"=now(), "durationSeconds"=greatest("durationSeconds",$2),
      "speechOptions"=CASE WHEN $3 THEN "speechOptions" || '{"localOnly":true,"autoSummary":false,"webCaption":false}'::jsonb
                           ELSE "speechOptions" END WHERE id=$1`,
    [meeting.id, Math.ceil((audio.offsetMs + state.durationMs) / 1000), state.localOnly === true],
  )
  return saveState(db, audio, {
    ...metadata,
    status: 'done',
    applied: additions.length,
    protected: edited.length,
    people: actors.size - Number(actors.has(-1)),
    finishedAt: new Date().toISOString(),
  })
}

export function meetingTranscriber(pool, { run, ready = speechStatus, summary, activeWrites, precision, fireRed } = {}) {
  const worker = createSpeechWorker(precision, fireRed)
  // A read can overlap the completion transaction. Use this process's ID,
  // never the disappearance of an in-memory job, to detect a past restart.
  const sessionId = randomUUID()
  const pending = new Map()
  const summaries = new Map()
  let closed = false
  let tail = Promise.resolve()
  const activeKey = (audio) => audio.transcription?.runId
  // Recognition is serialized for the local worker. Agent calls run separately
  // so a long report never blocks the next recording. Recheck the whole meeting
  // if another take finishes while the previous report is being generated.
  function summarize(meetingId, automatic = false) {
    const current = summaries.get(meetingId)
    if (current) {
      if (automatic) current.recheck = true
      return current.promise
    }
    const job = { recheck: false }
    activeWrites?.add(job)
    summaries.set(meetingId, job)
    job.promise = (async () => {
      try {
        return await summary(meetingId, automatic)
      } catch (error) {
        if (!automatic) throw error
        // Never downgrade a successfully applied transcript on Agent failure.
        if (!job.recheck) {
          await tx(pool, (db) =>
            db.query(
              `UPDATE meeting_audios SET transcription=transcription || $2::jsonb
             WHERE id=(SELECT id FROM meeting_audios WHERE "meetingId"=$1
               AND transcription->>'status' IN ('done','discarded') ORDER BY "createdAt" DESC LIMIT 1)`,
              [meetingId, { summaryError: '原音和逐字稿已保存，自动纪要生成失败，请重试。' }],
            ),
          )
        }
        throw error
      } finally {
        summaries.delete(meetingId)
        activeWrites?.delete(job)
        if (job.recheck) scheduleSummary(meetingId)
      }
    })()
    return job.promise
  }
  function scheduleSummary(meetingId) {
    if (closed || !summary) return
    void summarize(meetingId, true).catch((error) => {
      console.warn('会议摘要处理未完成。', error.code || error.status || error.name)
    })
  }
  async function perform(meetingId, audio, job) {
    const { controller, runId, options, language } = job
    const signal = controller.signal
    const save = async (callback) =>
      tx(pool, async (db) => {
        const meeting = await one(db, 'SELECT * FROM meetings WHERE id=$1 FOR UPDATE', [meetingId])
        if (!meeting) return
        const row = await one(db, 'SELECT * FROM meeting_audios WHERE id=$1', [audio.id])
        if (!row || activeKey(row) !== runId) return
        if (
          signal.aborted ||
          meeting.deletedAt ||
          meeting.status === 'cancelled' ||
          row.transcription.status === 'cancelled'
        )
          return saveState(db, row, { runId, status: 'cancelled' })
        return callback(db, meeting, row)
      })
    try {
      const state = await save((db, m, a) => saveState(db, a, { ...a.transcription, status: 'running' }))
      if (state?.status !== 'running') return
      const { ffmpegDir } = await mediaTools()
      check(ffmpegDir || run, '请先安装 FFmpeg 和 FFprobe 后重试转写。', 503)
      const models = await ready()
      const { segments, durationMs, recognition } = await (run || worker.run)(
        {
          input: audioPathFor(audio.storageKey),
          ffmpeg: ffmpegDir && join(ffmpegDir, 'ffmpeg'),
          options: {
            ...options,
            language,
            separateInputs: audio.separateInputs,
            review: models.review === true,
            events: models.events === true,
            fireRed: models.fireRed === true,
            speakerReview: models.speakerReview === true,
            precision: models.precision === true,
          },
          durationSeconds: audio.durationSeconds,
        },
        {
          signal,
          progress: (p) => {
            job.progress = p
          },
        },
      )
      check(segments.length, '没有检测到清晰发言。请试听原音并检查麦克风或会议语言。', 422)
      check(durationMs + audio.offsetMs <= 86400000, '音频超出会议的 24 小时时间范围。')
      const offset = audio.offsetMs || 0
      const draft = segments.map((s) => ({ ...s, startMs: s.startMs + offset, endMs: s.endMs + offset }))
      // The saved transcription can become visible before its note and
      // optional AI report. Keep clients polling through this last step.
      job.syncingNote = true
      const result = await save(async (db, meeting, row) => {
        await db.query('UPDATE meeting_audios SET "durationSeconds"=$2 WHERE id=$1', [
          row.id,
          Math.ceil(durationMs / 1000),
        ])
        const applied = await applyTranscript(db, meeting, row, {
          runId,
          durationMs,
          draft,
          language,
          phrases: draft.length,
          recognition,
          // Once a local-only transcript is applied it shares the meeting's
          // notes and source references. Keep those private on subsequent reads.
          ...(job.options.localOnly === true && { localOnly: true }),
          ...(job.skipSummary ? { skipSummary: true } : {}),
        })
        return { ...applied, autoSummary: !meetingLocalOnly(meeting) && meeting.speechOptions?.autoSummary && !job.skipSummary }
      })
      if (result?.status === 'done' && !closed && !signal.aborted) {
        try {
          await syncMeetingTranscriptNote(pool, meetingId)
        } catch {
          // The transcript remains available in the meeting if note syncing is unavailable.
        }
      }
      if (result?.status === 'done' && result.autoSummary && !signal.aborted) scheduleSummary(meetingId)
    } catch (error) {
      await save((db, m, a) =>
        saveState(db, a, {
          status: signal.aborted ? 'cancelled' : 'failed',
          runId,
          error: signal.aborted
            ? '已取消转写。'
            : error.status
              ? error.message
              : '转写未完成，请核对原音后重试。',
        }),
      ).catch(() => {})
    } finally {
      pending.delete(runId)
      activeWrites?.delete(job)
    }
  }
  async function change(meetingId, audioId, body) {
    const parsed = action.safeParse(body)
    check(parsed.success, '转写参数无效。')
    const params = parsed.data
    if (params.op === 'start') {
      check(!closed && pending.size < 12, '转写队列已满，请稍后再试。', 429)
      check((await ready()).ready, '本机转写模型未就绪，原音频已保留。', 503)
    }
    const result = await tx(pool, async (db) => {
      const meeting = await activeMeeting(db, meetingId)
      const audio = await getMeetingAudio(db, meetingId, audioId)
      const current = audio.transcription
      if (params.op === 'start') {
        check(meeting.status !== 'cancelled', '会议已取消。')
        check(!pending.has(activeKey(audio)) && !current?.draft, '该录音已在处理或仍有待核对的结果。', 409)
        const options = params.options || speechOptions.parse(meeting.speechOptions)
        if (options.localOnly !== true && body.options?.autoSummary === undefined)
          options.autoSummary = !meetingLocalOnly(meeting) && meeting.speechOptions?.autoSummary === true
        check(
          !options.autoSummary || (!meetingLocalOnly(meeting) && meeting.speechOptions?.autoSummary),
          '请先在会议设置中允许自动生成纪要。',
        )
        const language = params.language || meeting.language
        const runId = randomUUID()
        const state = await saveState(db, audio, { runId, status: 'queued', language, sessionId })
        return { audio, state, options, language, runId }
      }
      check(current?.runId === params.runId, '该录音的处理状态已改变，请刷新。', 409)
      if (params.op === 'cancel') {
        check(['running', 'queued'].includes(current.status), '转写已结束。', 409)
        pending.get(current.runId)?.controller.abort()
        return saveState(db, audio, { status: 'cancelled', runId: current.runId })
      }
      check(current.status === 'review', '当前没有待核对的转写结果。', 409)
      if (params.op === 'apply')
        return applyTranscript(db, meeting, audio, current, true, params.restoreRemoved)
      return saveState(db, audio, {
        status: 'discarded',
        runId: current.runId,
        skipSummary: current.skipSummary,
      })
    })
    if (params.op !== 'start') return result
    const { audio, state, language, options, runId } = result
    const job = {
      controller: new AbortController(),
      runId,
      language,
      options,
      // A local-only override must also survive the review / apply step.
      skipSummary: options.localOnly === true || body.options?.autoSummary === false,
    }
    activeWrites?.add(job)
    pending.set(runId, job)
    tail = tail.then(() => perform(meetingId, audio, job))
    return state
  }
  async function readDetail(meetingId) {
    // The repeatable-read snapshot may predate the commit that finishes a job.
    // Preserve its busy state across that read so the client polls once more
    // instead of treating an old report (or no report) as the final result.
    const reading = new Map(pending)
    const summarizing = summaries.has(meetingId)
    const detail = await tx(pool, (db) => meetingDetail(db, meetingId), false)
    for (const audio of detail.audios) {
      const t = audio.transcription
      if (!t) continue
      const job = pending.get(t.runId) || reading.get(t.runId)
      if ((summarizing || summaries.has(meetingId)) && ['done', 'discarded'].includes(t.status))
        t.summarizing = true
      else if (job?.syncingNote && t.status === 'done') t.syncingNote = true
      else if (job?.progress && ['running', 'queued'].includes(t.status)) t.progress = job.progress
      else if (t.sessionId !== sessionId && ['queued', 'running'].includes(t.status)) {
        t.status = 'failed'
        t.error = '本机服务曾中断，原音频已保留，可重新转写。'
      }
    }
    return detail
  }
  return {
    change,
    scheduleSummary,
    summarize,
    readDetail,
    sessionId,
    async close() {
      closed = true
      for (const job of pending.values()) job.controller.abort()
      worker.close()
      await tail
      await Promise.allSettled([...summaries.values()].map((job) => job.promise))
    },
  }
}
