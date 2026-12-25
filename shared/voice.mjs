export const VOICE_STT_ENGINES = ['browser', 'macos', 'local']
export const VOICE_TTS_ENGINES = ['macos', 'browser', 'off']
export const VOICE_LANGUAGES = ['zh-CN', 'en-US']
export const VOICE_MODES = ['handsfree', 'ptt']

export const DEFAULT_VOICE_CONFIG = {
  sttEngine: 'browser',
  ttsEngine: 'macos',
  language: 'zh-CN',
  mode: 'handsfree',
  silenceMs: 1400,
  ttsVoice: 'Tingting',
  ttsRate: 195,
  bargeIn: true,
  voiceApproveLowRisk: false,
}

export const VOICE_WAV_LIMIT_BYTES = 4 * 1024 * 1024 // 4 MB (60s 16kHz 16-bit mono ≈ 1.92 MB)
export const VOICE_TTS_MAX_CHARS = 1500

/**
 * Clean text for safe, natural spoken TTS playback.
 * Strips null bytes, control chars, macOS `say` embedded speech commands (`[[...]]`),
 * Markdown syntax, fenced code blocks, and raw URLs.
 */
export function sanitizeSpeechText(raw) {
  if (typeof raw !== 'string') return ''
  let text = raw
    .replace(/\u0000/g, '')
    .replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    // Strip macOS `say` embedded speech commands such as [[slnc 600000]], [[inpt PHON]], [[rate 50]]
    .replace(/\[\[[\s\S]*?\]\]/g, ' ')
    .replace(/\[\[|\]\]/g, ' ')
    // Replace code fences and inline code
    .replace(/```[\s\S]*?```/g, ' 代码段 ')
    .replace(/`([^`]+)`/g, '$1')
    // Replace Markdown links [label](url) -> label, bare URLs -> 链接
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|file:\/\/)[^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' 网页链接 ')
    // Strip Markdown heading/list/emphasis markers
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (text.length > VOICE_TTS_MAX_CHARS) {
    text = text.slice(0, VOICE_TTS_MAX_CHARS).trim()
  }
  return text
}

/**
 * Split cleaned speech text into natural short chunks (<= 140 chars) for low-latency TTS pipelining.
 */
export function splitSpeechSentences(raw) {
  const clean = sanitizeSpeechText(raw)
  if (!clean) return []
  const rough = clean
    .split(/(?<=[。！？!?；;\n])/)
    .map((s) => s.trim())
    .filter(Boolean)

  const chunks = []
  let buffer = ''
  for (const part of rough) {
    if (!buffer) {
      buffer = part
    } else if (buffer.length + part.length <= 95) {
      buffer += ' ' + part
    } else {
      chunks.push(buffer)
      buffer = part
    }
    while (buffer.length > 140) {
      let cut = buffer.lastIndexOf('，', 140)
      if (cut < 40) cut = buffer.lastIndexOf(',', 140)
      if (cut < 40) cut = buffer.lastIndexOf(' ', 140)
      if (cut < 40) cut = 140
      chunks.push(buffer.slice(0, cut).trim())
      buffer = buffer.slice(cut).trim()
    }
  }
  if (buffer) chunks.push(buffer)
  return chunks.filter(Boolean)
}

/**
 * Normalize Chinese ASR spacing quirks BEFORE sending to /api/chat so time resolution
 * (e.g. "明天晚上 8 点" -> "明天晚上8点") and verbatim evidence matching stay consistent.
 */
export function normalizeVoiceTranscript(raw) {
  if (typeof raw !== 'string') return ''
  return raw
    .normalize('NFKC')
    .replace(/\u0000/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([\u4e00-\u9fa5])\s+(\d)/g, '$1$2')
    .replace(/(\d)\s+([\u4e00-\u9fa5])/g, '$1$2')
    .replace(/([\u4e00-\u9fa5])\s+([\u4e00-\u9fa5])/g, '$1$2')
    .replace(/(\d)\s*[:：]\s*(\d)/g, '$1:$2')
}

/**
 * Strict eligibility check for optional visual-code voice approval:
 * ONLY allows a single pending non-destructive create/complete proposal with no duplicates,
 * no dependencies, and not touching sensitive person/relation records.
 */
export function canVoiceConfirmProposals(proposals = []) {
  const pending = (proposals || []).filter((p) => p.status === 'pending' || p.status === 'waiting')
  if (pending.length !== 1) return { eligible: false, reason: '存在多项提案，请在屏幕上逐项核对确认。' }
  const [p] = pending
  if (p.status !== 'pending') return { eligible: false, reason: '该提案等待关联操作，请在屏幕确认。' }
  if (!['create', 'complete'].includes(p.op)) {
    return { eligible: false, reason: '修改、取消或删除类操作需手动点击确认。' }
  }
  if (!['task', 'project', 'milestone'].includes(p.kind)) {
    return { eligible: false, reason: '这类数据需要在屏幕上核对并确认。' }
  }
  if (
    p.guards?.conflicts?.length ||
    p.guards?.attachmentIds?.length ||
    p.changes?.repeatRule ||
    p.before?.seriesId ||
    p.changes?.notifyChannelIds
  ) {
    return { eligible: false, reason: '存在冲突、关联附件、重复安排或指定推送通道，需手动核对确认。' }
  }
  if (p.dependsOn) {
    return { eligible: false, reason: '存在依赖关联的提案，请在屏幕上确认。' }
  }
  if (p.guards?.duplicates?.length) {
    return { eligible: false, reason: '存在同名或重复待办提示，请在屏幕上确认。' }
  }
  return { eligible: true, proposal: p, reason: null }
}

/**
 * Generate a visual confirmation cue. It never enters the prompt or TTS output.
 */
export function generateVoiceCode() {
  const [n] = crypto.getRandomValues(new Uint32Array(1))
  return String(10 + (n % 90))
}

const ZH_DIGITS = {
  零: '0',
  〇: '0',
  一: '1',
  幺: '1',
  二: '2',
  两: '2',
  三: '3',
  四: '4',
  五: '5',
  六: '6',
  七: '7',
  八: '8',
  九: '9',
}

function normalizeSpokenDigits(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(/[零〇一幺二两三四五六七八九]/g, (c) => ZH_DIGITS[c] || c)
    .replace(/[\s，。！？,.!?]/g, '')
}

/**
 * Match a spoken confirmation/rejection against the one-time 2-digit visual code.
 */
export function matchVoiceDecision(transcript, expectedCode) {
  const clean = normalizeSpokenDigits(transcript).replace(
    /([1-9]?)十([1-9]?)/g,
    (_, tens, units) => (tens || '1') + (units || '0'),
  )
  if (!clean) return null
  if (/^(?:拒绝|拒绝提案|取消提案|不要执行|不同意|全部拒绝|算了不要)$/.test(clean)) {
    return 'reject'
  }
  if (expectedCode && /^\d{2}$/.test(expectedCode)) {
    const approvePattern = new RegExp(`^(?:确认码|确认|批准|同意|确认批准|通过)?${expectedCode}(?:号)?$`)
    if (approvePattern.test(clean) && clean.length <= 8) return 'approve'
  }
  return null
}

// A misheard code must never become a chat message. Keep the current approval active.
export function resemblesVoiceDecision(text) {
  const clean = normalizeSpokenDigits(text)
  return /^(?:(?:确认码?|批准|同意|确认批准|通过)(?:是)?[0-9十]*|[0-9十]{1,4})号?$/.test(clean)
}

export function describeVoiceDecisions(results) {
  const labels = {
    executed: '已执行',
    rejected: '已拒绝',
    waiting: '等待依赖',
    failed: '执行失败',
    skipped: '已跳过',
    unknown: '结果未确认',
  }
  const counts = new Map()
  for (const result of results || []) {
    const key = result?.skipped
      ? 'skipped'
      : Object.hasOwn(labels, result?.status)
        ? result.status
        : 'unknown'
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  if (!counts.size) return '未收到审批结果，请在屏幕上核对。'
  return [...counts].map(([key, n]) => `${labels[key]} ${n} 项`).join('，') + '。'
}

/**
 * Build a standard 44-byte RIFF/WAVE 16kHz 16-bit mono PCM buffer from Int16Array samples.
 */
export function encodeWav16k(int16Samples) {
  const sampleRate = 16000
  const numChannels = 1
  const bitsPerSample = 16
  const dataBytes = int16Samples.length * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeStr = (offset, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM fmt chunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * numChannels * (bitsPerSample / 8), true)
  view.setUint16(32, numChannels * (bitsPerSample / 8), true)
  view.setUint16(34, bitsPerSample, true)
  writeStr(36, 'data')
  view.setUint32(40, dataBytes, true)
  let pos = 44
  for (let i = 0; i < int16Samples.length; i++) {
    view.setInt16(pos, int16Samples[i], true)
    pos += 2
  }
  return new Uint8Array(buffer)
}
