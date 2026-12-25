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
    this.lastPartial = 0
    this.partial = ''
    this.active = false
    this.interrupt = false
  }
  push(
    { pcm, rms },
    { silence = 1400, maximum = 59000, preview = true, interrupt = false, adaptive = true } = {},
  ) {
    if (!pcm?.length) return
    const ms = pcm.length / 16
    // Estimate the room tone even when the first audio is an already
    // running fan. Learn a raised floor only from a steady run, so a quiet
    // distant microphone needn't exceed the level of a nearby speaker.
    this.levels.push(rms)
    if (this.levels.length > 16) this.levels.shift()
    const sorted = this.levels.toSorted((a, b) => a - b)
    const low = sorted[Math.floor(sorted.length * 0.12)]
    const high = sorted[Math.floor(sorted.length * 0.88)]
    if (this.levels.length >= (this.active ? 14 : 6) && high < low * 1.32) {
      this.noise = Math.min(0.09, low)
    } else if (low < this.noise) this.noise = Math.max(0.0001, low)
    const level = Math.max(interrupt ? 0.0012 : 0.00038, this.noise * (this.active ? 1.48 : 2.12))
    const loud = rms > level
    if (!this.active) {
      this.pre.push(pcm)
      if (this.pre.length > Math.ceil(520 / ms)) this.pre.shift()
      this.rise = loud ? this.rise + ms : Math.max(0, this.rise - ms * 1.6)
      if (this.levels.length < 6 || this.rise < (interrupt ? 100 : 60)) return
      this.active = true
      this.interrupt = interrupt
      this.voiced = this.rise
      this.buffer = this.pre
      this.pre = []
      this.frames = this.buffer.reduce((sum, f) => sum + f.length, 0)
      return { event: 'start' }
    }
    this.frames += pcm.length
    this.buffer.push(pcm)
    this.quiet = loud ? 0 : this.quiet + ms
    if (loud) this.voiced += ms
    const duration = this.frames / 16
    const needed = adaptive ? turnSilence(this.partial, silence) : silence
    const expired = duration >= maximum
    if (this.quiet >= needed || expired) return this.finish(expired)
    // A short second look matters for brief interjections. Longer speech
    // keeps the normal cadence and there is only one preview in flight.
    const delay = this.interrupt ? 300 : 850
    if (preview && this.voiced >= 160 && duration - this.lastPartial >= delay && this.quiet < 380) {
      this.lastPartial = duration
      return {
        event: 'partial',
        samples: joinPcm(this.buffer, 16000 * 9),
        generation: this.generation,
        interrupt: this.interrupt,
      }
    }
  }
  finish(expired = false) {
    const result =
      this.active && this.voiced >= 120
        ? {
            event: 'final',
            samples: joinPcm(this.buffer),
            interrupt: this.interrupt,
            duration: this.frames / 16,
            quiet: this.quiet,
            expired,
          }
        : { event: 'empty' }
    this.reset()
    return result
  }
}
