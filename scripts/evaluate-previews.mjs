// Compare rolling text on identical PCM prefixes. Adjacent observations can
// share a prefix, so this score must never be pooled with whole-meeting CER.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { encodeWav16k } from '../shared/voice.mjs'
import { createMeetingFilter, joinPcm } from '../shared/voice-activity.mjs'
import { createSpeechWorker, transcribeLocal } from '../server/speech-runtime.mjs'
import { mediaTools } from '../server/media/tools.mjs'
import { pcmFrames, timings } from './evaluate-captions.mjs'
import { scoreCharacters } from './evaluate-meeting.mjs'

function* checkpoints(grid, duration) {
  const pattern = /xmin\s*=\s*([\d.]+)\s+xmax\s*=\s*([\d.]+)\s+text\s*=\s*"([^"\n]*)"/g
  const rows = Array.from(grid.matchAll(pattern), (m) => ({ a: +m[1], b: +m[2], text: m[3] }))
    .filter((r) => r.text.trim() && r.a < duration)
    .sort((x, y) => x.a - y.a)
  const groups = []
  for (const row of rows) {
    const last = groups.at(-1)
    if (last && row.a < last.b + 0.12) {
      last.b = Math.max(last.b, row.b)
      last.text += row.text
    } else groups.push(row)
  }

  let stream, start, label
  for (const [i, g] of groups.entries()) {
    const end = Math.min(duration, g.b + 0.12, (g.b + (groups[i + 1]?.a ?? duration)) / 2)
    const previous = groups[i - 1]?.b ?? 0
    if (!stream || end - start > 15.8 || g.a - previous > 1.1) {
      stream = randomUUID()
      start = Math.max(0, g.a - 0.24, (g.a + previous) / 2)
      label = ''
    }
    label += g.text
    if (end - start < 1.6 || end - start > 15.8 || g.b > duration + 0.001) continue
    if (!/[\p{L}\p{N}]/u.test(label.replace(/<[^>]*>/g, ''))) continue
    yield { start: Math.round(start * 16000), end: Math.round(end * 16000), stream, label }
  }
}

export async function evaluatePreviews(frames, grid, decode, filter) {
  // Count frames rather than trusting container metadata. The second pass
  // retains only the current 16 s of audio, even on long recordings.
  let total = 0
  for await (const frame of frames()) total += frame.length
  const probes = checkpoints(grid, total / 16000)
  let current = probes.next().value
  let offset = 0,
    errors = 0,
    referenceChars = 0,
    refined = 0,
    continued = 0,
    previous
  const times = [],
    recent = []
  let size = 0
  for await (const frame of frames()) {
    if (!current) break
    offset += frame.length
    recent.push(filter ? filter(frame).pcm : frame)
    size += frame.length
    while (size - recent[0].length >= 16 * 16000) size -= recent.shift().length
    while (current && offset >= current.end) {
      const pcm = joinPcm(recent, size).slice(current.start + size - offset, current.end + size - offset)
      const t = performance.now()
      const result = await decode(pcm, current.stream)
      times.push(performance.now() - t)
      if (current.stream === previous) continued++
      previous = current.stream
      refined += result.recognition?.refined || 0
      const score = scoreCharacters(current.label, result.text)
      errors += score.errors
      referenceChars += score.referenceChars
      current = probes.next().value
    }
  }
  if (current || !times.length) throw Error('没有可完整评测的音频前缀，请检查音频与标注时间。')
  return {
    windows: times.length,
    continued,
    referenceChars,
    errors,
    cer: +((100 * errors) / referenceChars).toFixed(2),
    refined,
    computeMs: timings(times),
  }
}

if (import.meta.main) {
  const [input, reference, ...flags] = process.argv.slice(2)
  if (!reference || flags.some((f) => f !== '--fast'))
    throw Error('用法 node scripts/evaluate-previews.mjs 音频路径 参考.TextGrid [--fast]')
  const { ffmpegDir } = await mediaTools()
  if (!ffmpegDir) throw Error('请先安装 FFmpeg')
  const worker = createSpeechWorker()
  try {
    const result = await evaluatePreviews(
      () => pcmFrames(input, join(ffmpegDir, 'ffmpeg')),
      await readFile(reference, 'utf8'),
      (pcm, stream) =>
        transcribeLocal(
          worker,
          { buffer: Buffer.from(encodeWav16k(pcm)) },
          {
            language: 'zh-en',
            caption: true,
            partial: true,
            stream: flags.includes('--fast') ? null : stream,
          },
        ),
      createMeetingFilter(),
    )
    console.log(JSON.stringify(result, null, 2))
  } finally {
    worker.close()
  }
}
