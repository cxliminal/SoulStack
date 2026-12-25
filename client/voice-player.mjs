import { splitSpeechSentences } from '../shared/voice.mjs'

// WKWebView can speak most installed macOS voices immediately. Match both the
// system name and locale. Do not select a network voice or a different accent
// just because it has the same display name.
export function systemVoice(available, voices, id, language) {
  const system =
    voices.find((v) => v.id === id) ||
    voices.find((v) => v.shortName === id && v.locale.replace('_', '-') === language)
  const name = system?.shortName || id
  const locale = system?.locale.replace('_', '-') || language
  const candidates = available.filter(
    (v) => v.localService === true && v.name === name && v.lang.replace('_', '-') === locale,
  )
  return candidates.find((v) => !v.voiceURI?.includes('super-compact')) || candidates[0]
}

export class TTSPlayer {
  constructor(desktop = false) {
    this.desktop = desktop
    this.epoch = 0
    this.audio = null
    this.controllers = new Set()
    this.urls = new Set()
    this.finishClip = null
  }

  stop() {
    this.epoch++
    const finish = this.finishClip
    this.finishClip = null
    for (const ac of this.controllers) {
      try {
        ac.abort()
      } catch {}
    }
    this.controllers.clear()
    if (this.audio) {
      try {
        this.audio.pause()
        this.audio.removeAttribute('src')
        this.audio.load()
      } catch {}
      this.audio = null
    }
    finish?.(false)
    for (const url of this.urls) {
      try {
        URL.revokeObjectURL(url)
      } catch {}
    }
    this.urls.clear()
    try {
      window.speechSynthesis?.cancel()
    } catch {}
  }

  async speak(
    text,
    {
      engine = 'macos',
      voice = 'Tingting',
      rate = 195,
      language = 'zh-CN',
      onStartChunk = null,
      voices = [],
    } = {},
  ) {
    this.stop()
    if (engine === 'off') return { interrupted: false }
    let sentences = splitSpeechSentences(text)
    if (!sentences.length) return { interrupted: false }
    const myEpoch = this.epoch

    if (engine === 'browser' || typeof window === 'undefined') {
      return this.speakBrowser(sentences, { rate, language, myEpoch, onStartChunk })
    }

    if (this.desktop) {
      let apple
      try {
        apple = systemVoice(window.speechSynthesis?.getVoices?.() || [], voices, voice, language)
      } catch {}
      if (apple) {
        const result = await this.speakBrowser(sentences, {
          rate,
          language: apple.lang,
          myEpoch,
          onStartChunk,
          apple,
        })
        if (result.interrupted || myEpoch !== this.epoch) return { interrupted: true }
        if (result.retryFrom === undefined) return result
        // Only retry unspoken sentences when native playback fails to start.
        sentences = sentences.slice(result.retryFrom)
        const start = onStartChunk
        onStartChunk = (text, index) => start?.(text, result.retryFrom + index)
      }
    }

    // Pipeline macOS M4A fetches: fetch next sentence while current sentence plays.
    const fetchChunk = (sentence) => {
      const ac = new AbortController()
      this.controllers.add(ac)
      return fetch('/api/voice/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: JSON.stringify({ text: sentence, voice, rate }),
        signal: AbortSignal.any([ac.signal, AbortSignal.timeout(30000)]),
      })
        .then(async (res) => {
          if (!res.ok) throw new Error('TTS failed')
          const blob = await res.blob()
          if (myEpoch !== this.epoch) return null
          const url = URL.createObjectURL(blob)
          this.urls.add(url)
          return url
        })
        .finally(() => this.controllers.delete(ac))
    }

    let nextPromise = fetchChunk(sentences[0])
    for (let i = 0; i < sentences.length; i++) {
      if (myEpoch !== this.epoch) return { interrupted: true }
      let url = null
      try {
        url = await nextPromise
      } catch {
        if (myEpoch !== this.epoch) return { interrupted: true }
        // Fallback smoothly to browser speechSynthesis for remaining sentences
        return this.speakBrowser(sentences.slice(i), { rate, language, myEpoch, onStartChunk })
      }
      if (myEpoch !== this.epoch) return { interrupted: true }
      if (!url) return this.speakBrowser(sentences.slice(i), { rate, language, myEpoch, onStartChunk })

      // Pre-fetch next chunk while current chunk plays
      if (i + 1 < sentences.length) {
        nextPromise = fetchChunk(sentences[i + 1]).catch(() => null)
      }

      onStartChunk?.(sentences[i], i)
      const finished = await new Promise((resolve) => {
        const audio = new Audio(url)
        this.audio = audio
        const done = (ok) => {
          clearTimeout(deadline)
          if (this.finishClip === done) this.finishClip = null
          audio.onended = audio.onerror = null
          if (this.audio === audio) this.audio = null
          try {
            URL.revokeObjectURL(url)
          } catch {}
          this.urls.delete(url)
          resolve(ok)
        }
        const deadline = setTimeout(() => {
          audio.pause()
          done(false)
        }, 90_000)
        this.finishClip = done
        audio.onended = () => done(true)
        audio.onerror = () => done(false)
        audio.play().catch(() => done(false))
      })
      if (myEpoch !== this.epoch) return { interrupted: true }
      if (!finished) {
        return this.speakBrowser(sentences.slice(i), { rate, language, myEpoch, onStartChunk })
      }
    }
    return { interrupted: myEpoch !== this.epoch }
  }

  async speakBrowser(sentences, { rate, language, myEpoch, onStartChunk, apple }) {
    const synth = window.speechSynthesis
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined')
      return apple ? { retryFrom: 0 } : { interrupted: false }
    const speed = Math.max(0.6, Math.min(1.8, (rate || 195) / 190))
    for (let i = 0; i < sentences.length; i++) {
      if (myEpoch !== this.epoch) return { interrupted: true }
      onStartChunk?.(sentences[i], i)
      let started = false
      const finished = await new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(sentences[i])
        u.lang = language || 'zh-CN'
        u.rate = speed
        if (apple) u.voice = apple
        let startup
        const done = (ok) => {
          clearTimeout(deadline)
          clearTimeout(startup)
          if (this.finishClip === done) this.finishClip = null
          u.onstart = u.onend = u.onerror = null
          resolve(ok)
        }
        const timeout = () => {
          done(false)
          try {
            synth.cancel()
          } catch {}
        }
        const deadline = setTimeout(timeout, 90000)
        if (apple) startup = setTimeout(timeout, 1800)
        this.finishClip = done
        u.onstart = () => {
          started = true
          clearTimeout(startup)
        }
        u.onend = () => done(true)
        u.onerror = () => done(false)
        try {
          synth.speak(u)
        } catch {
          done(false)
        }
      })
      if (myEpoch !== this.epoch) return { interrupted: true }
      if (apple && !finished && !started) return { retryFrom: i }
    }
    return { interrupted: myEpoch !== this.epoch }
  }
}
