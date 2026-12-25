// Local QA for a single, human-annotated meeting. Does not read or write
// the user's workspace, save transcripts, or call an Agent. See docs/voice-meetings.md.
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { mediaTools } from '../server/media/tools.mjs'
import { speechStatus } from '../server/speech-models.mjs'
import { createSpeechWorker } from '../server/speech-runtime.mjs'

const percent = (n, total) => +((100 * n) / total).toFixed(2)

// An anonymous speaker can match one reference speaker for the entire
// recording. Maximize shared duration, allowing unused clusters on both sides.
function matchedDuration(matrix, size) {
  if (size > 16) throw Error('评测最多支持 16 位参考说话人')
  let matches = new Map([[0, 0]])
  for (const row of matrix) {
    const next = new Map(matches)
    for (const [used, total] of matches) {
      for (const [i, time] of row.entries()) {
        const bit = 1 << i
        if (!time || used & bit) continue
        const key = used | bit
        next.set(key, Math.max(next.get(key) || 0, total + time))
      }
    }
    matches = next
  }
  return Math.max(...matches.values())
}

// No boundary collar. Count all active speakers, including simultaneous
// ones. Unknown hypothesis labels count as missed coverage in speech.
export function scoreSpeakers({ durationMs, segments }, rttm) {
  const duration = durationMs / 1000
  const references = new Set(),
    predictions = new Set(),
    points = new Map(),
    sources = new Set()
  function add(ids, group, start, end, id) {
    if (start >= duration || end <= 0 || end <= start) return
    ids.add(id)
    for (const [at, delta] of [
      [Math.max(start, 0), 1],
      [Math.min(end, duration), -1],
    ]) {
      if (!points.has(at)) points.set(at, [])
      points.get(at).push({ group, id, delta })
    }
  }
  for (const line of rttm.trim().split(/\r?\n/)) {
    const [type, file, channel, start, length, , , speaker] = line.trim().split(/\s+/)
    if (type !== 'SPEAKER') continue
    if (!speaker || !(+length > 0) || !Number.isFinite(+start)) throw Error('RTTM 格式不正确')
    sources.add(file + '/' + channel)
    add(references, 'ref', +start, +start + +length, speaker)
  }
  if (sources.size !== 1 || !references.size) throw Error('请提供单个音频的 RTTM 参考标注')
  for (const part of segments) {
    if (part.speaker >= 0) add(predictions, 'hyp', part.startMs / 1000, part.endMs / 1000, part.speaker)
  }
  const index = new Map([...references].map((id, i) => [id, i]))
  const matrix = new Map([...predictions].map((id) => [id, new Float64Array(references.size)]))
  const active = { ref: new Map(), hyp: new Map() }
  let last = 0,
    speech = 0,
    overlap = 0,
    missed = 0,
    extra = 0
  for (const at of [...points.keys()].sort((a, b) => a - b)) {
    const dt = at - last
    const { ref, hyp } = active
    speech += ref.size * dt
    if (ref.size > 1) overlap += dt
    missed += Math.max(0, ref.size - hyp.size) * dt
    extra += Math.max(0, hyp.size - ref.size) * dt
    for (const id of hyp.keys()) {
      for (const r of ref.keys()) matrix.get(id)[index.get(r)] += dt
    }
    for (const { group, id, delta } of points.get(at)) {
      const n = (active[group].get(id) || 0) + delta
      if (n) active[group].set(id, n)
      else active[group].delete(id)
    }
    last = at
  }
  const matched = matchedDuration(matrix.values(), references.size)
  return {
    referenceSpeakers: references.size,
    groups: predictions.size,
    referenceSeconds: +speech.toFixed(2),
    overlapSeconds: +overlap.toFixed(2),
    missedPercent: percent(missed, speech),
    extraPercent: percent(extra, speech),
    confusedPercent: percent(Math.max(0, speech - missed - matched), speech),
    der: percent(speech - matched + extra, speech),
  }
}

function distance(a, b) {
  const row = Uint32Array.from({ length: b.length + 1 }, (_, i) => i)
  for (const ch of a) {
    let diag = row[0]
    row[0]++
    for (let i = 1; i < row.length; i++) {
      const prev = row[i]
      row[i] = ch === b[i - 1] ? diag : 1 + Math.min(diag, prev, row[i - 1])
      diag = prev
    }
  }
  return row[b.length]
}

// Compare the interleaved text in onset order. This is not a per-speaker
// word error rate. A swapped simultaneous utterance still counts as edits.
export function scoreText({ durationMs, segments }, textGrid) {
  const format = /xmin\s*=\s*([\d.]+)\s+xmax\s*=\s*([\d.]+)\s+text\s*=\s*"([^\n]+?)"\s*$/gm
  const lines = Array.from(textGrid.matchAll(format), (m) => ({ startMs: Number(m[1]) * 1000, text: m[3] }))
  const chars = (rows) =>
    Array.from(
      rows
        .filter((s) => s.startMs < durationMs)
        .sort((a, b) => a.startMs - b.startMs)
        .map((s) => s.text)
        .join('')
        .normalize('NFKC')
        .replace(/<[^>]*>/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, ''),
    )
  const reference = chars(lines)
  if (!reference.length) throw Error('请提供带文字标注的长格式 TextGrid 文件')
  const result = chars(segments)
  const errors = distance(reference, result)
  return { referenceChars: reference.length, errors, cer: percent(errors, reference.length) }
}

if (import.meta.main) {
  const [input, stem, count = '0'] = process.argv.slice(2)
  if (!input || !stem || !Number.isInteger(+count) || +count < 0 || +count > 16)
    throw Error('用法 node scripts/evaluate-meeting.mjs 音频路径 参考文件路径（不含扩展名） [说话人数]')
  const [rttm, text, status, { ffmpegDir }] = await Promise.all([
    readFile(stem + '.rttm', 'utf8'),
    readFile(stem + '.TextGrid', 'utf8'),
    speechStatus(),
    mediaTools(),
  ])
  if (!status.ready || !ffmpegDir) throw Error('请先安装本机识别模型和 FFmpeg')
  const worker = createSpeechWorker()
  try {
    const data = await worker.run(
      {
        input: resolve(input),
        ffmpeg: join(ffmpegDir, 'ffmpeg'),
        options: { speakers: +count, language: 'zh-en', review: status.review, precision: status.precision },
      },
      { progress: (p) => console.error('已处理', p.seconds, '秒') },
    )
    console.log(
      JSON.stringify(
        { durationMs: data.durationMs, recognition: data.recognition, ...scoreSpeakers(data, rttm), ...scoreText(data, text) },
        null,
        2,
      ),
    )
  } finally {
    worker.close()
  }
}
