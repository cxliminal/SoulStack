// Isolated inference process. This file never handles user-supplied paths.
// Speaker embeddings exist only inside one recording job, not in saved data.
import sherpa from 'sherpa-onnx-node'
import { recognitionPass } from './speech-reading.mjs'
import { join } from 'node:path'
import { recoverSpeech, assignSpeakers, selectSpeechRanges } from './speaker-timeline.mjs'
import { audioInputFlags } from './speech-formats.mjs'
import { spawn } from 'node:child_process'
import { audioLanguages, correctSpeech, speakerFor, recordingCut, turnPieces } from '../shared/speech.mjs'
import { needsNumberCheck, compareNumbers } from '../shared/speech-numbers.mjs'
const model = (name) => join(process.env.SOULSTACK_SPEECH_DIR, name)
const sampleRate = 16000
const threads = { numThreads: 2, provider: 'cpu', debug: 0 }
let recognizer, locale, diarizer, extractor, reviewer
const detectors = {}
function load(language) {
  const lang = Object.hasOwn(audioLanguages, language) ? audioLanguages[language] : 'auto'
  if (!recognizer || locale !== lang) {
    recognizer = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate, featureDim: 80 },
      modelConfig: {
        ...threads,
        senseVoice: { model: model('model.int8.onnx'), language: lang, useInverseTextNormalization: 1 },
        tokens: model('tokens.txt'),
      },
    })
    locale = lang
  }
}

// Keep live-call noise rejection separate from recorded, often distant,
// speech. Wait longer for the rest of a sentence in a saved meeting.
function speechRanges(samples, recording = false) {
  const detector = (detectors[recording ? 'meeting' : 'live'] ??= new sherpa.Vad(
    {
      sileroVad: {
        model: model('silero.onnx'),
        threshold: recording ? 0.25 : 0.38,
        minSilenceDuration: recording ? 0.72 : 0.44,
        minSpeechDuration: 0.16,
        windowSize: 512,
        maxSpeechDuration: 16,
      },
      numThreads: 1,
      sampleRate,
    },
    40,
  ))
  detector.reset()
  const ranges = []
  const collect = () => {
    while (!detector.isEmpty()) {
      const part = detector.front()
      const start = Math.max(0, part.start)
      const end = Math.min(samples.length, part.start + part.samples.length)
      if (end > start) ranges.push({ start: start / sampleRate, end: end / sampleRate })
      detector.pop()
    }
  }
  for (let start = 0; start < samples.length; start += 512) {
    detector.acceptWaveform(samples.subarray(start, start + 512))
    collect()
  }
  detector.flush()
  collect()
  return ranges
}

function recognize(samples) {
  if (samples.length < 1600) return ''
  const stream = recognizer.createStream()
  stream.acceptWaveform({ samples, sampleRate })
  recognizer.decode(stream)
  const result = recognizer.getResult(stream)
  if (result.event && /<\|(BGM|Music|Applause|Laughter|Noise|Silence)\|>/i.test(result.event)) return ''
  const text = result.text.replace(/<\|[^|]+\|>/g, '').trim()
  return /[\p{L}\p{N}]/u.test(text) ? text : ''
}

// Optional independent Mandarin pass for quantities. It cannot change
// the first pass or any downstream operation without a user's correction.
function secondReading(samples, text, enabled) {
  if (
    !enabled ||
    !text ||
    !['auto', 'zh'].includes(locale) ||
    !needsNumberCheck(text) ||
    /[\u3040-\u30ff\uac00-\ud7af]/u.test(text)
  )
    return ''
  return compareNumbers(text, mandarinText(samples))
}

function prepareReviewer() {
  reviewer ??= new sherpa.OfflineRecognizer({
    featConfig: { sampleRate, featureDim: 80 },
    modelConfig: {
      ...threads,
      paraformer: { model: model('zh-review/model.int8.onnx') },
      tokens: model('zh-review/tokens.txt'),
    },
  })
}

function mandarinText(samples) {
  prepareReviewer()
  const stream = reviewer.createStream()
  stream.acceptWaveform({ sampleRate, samples })
  reviewer.decode(stream)
  return reviewer.getResult(stream).text.trim().slice(0, 4000)
}

// Our parent multiplexes two workers onto a single model. This fork
// processes one job at a time, with at most one outstanding phrase.
let reply
function refine(request) {
  return new Promise((resolve) => {
    reply = resolve
    process.send({refine:request})
  })
}

async function voice(job) {
  const { pcm, language, review, readMandarin } = job
  if (readMandarin) return { text: mandarinText(Float32Array.from(pcm, (v) => v / 32768)) }
  load(language)
  if (!pcm) {
    // Warm only the verified models used by this call. Loading the second
    // model while listening avoids blocking on the first spoken number.
    if (review && ['auto', 'zh'].includes(locale)) prepareReviewer()
    return { ready: true }
  }
  const samples = Float32Array.from(pcm, (v) => v / 32768)
  const ranges = speechRanges(samples)
  if (!ranges.length) return { text: '', onDevice: true }
  const pass = recognitionPass(job, refine, true)
  const parts = [],
    alternatives = []
  let start = Math.max(0, ranges[0].start - 0.25)
  for (const [index, range] of ranges.entries()) {
    if (index < ranges.length - 1 && ranges[index + 1].end - start < 21) continue
    const end = Math.min(range.end + 0.3, ranges[index + 1]?.start ?? Infinity)
    const clip = samples.subarray(Math.floor(start * sampleRate), Math.ceil(end * sampleRate))
    const text = await pass.choose(clip,recognize(clip))
    parts.push(text)
    alternatives.push(secondReading(clip, text, review) || text)
    start = end
  }
  const joiner = locale === 'en' ? ' ' : ''
  const text = parts.filter(Boolean).join(joiner)
  const alternativeText = alternatives.filter(Boolean).join(joiner)
  return { text, onDevice: true, recognition:pass.summary(), ...(alternativeText !== text && { alternativeText }) }
}

function voices(samples, count, whole) {
  if (count === 1) return [{ start: 0, end: samples.length / sampleRate, speaker: 0 }]
  const clustering = { numClusters: count || -1, threshold: whole ? 0.55 : 0.61 }
  if (diarizer) diarizer.setConfig({ clustering })
  else
    diarizer = new sherpa.OfflineSpeakerDiarization({
      segmentation: { ...threads, pyannote: { model: model('segmentation.onnx') } },
      embedding: { ...threads, model: model('speaker.onnx') },
      clustering,
      minDurationOn: 0.24,
      minDurationOff: 0.32,
    })
  return diarizer.process(samples).sort((a, b) => a.start - b.start)
}

function vector(samples) {
  extractor ??= new sherpa.SpeakerEmbeddingExtractor({ ...threads, model: model('speaker.onnx') })
  const stream = extractor.createStream()
  stream.acceptWaveform({ sampleRate, samples })
  stream.inputFinished()
  if (!extractor.isReady(stream)) return null
  const v = extractor.compute(stream)
  const magnitude = Math.hypot(...v) || 1
  return v.map((x) => x / magnitude)
}

// Save one representative per local cluster, never the audio buffer.
// Identities are reconciled only when every window is available.
function collectProfiles(samples, turns, people) {
  const block = people.length
  const groups = Map.groupBy(turns, (t) => t.speaker)
  const provisional = new Map()
  for (const [speaker, group] of groups) {
    // Compare clean spans, not overlapping speakers. Each centroid is private
    // to this input file. No vectors are returned to the web application.
    const clean = group.filter(
      (t) =>
        t.end - t.start > 0.55 &&
        !turns.some(
          (other) =>
            other.speaker !== t.speaker && Math.min(t.end, other.end) - Math.max(t.start, other.start) > 0.22,
        ),
    )
    const spans = (clean.length ? clean : group).toSorted((a, b) => b.end - b.start - (a.end - a.start))
    const features = []
    let seconds = 0
    for (const longest of spans.slice(0, 3)) {
      if (longest.end - longest.start < 0.55 || seconds >= 12) break
      const span = samples.subarray(
        longest.start * sampleRate,
        Math.min(longest.end, longest.start + 8) * sampleRate,
      )
      const feature = vector(span)
      if (feature) features.push(feature)
      seconds += span.length / sampleRate
    }
    let v = features[0]
    if (features.length > 1) {
      const sum = v.map((_, i) => features.reduce((n, feature) => n + feature[i], 0))
      const scale = Math.hypot(...sum) || 1
      v = sum.map((x) => x / scale)
    }
    const id = people.length
    const spansOnly = group.map(({ start, end }) => ({ start, end }))
    people.push({
      id,
      block,
      v,
      seconds: spansOnly.reduce((n, t) => n + t.end - t.start, 0),
      turns: spansOnly,
    })
    provisional.set(speaker, id)
  }
  // Only relabel once the overlap check has seen all original IDs.
  for (const t of turns) t.speaker = provisional.get(t.speaker)
}

// Keep a little context around each phrase without crossing speaker changes.
async function transcribeBlock(samples, people, options, whole, ranges, pass, onPhrase) {
  const total = samples.length / sampleRate
  if (!ranges.length) return []
  const count = options.speakers || 0
  const turns = voices(samples, whole || count === 1 ? count : 0, whole)
  if (!whole && count !== 1) collectProfiles(samples, turns, people)
  // count=1 returns a synthetic full-length turn. It is not evidence of speech.
  const speech =
    count === 1
      ? ranges
      : recoverSpeech(
          selectSpeechRanges(ranges, turns, () => speechRanges(samples)),
          turns,
          total,
        )
  const pieces = turnPieces(speech, turns, total)
  const result = []
  for (const [i, part] of pieces.entries()) {
    const { start, end } = part
    const a = Math.max(0, start - 0.21, ((pieces[i - 1]?.end ?? -1) + start) / 2)
    const b = Math.min(total, end + 0.23, ((pieces[i + 1]?.start ?? Infinity) + end) / 2)
    const clip = samples.subarray(Math.floor(a * sampleRate), Math.ceil(b * sampleRate))
    const originalText = await pass.choose(clip,recognize(clip))
    onPhrase(end,result.length + Number(!!originalText))
    if (!originalText) continue
    const { speaker, reviewReason } = speakerFor(start, end, turns)
    const text = correctSpeech(originalText, options.terms)
    const other = secondReading(clip, originalText, options.review)
    const alternativeText =
      other && correctSpeech(other, options.terms) !== text ? correctSpeech(other, options.terms) : ''
    const speakerWarning = reviewReason || (end - start < 0.48 ? '短发言' : '')
    result.push({
      speaker,
      alternativeText,
      reviewReason: [speakerWarning, alternativeText ? '数字待复核' : ''].filter(Boolean).join(' · '),
      startMs: Math.round(start * 1000),
      endMs: Math.round(end * 1000),
      text,
      originalText,
    })
  }
  return result
}

// Keep one decoded window in memory. Cut in a quiet gap and carry the
// unprocessed tail forward. Each sample has exactly one owner, even when
// a monologue straddles a window edge.
async function meeting({ input, ffmpeg, options, durationSeconds }, progress) {
  load(options.language)
  // Only recordings made by our two-input mixer are eligible. A music
  // file, an arbitrary stereo upload or a mono recorder is never relabeled.
  const channels = options.separateInputs && options.speakers !== 1 ? 2 : 1
  const decoder = spawn(
    ffmpeg,
    [
      '-nostdin',
      '-loglevel',
      'error',
      ...audioInputFlags,
      '-i',
      input,
      '-map',
      '0:a:0',
      '-vn',
      '-ac',
      String(channels),
      '-ar',
      '16000',
      '-af',
      'highpass=f=65',
      '-f',
      'f32le',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const closed = new Promise((resolve) => {
    decoder.on('error', () => resolve(-1))
    decoder.on('close', resolve)
  })
  const stride = 4 * channels,
    size = sampleRate * stride,
    window = 180 * size
  const people = [[], []],
    segments = []
  const settings = channels === 2 ? { ...options, speakers: options.speakers === 2 ? 1 : 0 } : options
  let offset = 0,
    staging = Buffer.allocUnsafe(window),
    length = 0
  const pass = recognitionPass(settings, refine)
  let reportAt = 0
  const block = async (last) => {
    const available = new Float32Array(staging.buffer, staging.byteOffset, Math.floor(length / 4))
    const frames = length / stride
    const lanes = channels === 1 ? [available] : [new Float32Array(frames), new Float32Array(frames)]
    let loudest = available
    if (channels === 2) {
      loudest = new Float32Array(frames)
      for (let i = 0; i < frames; i++) {
        const a = (lanes[0][i] = available[2 * i]),
          b = (lanes[1][i] = available[2 * i + 1])
        loudest[i] = Math.max(Math.abs(a), Math.abs(b))
      }
    }
    const ranges = lanes.map((lane) => speechRanges(lane, true))
    const cut = last
      ? frames
      : recordingCut(
          loudest,
          channels === 1 ? ranges[0] : ranges.flat().sort((a, b) => a.start - b.start),
          sampleRate,
        )
    const ms = Math.round((offset / size) * 1000)
    const parts = []
    for (const [index, wave] of lanes.entries()) {
      const kept = ranges[index]
        .filter((r) => r.start < cut / sampleRate)
        .map((r) => ({ ...r, end: Math.min(r.end, cut / sampleRate) }))
      const data = await transcribeBlock(wave.subarray(0, cut), people[index], settings, last && offset === 0, kept, pass, (through,n)=>{
        if (Date.now() < reportAt) return
        reportAt = Date.now() + 800
        progress({
          seconds: Math.round(offset / size + (index*cut/sampleRate + through) / channels),
          durationSeconds,
          phrases:segments.length + parts.length + n,
        })
      })
      for (const part of data) {
        if (channels === 2) part.inputChannel = index ? 'system' : 'mic'
        parts.push({ ...part, startMs: part.startMs + ms, endMs: part.endMs + ms })
      }
    }
    parts.sort((a, b) => a.startMs - b.startMs)
    for (const part of parts) segments.push(part)
    if (!last) {
      staging.copyWithin(0, cut * stride)
      offset += cut * stride
      length -= cut * stride
    }
    progress({
      seconds: Math.round((offset + (last ? length : 0)) / size),
      durationSeconds,
      phrases: segments.length,
    })
    if (segments.length > 30000) throw Error('发言段落超过 3 万条，请拆分音频后重试。')
  }
  try {
    for await (const bytes of decoder.stdout) {
      let read = 0
      while (read < bytes.length) {
        if (length === window) await block(false)
        const n = bytes.copy(staging, length, read)
        read += n
        length += n
        if (offset + length > 86400 * size) throw Error('单次转写最长支持 24 小时。')
      }
    }
    if ((await closed) !== 0 || !length)
      throw Error('无法解码音轨，请检查文件是否完整，或改用 WAV、MP3、M4A。')
    await block(true)
    assignSpeakers(segments, people, settings.speakers, offset > 0)
    return { segments, recognition: pass.summary(), durationMs: Math.round(((offset + length) / size) * 1000) }
  } finally {
    decoder.kill()
  }
}

process.on('message', async (job) => {
  if (Object.hasOwn(job, 'reading')) {
    const finish = reply
    reply = null
    finish?.(job.reading)
    return
  }
  try {
    const result = job.input ? await meeting(job, (progress) => process.send({ progress })) : await voice(job)
    process.send({ result })
  } catch (error) {
    process.send({
      error: /^(发言段落|无法解码|单次转写)/.test(error.message)
        ? error.message
        : '离线语音处理失败，请检查模型文件或稍后重试。',
    })
  }
})
process.on('disconnect', () => process.exit(0))
