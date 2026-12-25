// Deterministic substitutions only. Never infer a name or silently rewrite
// quantities from the project context. Keep the engine transcript alongside it.
export function speechTerms(input = '') {
  const pairs = []
  for (const line of input.split(/\n|；|;/)) {
    const [from, to, extra] = line.split(/=>|=|→/).map((s) => s.trim())
    if (from && to && !extra && from.length <= 60 && to.length <= 80 && from !== to) pairs.push([from, to])
    if (pairs.length === 48) break
  }
  return pairs.sort(([a], [b]) => b.length - a.length)
}
export function correctSpeech(text, terms) {
  const pairs = new Map(speechTerms(terms))
  if (!pairs.size) return text
  const pattern = Array.from(pairs.keys(), (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  return text.replace(new RegExp(pattern, 'gu'), (match) => pairs.get(match))
}

export const speechTargets = { 英语: 'en-US', 日语: 'ja-JP', 韩语: 'ko-KR', 粤语: 'zh-HK' }
export const practiceLanguages = { 英语: 'en', 日语: 'ja', 韩语: 'ko', 粤语: 'yue' }

export const audioLanguages = {
  'zh-en': 'auto',
  zh: 'zh',
  en: 'en',
  ja: 'ja',
  yue: 'yue',
  ko: 'ko',
  'zh-CN': 'auto',
  'en-US': 'en',
}

// Adjacent speakers often overlap at a handoff. Cut once inside that
// overlap, flag the affected pieces and keep their timestamps disjoint.
// A short interjection fully nested in a larger turn cannot be isolated
// from mono audio. Keep the outer voice, with an overlap warning.
export function turnPieces(ranges, turns, duration) {
  const pieces = []
  for (const range of ranges) {
    let start = range.start
    const end = Math.min(duration, range.end)
    let prev = null
    for (const t of turns) {
      if (t.end <= start || t.start >= end) continue
      if (prev) {
        if (t.end <= prev.end) continue
        if (t.speaker !== prev.speaker) {
          const at = (prev.end + t.start) / 2
          if (at > start + 0.22 && end > at + 0.22 && t.end - prev.end > 0.16) {
            pieces.push({ start, end: at })
            start = at
          }
        }
      }
      prev = t
    }
    if (end > start) pieces.push({ start, end })
  }
  return pieces
}

// Select the strongest temporal match without inventing alternating speakers.
export function speakerFor(start, end, turns) {
  const votes = new Map()
  for (const turn of turns) {
    const seconds = Math.min(end, turn.end) - Math.max(start, turn.start)
    if (seconds > 0) votes.set(turn.speaker, (votes.get(turn.speaker) || 0) + seconds)
  }
  const [best, second] = [...votes].sort((a, b) => b[1] - a[1])
  const conflict =
    !!second &&
    (second[1] > best[1] * 0.22 ||
      turns.some(
        (t) =>
          t.speaker !== best[0] &&
          t.end > start &&
          t.start < end &&
          turns.some(
            (o) =>
              o.speaker === best[0] && Math.min(t.end, o.end, end) - Math.max(t.start, o.start, start) > 0.13,
          ),
      ))
  return {
    speaker: best?.[0] ?? -1,
    reviewReason: !best || best[1] < (end - start) * 0.29 ? '声源不清' : conflict ? '多人声音交叠' : '',
  }
}

// Leave at least 5 seconds for speaker analysis in the following window.
// Prefer a pause near the end. With uninterrupted speech, use the quietest
// 60 ms around the tail instead of slicing at an arbitrary wall clock tick.
export function recordingCut(samples, ranges, rate) {
  const max = samples.length / rate - 5
  const min = max - 25
  let before = 0
  let best = 0
  for (const range of [...ranges, { start: samples.length / rate }]) {
    const end = Math.min(max, range.start - 0.18)
    const start = Math.max(min, before + 0.18)
    if (end >= start) best = Math.round((start + end) * 0.5 * rate)
    before = Math.max(before, range.end)
  }
  if (best) return best
  const span = Math.floor(rate * 0.06)
  let minimum = Infinity
  for (let i = Math.floor(min * rate); i + span <= max * rate; i += span) {
    let energy = 0
    for (let j = i; j < i + span; j++) energy += samples[j] * samples[j]
    if (energy < minimum) {
      minimum = energy
      best = i + Math.floor(span / 2)
    }
  }
  return best || Math.floor(max * rate)
}
