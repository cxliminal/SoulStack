import { speakerFor } from '../shared/speech.mjs'
// An optional second, local pass over one saved audio block. The decoder
// has no access to names, speaker profiles, prior blocks or the transcript.
// Use its words only to check agreement and locate changes of speaker.
const compact = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
function agrees(a, b, turns) {
  if (!b.length || a.length * b.length > 4000000 || b.length < 0.58 * a.length || b.length > 1.5 * a.length)
    return false
  const row = new Uint16Array(b.length + 1)
  for (const x of a) {
    let diag = 0
    for (let i = 1; i < row.length; i++) {
      const prev = row[i]
      row[i] = x === b[i - 1] ? diag + 1 : Math.max(row[i - 1], prev)
      diag = prev
    }
  }
  if (row[b.length] < 0.6 * Math.max(a.length, b.length)) return false
  if (b.length <= 1.42 * a.length) return true
  // Parallel voices can produce more words than the mono decoder.
  // Consider their times only with strong coverage of the first pass
  // and at least three distinct, sustained interruptions.
  if (row[b.length] < 0.88 * a.length) return false
  let overlaps = 0
  for (const [i, turn] of turns.entries()) {
    for (let j = 0; j < i; j++) {
      const previous = turns[j]
      if (previous.speaker === turn.speaker || Math.min(previous.end, turn.end) - turn.start < 0.3) continue
      if (++overlaps >= 3) return true
      break
    }
  }
  return false
}

// Split an unedited row only at a unique, punctuated handoff. Both sides
// need independent lexical and timing support. The second pass contributes
// no words or punctuation, and its text never leaves this function's caller.
function splitTurns(row, turns, words) {
  const { text, startMs, endMs, reviewReason } = row
  if (
    row.originalText !== text ||
    row.alternativeText ||
    reviewReason?.split(' · ').some((r) => r && !['多人声音交叠', '声源不清', '短发言'].includes(r))
  )
    return [row]
  const stops = Array.from(
    text.matchAll(/[，。！？；,.!?;]+[”’」』]*\s*/gu),
    (m) => m.index + m[0].length,
  ).filter((pos) => pos < text.length)
  if (!stops.length) return [row]
  const body = compact(text)
  const result = []
  let from = 0,
    start = startMs,
    speaker
  for (let i = 1; i < turns.length; i++) {
    const a = turns[i - 1],
      b = turns[i]
    if (
      a.speaker === b.speaker ||
      a.start >= b.start ||
      a.end >= b.end ||
      a.end - b.start > 0.25 ||
      b.start - a.end > 2
    )
      continue
    const duration = (t) => Math.min(endMs, t.end * 1000) - Math.max(start, t.start * 1000)
    if (duration(a) < 350 || duration(b) < 350) continue
    const left = words[i - 1].slice(-3),
      right = words[i].slice(0, 3)
    if (left.length < 3 || right.length < 3 || (/\d$/u.test(left) && /^\d/u.test(right))) continue
    const match = left + right
    if (!body.includes(match) || body.indexOf(match) !== body.lastIndexOf(match)) continue
    const cut = stops.find(
      (pos) =>
        pos > from &&
        compact(text.slice(from, pos)).endsWith(left) &&
        compact(text.slice(pos)).startsWith(right),
    )
    if (!cut) continue
    if (speaker !== undefined && speaker !== a.speaker) return [row]
    const time = Math.round(500 * (a.end + b.start))
    if (time < start + 350 || time > endMs - 350) return [row]
    const part = text.slice(from, cut)
    result.push({ ...row, startMs: start, endMs: time, speaker: a.speaker, text: part, originalText: part })
    speaker = b.speaker
    start = time
    from = cut
  }
  if (!result.length) return [row]
  const tail = text.slice(from)
  result.push({ ...row, startMs: start, speaker, text: tail, originalText: tail })
  // Reject the entire change when another voice dominates any output.
  for (const part of result) {
    const voice = speakerFor(part.startMs / 1000, part.endMs / 1000, turns)
    if (voice.speaker !== part.speaker) return [row]
    part.reviewReason = voice.reviewReason || (part.endMs - part.startMs < 480 ? '短发言' : '')
  }
  return result
}

function timeline(raw, duration, rows, source) {
  if (typeof raw !== 'string' || raw.length > 12000) return
  const turns = [],
    words = []
  let at = 0
  for (const match of raw.matchAll(
    /\[(\d{1,3}(?:\.\d{1,4})?)\]\s*\[S(\d{1,2})\]\s*([^\[\]]+?)\s*\[(\d{1,3}(?:\.\d{1,4})?)\]/gu,
  )) {
    if (raw.slice(at, match.index).trim()) return
    const start = Number(match[1]),
      speaker = Number(match[2]),
      end = Number(match[4])
    if (
      speaker < 1 ||
      speaker > 32 ||
      !(start < duration && end > start) ||
      end > duration + 0.25 ||
      start < (turns.at(-1)?.start || 0) ||
      !compact(match[3])
    )
      return
    turns.push({ start, end: Math.min(end, duration), speaker })
    words.push(compact(match[3]))
    at = match.index + match[0].length
  }
  if (
    raw.slice(at).trim() ||
    new Set(turns.map((t) => t.speaker)).size < 2 ||
    !agrees(source, words.join(''), turns)
  )
    return
  // Compare the union of the proposed intervals against the actual
  // speech-bearing rows. Count simultaneous voices only once.
  let total = 0,
    covered = 0
  for (const row of rows) {
    let left = row.startMs
    total += row.endMs - left
    for (const t of turns) {
      const a = Math.max(left, t.start * 1000)
      const b = Math.min(row.endMs, t.end * 1000)
      if (b > a) {
        covered += b - a
        left = b
      }
    }
  }
  if (!total || covered < total * 0.72) return
  const assigned = attributeRows(rows, turns)
  return { turns, rows: assigned.flatMap((row) => splitTurns(row, turns, words)) }
}
export async function reviewSpeakers(samples, rows, options, read) {
  if (
    !options.speakerReview ||
    !options.precision ||
    options.speakers ||
    options.trackWords ||
    options.separateInputs ||
    options.preview ||
    options.caption ||
    !['zh', 'zh-en'].includes(options.language) ||
    rows.length < 2 ||
    samples.length < 16 * 16000 ||
    samples.length > 180 * 16000
  )
    return
  const source = compact(rows.map((r) => r.originalText).join(''))
  if ((source.match(/\p{Script=Han}/gu) || []).length < Math.max(10, 0.5 * source.length)) return
  try {
    const pcm = Int16Array.from(samples, (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32768))))
    const result = await read({ pcm, speakerReview: true })
    return timeline(result?.text, samples.length / 16000, rows, source)
  } catch {
    // An optional model must never discard the first pass.
  }
}

// Match local speaker IDs with the rest of this block. An ambiguous
// interruption can borrow a well-supported identity only when that
// person also overlaps this line, or the new timeline has a gap.
export function attributeRows(rows, turns) {
  if (!turns) return rows
  const proposed = rows.map((r) => speakerFor(r.startMs / 1000, r.endMs / 1000, turns))
  const byVoice = Map.groupBy(rows.keys(), (i) => rows[i].speaker)
  return rows.map((row, i) => {
    let { speaker, reviewReason } = proposed[i]
    const alerts = (row.reviewReason || '').split(' · ').filter(Boolean)
    if (
      row.speaker >= 0 &&
      reviewReason &&
      !alerts.includes('多人声音交叠') &&
      !alerts.includes('声源不清')
    ) {
      const support = new Map()
      let total = 0
      for (const j of byVoice.get(row.speaker)) {
        const other = proposed[j].speaker
        if (j === i || other < 0) continue
        const ms = rows[j].endMs - rows[j].startMs
        total += ms
        support.set(other, (support.get(other) || 0) + ms)
      }
      for (const [person, ms] of support) {
        if (ms < 3000 || ms < 0.8 * total) continue
        if (
          speaker < 0 ||
          turns.some((t) => t.speaker === person && t.start * 1000 < row.endMs && t.end * 1000 > row.startMs)
        )
          speaker = person
      }
    }
    if (reviewReason && !alerts.includes(reviewReason)) alerts.unshift(reviewReason)
    return { ...row, speaker, reviewReason: alerts.join(' · ') }
  })
}
