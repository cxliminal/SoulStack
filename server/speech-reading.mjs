import { audioLanguages, speechTerms } from '../shared/speech.mjs'
import { voiceDirective } from '../shared/voice-activity.mjs'

const languages = { zh:'Chinese', 'zh-CN':'Chinese', 'zh-en':'Chinese', auto:'Chinese', en:'English', yue:'Cantonese', ja:'Japanese', ko:'Korean' }

// A recognizer may use explicitly supplied spellings, never the conversation,
// other notes, meeting title, action items, identities or expected numbers.
export function vocabulary(terms = '') {
  const spellings = [
    ...speechTerms(terms).map(([,to])=>to),
    ...terms.split(/[\n;；,，、]/u).filter(line => !/[=→]/u.test(line)),
  ]
  const names = new Set()
  let length = 0
  for (const item of spellings) {
    const name = item.trim()
    if (!/^[\p{L}][\p{L}\p{M}\p{N}. +&_-]{1,28}$/u.test(name) || names.has(name)) continue
    if (length + name.length > 180 || names.size >= 24) break
    names.add(name)
    length += name.length
  }
  return [...names].join('、')
}

const words = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{N}\p{L}]/gu,'')

// Generative decoders can occasionally copy a hint or loop on short or
// noisy signals. Do not promote these to commands or meeting evidence.
export function preciseText(value, duration, context, fast) {
  if (typeof value !== 'string' || value.length > 3000 || /<\||\|>/u.test(value)) return ''
  const text = value.trim()
  const clean = words(text)
  if (!clean || clean.length > 26 * duration + 12) return ''
  if (/(.{1,14})\1{6,}/u.test(clean)) return ''
  if (context && clean === words(context) && clean !== words(fast)) return ''
  return text
}

export function recognitionPass({precision,language,terms}, read, interactive = false) {
  const stats = { refined:0, fast:0, fallback:0 }
  const context = precision ? vocabulary(terms) : ''
  async function choose(samples, fast) {
    // No decoder gets to create a transcript from unvoiced input. Keep
    // single-word playback controls on the low-latency path.
    if (!fast) return ''
    if (precision && samples.length <= 480000 && !(interactive && voiceDirective(fast))) {
      const pcm = Int16Array.from(samples, v=> Math.max(-32768,Math.min(32767, Math.round(v*32768))))
      const result = await read({pcm,language:languages[audioLanguages[language]],context})
      const text = preciseText(result?.text, samples.length / 16000, context, fast)
      if (text) {
        stats.refined++
        return text
      }
      if (!result) stats.fallback++
    }
    stats.fast++
    return fast
  }
  function summary() {
    return { ...stats, engine:stats.refined?'Qwen3-ASR 1.7B':'SenseVoice Small' }
  }
  return {choose,summary}
}
