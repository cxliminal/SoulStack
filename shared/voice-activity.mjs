import { quietCut } from './speech.mjs'

// Both live capture and the offline replay tool use this exact gate.
export const meetingGate = Object.freeze({
  silence: 620,
  quietSilence: 1060,
  maximum: 16000,
  adaptive: false,
  preferPause: true,
  highpass: true,
})

// A 65 Hz high-pass biquad, as in the saved-audio decoder. Keep one
// state per capture lane across phrase boundaries. The MediaRecorder
// stream and the original input frames are never changed.
export function createMeetingFilter() {
  const omega = (2 * Math.PI * 65) / 16000
  const beta = Math.sin(omega) / (2 * 0.707)
  const gain = (1 + Math.cos(omega)) / 2 / (1 + beta)
  const a1 = (2 * Math.cos(omega)) / (1 + beta)
  const a2 = (beta - 1) / (1 + beta)
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0
  return (input) => {
    const pcm = new Int16Array(input.length)
    let energy = 0
    for (let i = 0; i < input.length; i++) {
      const x = input[i]
      const y = gain * (x - 2 * x1 + x2) + a1 * y1 + a2 * y2
      x2 = x1
      x1 = x
      y2 = y1
      y1 = y
      const sample = Math.max(-32768, Math.min(32767, Math.round(y)))
      pcm[i] = sample
      energy += sample * sample
    }
    return { pcm, rms: pcm.length ? Math.sqrt(energy / pcm.length) / 32768 : 0 }
  }
}

// The frame clock, including silence, is the source of truth. A suspended
// WebView, layout work or a slow model must not cut a speaker off prematurely.
export function joinPcm(frames, limit = 16000 * 60) {
  const length = Math.min(
    limit,
    frames.reduce((sum, f) => sum + f.length, 0),
  )
  const result = new Int16Array(length)
  let at = length
  for (let i = frames.length - 1; i >= 0 && at; i--) {
    const n = Math.min(at, frames[i].length)
    at -= n
    result.set(frames[i].subarray(frames[i].length - n), at)
  }
  return result
}

const canonical = (text) =>
  String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{N}\p{L}]/gu, '')
export function turnSilence(text, limit = 1400) {
  const clean = canonical(text)
  if (!clean) return limit
  if (
    /(那个|就是说|然后|嗯+|额+|让我想想|想一下|怎么说|还有|因为|就是|比如|但是|所以|首先|不对|其实|那个什么|and|so|well|um|because|letmethink)$/.test(
      clean,
    )
  )
    return Math.min(5000, Math.max(2200, limit * 1.6))
  if (/[?？!！]$/.test(text.trim()) || /(吗|呢|几点|多少|怎么样|可以了|谢谢|好了|完毕|thankyou)$/.test(clean))
    return Math.max(440, limit * 0.55)
  if (voiceDirective(clean)) return Math.max(440, limit * 0.48)
  if (/[。.]$/.test(text.trim())) return Math.max(550, limit * 0.58)
  return limit
}

export function voiceDirective(text) {
  const s = canonical(text)
  if (
    /^(请)?(稍等(一下)?|等一下|等等|先?等一等|等会儿?|等我一下|先停一下|暂停(一下|播报)?|停一下|先别说(话)?|停|stop|holdon|wait|onemoment|pause)$/.test(
      s,
    )
  )
    return 'hold'
  if (/^(请)?(继续(说|播报)?|接着说|goon|continue)$/.test(s)) return 'continue'
  if (/^(请)?(重复一遍|再说一遍|重播|再讲一次|saythatagain|repeat)$/.test(s)) return 'repeat'
  if (/^(请)?(语速|说)?慢(一)?点(儿)?(说)?$|^slowdown$/.test(s)) return 'slower'
  if (/^(请)?(语速|说)?快(一)?点(儿)?(说)?$|^speedup$/.test(s)) return 'faster'
  return ''
}

export function shouldInterrupt(text, playing = '') {
  const s = canonical(text)
  const echo = canonical(playing)
  if (!s || /^(啊+|哦+|嗯+|呃+|噢+|哎+|唔+|uh|um|hmm+|mhm)$/.test(s)) return false
  if (echo.includes(s)) return false
  if (voiceDirective(s)) return true
  if (s.length < 2) return false
  // Also reject a slightly misrecognized stretch of the current TTS audio.
  if (s.length >= 4 && echo.length) {
    let same = 0
    for (let i = 1; i < s.length; i++) if (echo.includes(s.slice(i - 1, i + 1))) same++
    if (same / (s.length - 1) >= 0.72) return false
  }
  return true
}

export class VoiceActivity {
  constructor() {
    this.noise = 0.00045
    this.levels = []
    this.generation = 0
    this.reset()
  }
  reset() {
    this.generation++
    this.buffer = []
    this.pre = []
    this.frames = 0
    this.rise = 0
    this.quiet = 0
    this.voiced = 0
    this.peakLevel = 0
    this.candidate = null
    this.lastPartial = 0
    this.partial = ''
    this.active = false
    this.interrupt = false
  }
  push(
    { pcm, rms },
    {
      silence = 1400,
      quietSilence = 0,
      maximum = 59000,
      preview = true,
      previewMs = 850,
      interrupt = false,
      adaptive = true,
      preferPause = false,
      highpass = false,
    } = {},
  ) {
    if (!pcm?.length) return
    if (highpass) {
      this.highpass ??= createMeetingFilter()
      const filtered = this.highpass(pcm)
      pcm = filtered.pcm
      rms = filtered.rms
    }
    const ms = pcm.length / 16
    // Estimate the room tone even when the first audio is an already
    // running fan. Learn a raised floor only from a steady run, so a quiet
    // distant microphone needn't exceed the level of a nearby speaker.
    this.levels.push(rms)
    if (this.levels.length > 16) this.levels.shift()
    const sorted = this.levels.toSorted((a, b) => a - b)
    const low = sorted[Math.floor(sorted.length * 0.12)]
    const high = sorted[Math.floor(sorted.length * 0.88)]
    const waiting = !this.active || !!this.candidate
    if (this.levels.length >= (waiting ? 6 : 14) && high < low * 1.32) {
      this.noise = Math.min(0.09, low)
    } else if (low < this.noise) this.noise = Math.max(0.0001, low)
    // Near a pause in faint speech, a small fluctuation of the room
    // tone should not keep the microphone open until the 16 s cap.
    const weak = !adaptive && quietSilence > silence && this.peakLevel < 0.007
    const threshold = waiting ? 2.12 : weak && this.quiet >= 240 ? 1.6 : 1.48
    const level = Math.max(interrupt ? 0.0012 : 0.00038, this.noise * threshold)
    const loud = rms > level
    if (waiting) {
      this.pre.push(pcm)
      if (this.pre.length > Math.ceil(520 / ms)) this.pre.shift()
      this.rise = loud ? this.rise + ms : Math.max(0, this.rise - ms * 1.6)
      // Once the normal endpoint is reached, require a fresh onset.
      // A click or steady noise must not keep extending the same sentence.
      if (this.candidate) this.candidate.ms += ms
      if (this.levels.length < 6 || this.rise < (interrupt ? 100 : 60)) {
        if (!this.candidate || this.candidate.ms < this.candidate.wait) return
        const { pre, rise } = this
        const frame = this.finish()
        this.pre = pre
        this.rise = rise
        return frame
      }
      this.active = true
      this.interrupt = interrupt
      this.voiced += this.rise
      this.peakLevel = Math.max(this.peakLevel, rms)
      this.quiet = 0
      this.buffer = this.candidate ? [this.candidate.samples, ...this.pre] : this.pre
      this.candidate = null
      this.pre = []
      this.frames = this.buffer.reduce((sum, f) => sum + f.length, 0)
      return { event: 'start' }
    }
    this.frames += pcm.length
    this.buffer.push(pcm)
    this.peakLevel = Math.max(this.peakLevel, rms)
    this.quiet = loud ? 0 : this.quiet + ms
    if (loud) this.voiced += ms
    const duration = this.frames / 16
    const needed = adaptive ? turnSilence(this.partial, silence) : silence
    // quietCut uses 10 ms steps. A retained half-frame can otherwise
    // overshoot the 16 s caption path and get decoded as a dictation.
    const expired = duration >= maximum || (preferPause && duration + ms > maximum)
    if (this.quiet >= needed || (expired && preferPause && this.quiet >= 300)) {
      const wait = Math.min(520, quietSilence - silence)
      // A quiet, short fragment may be the first half of a phrase.
      // Keep the original endpoint during the bounded lookahead.
      if (weak && duration + wait < maximum && this.voiced >= 200 && duration <= 4500) {
        this.candidate = { samples: joinPcm(this.buffer), ms: 0, wait }
        this.rise = 0
        return { event: 'candidate', samples: this.candidate.samples }
      }
      return this.finish(expired)
    }
    if (expired) {
      const frame = this.finish(true)
      if (!preferPause || !frame.samples || duration < 4000) return frame
      // A meeting can run for minutes without 620 ms of silence. Pick a
      // quieter word boundary and keep the entire lookahead for the next line.
      const { samples } = frame
      const cut = quietCut(samples, samples.length - 40000, samples.length - 4800, samples.length)
      if (cut === samples.length) return frame
      this.buffer = [samples.slice(cut)]
      this.frames = samples.length - cut
      this.active = true
      this.quiet = Math.min(frame.quiet, this.frames / 16)
      this.voiced = this.frames / 16 - this.quiet
      return {
        ...frame,
        samples: samples.slice(0, cut),
        duration: cut / 16,
        quiet: 0,
        carryMs: this.frames / 16,
      }
    }
    // Preserve the start-up cadence and conversational interruption timing.
    // Only continuous speech uses the meeting-specific preview interval.
    const delay = this.interrupt ? 300 : this.lastPartial < 5000 ? 850 : previewMs
    if (preview && this.voiced >= 160 && duration - this.lastPartial >= delay && this.quiet < 380) {
      this.lastPartial = duration
      return {
        event: 'partial',
        samples: joinPcm(this.buffer, preferPause ? maximum * 16 : 16000 * 9),
        generation: this.generation,
        interrupt: this.interrupt,
      }
    }
  }
  finish(expired = false) {
    const candidate = this.candidate
    const result =
      this.active && this.voiced >= 120
        ? {
            event: 'final',
            samples: candidate?.samples ?? joinPcm(this.buffer),
            interrupt: this.interrupt,
            duration: this.frames / 16,
            quiet: this.quiet,
            ...(candidate && { carryMs: candidate.ms }),
            expired,
          }
        : { event: 'empty' }
    this.reset()
    return result
  }
}
