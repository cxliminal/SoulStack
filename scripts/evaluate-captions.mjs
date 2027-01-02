// Replay a single-channel meeting locally. --pace also sends previews at
// recording speed using the same scheduling, backpressure and flush as the UI.
// Do not store transcripts, print speech, open a workspace or call an Agent.
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createCaptionSession } from '../shared/caption-session.mjs'
import { VoiceActivity, meetingGate } from '../shared/voice-activity.mjs'
import { correctSpeech } from '../shared/speech.mjs'
import { audioInputFlags } from '../server/speech-formats.mjs'
import { mediaTools } from '../server/media/tools.mjs'
import { speechStatus } from '../server/speech-models.mjs'
import { createSpeechWorker } from '../server/speech-runtime.mjs'
import { scoreText } from './evaluate-meeting.mjs'

export async function* pcmFrames(input, ffmpeg) {
  const child = spawn(
    ffmpeg,
    [
      '-nostdin',
      '-v',
      'error',
      ...audioInputFlags,
      '-i',
      resolve(input),
      '-map',
      '0:a:0',
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const exit = new Promise((done) => {
    child.once('error', () => done(-1))
    child.once('close', done)
  })
  let tail = Buffer.alloc(0)
  try {
    for await (const chunk of child.stdout) {
      const data = Buffer.concat([tail, chunk])
      let i = 0
      for (; i + 640 <= data.length; i += 640) yield new Int16Array(data.buffer, data.byteOffset + i, 320)
      tail = data.subarray(i)
    }
    if ((await exit) || tail.length % 2) throw Error('无法完整解码测试音频')
    if (tail.length) yield new Int16Array(tail.buffer, tail.byteOffset, tail.length / 2)
  } finally {
    child.kill()
  }
}

export function timings(values) {
  if (!values.length) return null
  const sorted = values.toSorted((a, b) => a - b)
  const p = (q) => Math.round(sorted[Math.ceil(sorted.length * q) - 1])
  return { n: values.length, p50: p(0.5), p95: p(0.95) }
}

export async function replayCaptions(frames, worker, options, pace = false) {
  const gate = new VoiceActivity()
  const segments = [],
    previewTimes = [],
    finalTimes = [],
    delays = []
  let ms = 0,
    start,
    warnings = 0,
    previews = 0,
    fireRed = 0,
    fireRedMlx = 0,
    fireRedFallback = 0,
    previewRefined = 0,
    previewFallback = 0,
    firstPreviewMs = null,
    fallback = 0,
    refined = 0
  async function transcribeSamples(pcm, { final = false, signal, stream }) {
    if (pcm.length < 2400) return ''
    const then = performance.now()
    const result = await worker.run(
      {
        pcm,
        caption: true,
        language: options.language,
        review: final && options.review,
        events: options.events,
        fireRed: (final || (!!stream && options.precision)) && options.fireRed,
        precision: (final || !!stream) && options.precision,
        ...(stream && { captionStream: stream, preview: !final }),
        ...(!final && stream && options.review && { checkBackground: true }),
        terms: final || stream ? options.terms : undefined,
      },
      { signal },
    )
    if (final) {
      fallback += result.recognition?.fallback || 0
      refined += result.recognition?.refined || 0
      fireRed += result.recognition?.fireRed || 0
      fireRedMlx += result.recognition?.fireRedMlx || 0
      fireRedFallback += result.recognition?.fireRedFallback || 0
      finalTimes.push(performance.now() - then)
    } else {
      previewRefined += result.recognition?.refined || 0
      previewFallback += result.recognition?.fallback || 0
      previewTimes.push(performance.now() - then)
    }
    return final ? result : result.text
  }
  const session =
    pace &&
    createCaptionSession({
      ...options,
      elapsed: () => ms,
      transcribeSamples,
      onPartial(text) {
        if (!text) return
        previews++
        firstPreviewMs ??= Math.round(performance.now() - start)
      },
      onLine(line) {
        segments.push(line)
        delays.push(Math.max(0, performance.now() - start - line.endMs))
      },
      onWarning() {
        warnings++
      },
    })
  async function finish(frame) {
    if (frame?.event !== 'final') return
    const endMs = ms - (frame.carryMs || 0)
    const result = await transcribeSamples(frame.samples, { final: true })
    if (result.text)
      segments.push({
        startMs: endMs - frame.duration,
        endMs,
        text: correctSpeech(result.text, options.terms),
        ...(result.reviewReason && { reviewReason: result.reviewReason }),
      })
  }
  try {
    for await (const pcm of frames) {
      start ??= performance.now()
      ms += pcm.length / 16
      const rms = Math.sqrt(pcm.reduce((n, x) => n + x * x, 0) / pcm.length) / 32768
      if (pace) {
        const left = start + ms - performance.now()
        if (left > 0) await wait(left)
        session.push({ pcm, rms })
      } else await finish(gate.push({ pcm, rms }, { ...meetingGate, preview: false }))
    }
    if (!ms) throw Error('测试音频为空')
    if (pace) await session.finish()
    else await finish(gate.finish())
    return {
      durationMs: ms,
      segments,
      metrics: {
        pace,
        warnings,
        refined,
        fireRed,
        fireRedMlx,
        fireRedFallback,
        fallback,
        elapsedMs: Math.round(performance.now() - start),
        finalComputeMs: timings(finalTimes),
        ...(pace && {
          previews,
          previewRefined,
          previewFallback,
          firstPreviewMs,
          previewComputeMs: timings(previewTimes),
          afterCutMs: timings(delays),
        }),
      },
    }
  } finally {
    if (pace) session.stop()
  }
}

if (import.meta.main) {
  const [input, reference, ...flags] = process.argv.slice(2)
  if (!reference || flags.some((f) => !['--pace', '--fast'].includes(f)))
    throw Error('用法 node scripts/evaluate-captions.mjs 音频路径 参考.TextGrid [--pace] [--fast]')
  const [{ ffmpegDir }, status, gold] = await Promise.all([
    mediaTools(),
    speechStatus(),
    readFile(reference, 'utf8'),
  ])
  if (!status.ready || !ffmpegDir) throw Error('请先安装本机识别模型和 FFmpeg')
  const worker = createSpeechWorker()
  try {
    const data = await replayCaptions(
      pcmFrames(input, join(ffmpegDir, 'ffmpeg')),
      worker,
      {
        language: 'zh-en',
        review: status.review,
        precision: status.precision && !flags.includes('--fast'),
        events: status.events,
        fireRed: status.fireRed && !flags.includes('--fast'),
      },
      flags.includes('--pace'),
    )
    console.log(
      JSON.stringify({ durationMs: data.durationMs, ...scoreText(data, gold), ...data.metrics }, null, 2),
    )
  } finally {
    worker.close()
  }
}
