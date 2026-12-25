// Resolve times and channels from the saved segment, never from a file path
// in the request. A second opinion is read-only and never changes the draft.
import { z } from 'zod'
import { check, one } from './db.mjs'
import { speechStatus } from './speech-models.mjs'
import { extractSentence } from './speech-media.mjs'
import { audioPathFor } from './meeting-audio.mjs'
import { encodeWav16k } from '../shared/voice.mjs'

const params = z.strictObject({ id: z.uuid(), segmentId: z.uuid() })
const action = z.strictObject({ op: z.enum(['listen', 'mandarin']) })
let pending = 0

export function clipBounds(row) {
  const start = (row.startMs - row.offsetMs) / 1000
  const end = (row.endMs - row.offsetMs) / 1000
  check(start >= 0 && end > start && end - start <= 30, '这段发言超出单句复听范围，请用上方播放器定位。')
  return { start, duration: end - start, channel: row.separateInputs ? row.inputChannel : null }
}

export async function inspectSentence(db, worker, keys, body, signal) {
  check(params.safeParse(keys).success && action.safeParse(body).success, '发言编号或操作无效。')
  const row = await one(
    db,
    `SELECT s."inputChannel",s."startMs",s."endMs",a."separateInputs",a."offsetMs",a."storageKey"
    FROM meeting_segments s
    JOIN meeting_audios a ON a.id=s."audioId" AND s."meetingId"=a."meetingId"
    JOIN meetings m ON m.id=s."meetingId" AND m."deletedAt" IS NULL
    WHERE s."meetingId"=$1 AND s.id=$2`,
    [keys.id, keys.segmentId],
  )
  check(row, '这段发言没有可用的原音。', 404)
  const clip = clipBounds(row)
  const proof = body.op === 'mandarin'
  if (proof) check((await speechStatus()).review, '请先安装中文数字复核模型。', 503)
  check(pending < 2, '当前有多段发言正在处理，请稍后再试。', 429)
  pending++
  try {
    const pcm = await extractSentence(audioPathFor(row.storageKey), clip, signal)
    if (!proof) return Buffer.from(encodeWav16k(pcm))
    const { text } = await worker.run({ pcm, readMandarin: true }, { signal })
    return { text }
  } finally {
    pending--
  }
}
