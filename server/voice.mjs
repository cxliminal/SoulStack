import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import busboy from 'busboy'
import { z } from 'zod'
import { check, one } from './db.mjs'
import {
  DEFAULT_VOICE_CONFIG,
  VOICE_LANGUAGES,
  VOICE_MODES,
  VOICE_STT_ENGINES,
  VOICE_TTS_ENGINES,
  VOICE_WAV_LIMIT_BYTES,
  normalizeVoiceTranscript,
  sanitizeSpeechText,
} from '../shared/voice.mjs'

const voiceApp = fileURLToPath(new URL('../native/build/Soul Stack Voice.app', import.meta.url))
const voiceBinary = join(voiceApp, 'Contents/MacOS/VoiceASR')

const configPatchSchema = z.strictObject({
  version: z.number().int().positive().optional(),
  sttEngine: z.enum(VOICE_STT_ENGINES).optional(),
  ttsEngine: z.enum(VOICE_TTS_ENGINES).optional(),
  language: z.enum(VOICE_LANGUAGES).optional(),
  mode: z.enum(VOICE_MODES).optional(),
  silenceMs: z.number().int().min(600).max(4000).optional(),
  ttsVoice: z.string().trim().min(1).max(80).optional(),
  ttsRate: z.number().int().min(120).max(300).optional(),
  bargeIn: z.boolean().optional(),
  voiceApproveLowRisk: z.boolean().optional(),
})

const speakSchema = z.strictObject({
  text: z.string().min(1).max(4000),
  voice: z.string().trim().min(1).max(80).optional(),
  rate: z.number().int().min(120).max(300).optional(),
})

// Simple bounded async semaphore to prevent say / VoiceASR concurrency storms.
function createSemaphore(maxActive, maxQueued, busyMessage) {
  let active = 0
  const queue = []
  return async function withSlot(fn) {
    if (active >= maxActive) {
      check(queue.length < maxQueued, busyMessage, 429)
      await new Promise((resolve) => queue.push(resolve))
    }
    active++
    try {
      return await fn()
    } finally {
      active--
      const next = queue.shift()
      if (next) next()
    }
  }
}

const withSpeakSlot = createSemaphore(2, 6, '当前语音播报队列繁忙，请稍后再试。')
const withTranscribeSlot = createSemaphore(1, 2, '本机离线语音识别队列繁忙，请稍候。')

function runChild(
  cmd,
  args,
  { timeout = 15_000, signal = null, maxBuffer = 4 * 1024 * 1024 } = {},
  runner = execFile,
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(Object.assign(new Error('请求已取消'), { aborted: true, status: 499 }))
    }
    const child = runner(
      cmd,
      args,
      { timeout, killSignal: 'SIGKILL', maxBuffer },
      (error, stdout, stderr) => {
        signal?.removeEventListener('abort', onAbort)
        if (error) return reject(Object.assign(error, { stdout, stderr }))
        resolve({ stdout, stderr })
      },
    )
    const onAbort = () => {
      try {
        child?.kill?.('SIGKILL')
      } catch {}
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Parse `/usr/bin/say -v '?'` output into a clean, deduplicated list of voices supported by speech recognition.
 * Handles macOS voice names with nested parentheses like `Tingting (Chinese (China mainland))`.
 */
export function parseSayVoices(raw) {
  const seen = new Map()
  const priority = ['Tingting', 'Meijia', 'Sinji', 'Eddy', 'Shelley', 'Flo', 'Samantha', 'Daniel', 'Karen']
  for (const line of String(raw || '').split('\n')) {
    const m = line.match(/^(.+?)\s+([a-z]{2}_[A-Z]{2})\s+#\s*(.*)$/)
    if (!m) continue
    const fullName = m[1].trim()
    const locale = m[2].trim()
    if (!/^(zh_CN|zh_TW|zh_HK|en_US|en_GB|ja_JP|ko_KR)$/.test(locale)) continue
    // Extract canonical display name while keeping exact `say -v` voice argument
    const shortName = fullName.replace(/\s*\([^)]*(?:\([^)]*\)[^)]*)?\)\s*$/, '').trim() || fullName
    const key = `${shortName}:${locale}`
    if (seen.has(key)) continue
    // Skip novelty/effect voices
    if (
      /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Grandma|Grandpa|Junior|Kathy|Ralph|Fred)$/i.test(
        shortName,
      )
    ) {
      continue
    }
    const langTag = {
      zh_CN: '中文（普通话）',
      zh_TW: '中文（台湾）',
      zh_HK: '中文（粤语）',
      en_US: 'English (US)',
      en_GB: 'English (UK)',
      ja_JP: '日语',
      ko_KR: '韩语',
    }[locale]
    seen.set(key, {
      id: fullName,
      shortName,
      locale,
      label: `${shortName} · ${langTag}`,
    })
  }
  return [...seen.values()].sort((a, b) => {
    const pa = priority.indexOf(a.shortName)
    const pb = priority.indexOf(b.shortName)
    if (pa !== -1 || pb !== -1) return (pa === -1 ? 999 : pa) - (pb === -1 ? 999 : pb)
    return a.locale.localeCompare(b.locale) || a.shortName.localeCompare(b.shortName)
  })
}

let cachedVoices = null
let cachedAt = 0

export async function listMacVoices(force = false, runner = execFile) {
  if (process.platform !== 'darwin') return []
  if (!force && cachedVoices && Date.now() - cachedAt < 5 * 60_000) return cachedVoices
  try {
    const { stdout } = await runChild('/usr/bin/say', ['-v', '?'], { timeout: 5_000 }, runner)
    cachedVoices = parseSayVoices(stdout)
    cachedAt = Date.now()
    return cachedVoices
  } catch {
    return cachedVoices || []
  }
}

/**
 * Strictly validate a RIFF/WAVE 16kHz 16-bit mono PCM buffer by scanning WAV chunks.
 */
export function validateWav(buf, includeData = false) {
  check(Buffer.isBuffer(buf) && buf.length >= 44, '音频格式无效（非标准 WAV 文件）。')
  check(buf.length <= VOICE_WAV_LIMIT_BYTES, '单段录音不能超过 4 MB。', 413)
  check(
    buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE',
    '仅支持标准 RIFF/WAVE 音频格式。',
  )

  let offset = 12
  let fmt = null
  let dataSize = null
  let dataStart
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4)
    const chunkSize = buf.readUInt32LE(offset + 4)
    const payloadStart = offset + 8
    if (payloadStart + chunkSize > buf.length) break
    if (chunkId === 'fmt ' && chunkSize >= 16) {
      fmt = {
        audioFormat: buf.readUInt16LE(payloadStart),
        numChannels: buf.readUInt16LE(payloadStart + 2),
        sampleRate: buf.readUInt32LE(payloadStart + 4),
        bitsPerSample: buf.readUInt16LE(payloadStart + 14),
      }
    } else if (chunkId === 'data') {
      dataSize = chunkSize
      dataStart = payloadStart
    }
    offset = payloadStart + chunkSize + (chunkSize % 2)
  }

  check(fmt && dataSize !== null, 'WAV 文件缺少必要的 fmt 或 data 块。')
  check(fmt.audioFormat === 1, '仅支持未压缩 PCM 编码 WAV。')
  check(fmt.numChannels === 1, '语音识别音频需为单声道。')
  check(fmt.sampleRate === 16000, '语音识别音频采样率需为 16000 Hz。')
  check(fmt.bitsPerSample === 16, '语音识别音频位深需为 16-bit。')

  const bytesPerSec = fmt.sampleRate * fmt.numChannels * (fmt.bitsPerSample / 8)
  const durationSec = dataSize / bytesPerSec
  check(durationSec <= 60.5, '单段语音最长支持 60 秒。', 413)
  check(dataSize % 2 === 0, '语音片段不完整。')
  return {
    valid: true,
    durationSec,
    tooShort: durationSec < 0.15,
    ...(includeData && { data: buf.subarray(dataStart, dataStart + dataSize) }),
  }
}

/**
 * Parse multipart/form-data WAV upload strictly (1 file <= 4 MB, optional language and local vocabulary).
 */
export function readVoiceUpload(req) {
  const maxReq = VOICE_WAV_LIMIT_BYTES + 256 * 1024
  check(!(Number(req.headers['content-length']) > maxReq), '单段语音不能超过 4 MB。', 413)
  let reader
  try {
    reader = busboy({
      headers: req.headers,
      limits: { files: 1, fields: 2, fieldSize: 10000, fileSize: VOICE_WAV_LIMIT_BYTES + 1 },
    })
  } catch {
    check(false, '语音上传请求格式无效。')
  }
  return new Promise((resolve, reject) => {
    let failed = false
    let language = 'zh-CN'
    let terms
    let chunks = []
    let total = 0
    let gotFile = false

    const fail = (msg = '语音上传失败，请重试。', status = 400) => {
      if (failed) return
      failed = true
      req.unpipe(reader)
      req.resume()
      reject(Object.assign(new Error(msg), { status }))
    }

    reader.on('filesLimit', () => fail('每次只能上传一段语音。'))
    reader.on('field', (name, val) => {
      if (name === 'language' && VOICE_LANGUAGES.includes(val)) language = val
      if (name === 'terms' && val.length <= 2400) terms = val
    })
    reader.on('file', (name, stream) => {
      if (failed || name !== 'audio') {
        stream.resume()
        return fail('请通过 audio 字段上传 WAV 语音。')
      }
      gotFile = true
      stream.on('limit', () => fail('单段语音不能超过 4 MB。', 413))
      stream.on('data', (chunk) => {
        total += chunk.length
        if (total <= VOICE_WAV_LIMIT_BYTES) chunks.push(chunk)
      })
      stream.on('error', () => fail())
    })
    reader.on('error', () => fail())
    reader.on('close', () => {
      if (failed) return
      if (!gotFile || total === 0) return fail('未接收到语音数据。')
      resolve({ buffer: Buffer.concat(chunks), language, ...(terms && {terms}) })
    })
    req.on('error', () => fail())
    req.on('aborted', () => fail())
    req.pipe(reader)
  })
}

export async function voiceConfig(db) {
  const row = await one(db, 'SELECT * FROM voice_config WHERE singleton=true')
  if (!row) return { ...DEFAULT_VOICE_CONFIG, version: 1 }
  return {
    sttEngine: row.sttEngine,
    ttsEngine: row.ttsEngine,
    language: row.language,
    mode: row.mode,
    silenceMs: row.silenceMs,
    ttsVoice: row.ttsVoice,
    ttsRate: row.ttsRate,
    bargeIn: row.bargeIn,
    voiceApproveLowRisk: row.voiceApproveLowRisk,
    version: row.version,
    updatedAt: row.updatedAt,
  }
}

export async function updateVoiceConfig(db, body) {
  const parsed = configPatchSchema.safeParse(body)
  check(parsed.success, '请检查语音设置参数。')
  const prev = await voiceConfig(db)
  const next = { ...prev, ...parsed.data }
  const result = await db.query(
    `UPDATE voice_config
     SET "sttEngine"=$1, "ttsEngine"=$2, language=$3, mode=$4, "silenceMs"=$5,
         "ttsVoice"=$6, "ttsRate"=$7, "bargeIn"=$8, "voiceApproveLowRisk"=$9,
         version=version+1, "updatedAt"=now()
     WHERE singleton=true AND version=$10`,
    [
      next.sttEngine,
      next.ttsEngine,
      next.language,
      next.mode,
      next.silenceMs,
      next.ttsVoice,
      next.ttsRate,
      next.bargeIn,
      next.voiceApproveLowRisk,
      parsed.data.version ?? prev.version,
    ],
  )
  check(result.rowCount === 1, '语音设置已在其他页面修改，请核对最新设置再保存。', 409)
  return voiceConfig(db)
}

async function invokeVoiceHelper(input, timeout = 25_000, runner = execFile) {
  if (process.platform !== 'darwin') {
    return {
      status: 'unavailable',
      detail: '本机离线语音识别需要 macOS 13 或更新版本。',
      onDeviceAvailable: false,
    }
  }
  try {
    await access(voiceBinary)
  } catch {
    return {
      status: 'unavailable',
      detail: '离线语音助手尚未编译，请运行 bash native/build-voice-asr.sh。',
      onDeviceAvailable: false,
    }
  }
  let dir
  try {
    dir = await mkdtemp(join(tmpdir(), 'soulstack-asr-'))
    const reqPath = join(dir, 'request')
    const resPath = join(dir, 'result')
    await writeFile(reqPath, JSON.stringify(input), { mode: 0o600 })
    await writeFile(resPath, '', { mode: 0o600 })
    await runChild(
      '/usr/bin/open',
      ['-g', '-n', '-W', '-i', reqPath, '-o', resPath, voiceApp],
      { timeout },
      runner,
    )
    const raw = await readFile(resPath, 'utf8')
    return JSON.parse(raw)
  } catch (err) {
    if (err.killed)
      return { status: 'timeout', detail: '本机语音识别超时，请重试。', onDeviceAvailable: false }
    return {
      status: 'unavailable',
      detail: '无法调用本机离线语音助手，请检查图形会话与授权。',
      onDeviceAvailable: false,
    }
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export async function voicePermission(action = 'status', locale = 'zh-CN', runner = execFile) {
  check(['status', 'request'].includes(action), '权限操作无效。')
  const safeLocale = VOICE_LANGUAGES.includes(locale) ? locale : 'zh-CN'
  return invokeVoiceHelper({ action, locale: safeLocale }, action === 'request' ? 60_000 : 10_000, runner)
}

/**
 * Synthesize spoken text to M4A (AAC) via macOS `say -f <privateFile>` (never passes text via argv!).
 */
export async function speakText(body, { signal = null, runner = execFile, voices = null } = {}) {
  const parsed = speakSchema.safeParse(body)
  check(parsed.success, '请提供有效的播报文本与参数。')
  const clean = sanitizeSpeechText(parsed.data.text)
  check(clean.length > 0, '没有可朗读的文本内容。')
  check(process.platform === 'darwin', '本机音色播报仅支持 macOS。', 501)

  const rate = parsed.data.rate ?? DEFAULT_VOICE_CONFIG.ttsRate
  const available = voices || (await listMacVoices(false, runner))
  const requestedVoice = parsed.data.voice || DEFAULT_VOICE_CONFIG.ttsVoice
  const matched =
    available.find((v) => v.id === requestedVoice || v.shortName === requestedVoice) ||
    available.find((v) => v.shortName === 'Tingting') ||
    available[0]
  const voiceArg = matched ? matched.id : 'Tingting'

  return withSpeakSlot(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'soulstack-tts-'))
    try {
      const inputPath = join(dir, 'input.txt')
      const m4aPath = join(dir, 'out.m4a')
      await writeFile(inputPath, clean, { mode: 0o600 })

      try {
        await runChild(
          '/usr/bin/say',
          [
            '-v',
            voiceArg,
            '-r',
            String(rate),
            '--file-format=m4af',
            '--data-format=aac',
            '-o',
            m4aPath,
            '-f',
            inputPath,
          ],
          { timeout: 15_000, signal },
          runner,
        )
      } catch (err) {
        if (err.aborted || signal?.aborted) throw err
        // Fallback for any voice that requires AIFF -> afconvert AAC
        const aiffPath = join(dir, 'out.aiff')
        await runChild(
          '/usr/bin/say',
          ['-v', voiceArg, '-r', String(rate), '-o', aiffPath, '-f', inputPath],
          { timeout: 15_000, signal },
          runner,
        )
        await runChild(
          '/usr/bin/afconvert',
          ['-f', 'm4af', '-d', 'aac', aiffPath, m4aPath],
          { timeout: 10_000, signal },
          runner,
        )
      }

      const audio = await readFile(m4aPath)
      check(audio.length > 0, '语音合成输出为空。', 500)
      return { audio, contentType: 'audio/mp4', voice: voiceArg, chars: clean.length }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })
}

/**
 * Transcribe a validated 16kHz 16-bit mono PCM WAV buffer via local `Soul Stack Voice.app`.
 */
export async function transcribeWav({ buffer, language = 'zh-CN' }, { runner = execFile } = {}) {
  const wav = validateWav(buffer)
  if (wav.tooShort) {
    return { text: '', onDevice: true, durationMs: Math.round(wav.durationSec * 1000) }
  }
  const safeLocale = VOICE_LANGUAGES.includes(language) ? language : 'zh-CN'

  return withTranscribeSlot(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'soulstack-wav-'))
    try {
      const wavPath = join(dir, 'utterance.wav')
      await writeFile(wavPath, buffer, { mode: 0o600 })
      const reply = await invokeVoiceHelper(
        { action: 'transcribe', audioPath: wavPath, locale: safeLocale },
        25_000,
        runner,
      )
      if (reply.status === 'denied' || reply.status === 'unknown') {
        check(false, reply.detail || '请先授权 macOS 语音识别权限。', 403)
      }
      if (reply.status === 'timeout') {
        check(false, reply.detail || '本机语音识别超时，请重试。', 504)
      }
      check(reply.status === 'ok', reply.detail || '本机语音识别失败。', 502)
      return {
        text: normalizeVoiceTranscript(reply.text || ''),
        onDevice: Boolean(reply.onDevice),
        durationMs: Math.round(wav.durationSec * 1000),
      }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })
}
