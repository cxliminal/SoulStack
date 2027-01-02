// The decoder can return two sentences in one row while the other input
// has a complete turn between them. Use timestamps from the independent
// first pass only to place existing text. No words come from this clock.
const compact = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/[〇零一二三四五六七八九]/gu, (c) =>
      c === '〇' ? '0' : String('零一二三四五六七八九'.indexOf(c)),
    )

export function wordTimes(clock) {
  if (!clock) return
  const { tokens, timestamps, originMs } = clock
  if (
    !Array.isArray(tokens) ||
    !Array.isArray(timestamps) ||
    !Number.isFinite(originMs) ||
    tokens.length > 512 ||
    tokens.length !== timestamps.length
  )
    return
  let previous = 0
  const times = []
  let heard = ''
  for (const [i, token] of tokens.entries()) {
    const time = timestamps[i]
    if (!Number.isFinite(time) || time < previous || typeof token !== 'string') return
    previous = time
    const word = compact(token)
    heard += word
    for (let j = 0; j < word.length; j++) times.push(Math.round(originMs + time * 1000))
  }
  if (heard.length >= 4) return { times, heard }
}

// Residual playback may open the microphone gate before the local
// speaker. Require a unique match to the actual beginning of this row
// AND a matching earlier phrase from the concurrent playback track.
function afterPlayback(row, others, text, heard, times) {
  if (row.inputChannel !== 'mic' || text.length < 4) return
  const anchor = text.slice(0, 4)
  const at = heard.indexOf(anchor)
  if (at < 4 || at !== heard.lastIndexOf(anchor) || text.lastIndexOf(anchor) !== 0) return
  const next = times[at] - 160
  if (next < row.startMs + 400 || next > row.endMs - 300) return
  for (const other of others) {
    if (other.startMs >= times[at] || other.endMs <= times[0]) continue
    const remote = compact(other.text)
    for (let i = 0; i + 4 <= at; i++) {
      const phrase = heard.slice(i, i + 4)
      if (times[i] > other.endMs + 180 || times[i + 3] < other.startMs - 180) continue
      if (remote.includes(phrase) && !text.includes(phrase)) return next
    }
  }
}

// Split only at an existing punctuation mark. Confirm both sides of a
// long acoustic gap in order and require one unique place for the split.
function pause(text, heard, index) {
  const before = heard.slice(index - 3, index)
  const after = heard.slice(index, index + 4)
  const plain = compact(text)
  if (plain.indexOf(after) !== plain.lastIndexOf(after)) return
  const places = []
  for (const found of text.matchAll(/[，。！？；,!?;]\s*/gu)) {
    const at = found.index + found[0].length
    const prefix = compact(text.slice(0, at))
    if (!prefix.slice(-6).includes(before) || !compact(text.slice(at)).startsWith(after)) continue
    places.push(at)
  }
  if (places.length === 1) return places[0]
}

function place(row, readings, others) {
  if (!readings || !others.length || row.alternativeText || row.originalText !== row.text) return [row]
  const { times, heard } = readings
  const text = compact(row.text)
  const next = afterPlayback(row, others, text, heard, times)
  if (next) return [{ ...row, startMs: next }]
  for (let i = 3; i + 3 <= times.length; i++) {
    const startMs = times[i] - 160
    if (times[i] - times[i - 1] < 1400 || startMs > row.endMs - 350 || startMs < row.startMs + 400) continue
    if (!others.some((other) => other.startMs > times[i - 1] && other.startMs < startMs)) continue
    const at = pause(row.text, heard, i)
    if (!at) continue
    const first = row.text.slice(0, at)
    const last = row.text.slice(at)
    return [
      { ...row, text: first, originalText: first, endMs: startMs },
      { ...row, text: last, originalText: last, startMs },
    ]
  }
  return [row]
}

// Only the two known recording inputs use these times. Keep the
// per-token data inside this block and never persist it in the database.
export function placeDialogue(parts) {
  const rows = parts.map(({ clock, ...row }) => row)
  return rows
    .flatMap((row, i) => {
      const others = rows.filter(
        (t) => t.inputChannel !== row.inputChannel && t.startMs < row.endMs && t.endMs > row.startMs,
      )
      return place(row, wordTimes(parts[i].clock), others)
    })
    .sort((a, b) => a.startMs - b.startMs)
}

// A long low-level interval can fool a voice detector into joining two
// different turns on one input. Require a matching gap in the independent
// decoder and clear acoustic evidence on both sides. Return seconds, in
// the same block as the input piece. No samples are removed.
export function wordPause({ start, end }, detector, clock) {
  const reading = wordTimes(clock)
  if (!reading || end - start < 2) return
  const { times } = reading
  const power = (low, high) => {
    const from = Math.max(Math.round(start * 16000), low * 16, 0)
    const to = Math.min(Math.round(end * 16000), high * 16, detector.length)
    if (to <= from) return 0
    let sum = 0
    for (let i = from; i < to; i++) sum += detector[i] ** 2
    return sum / (to - from)
  }
  for (let i = 3; i + 3 <= times.length; i++) {
    const before = times[i - 1],
      after = times[i]
    if (after - before < 1400 || before < start * 1000 - 60 || after > end * 1000 + 60) continue
    const earlier = power(before - 350, before + 350)
    const later = power(after - 180, after + 520)
    const lower = Math.min(earlier, later)
    if (lower < 0.0005 ** 2) continue
    // Keep at least 440 ms before the next word, plus the quiet window.
    for (const cut of [after - 680, after - 1080]) {
      if (cut < before + 600 || cut < start * 1000 + 600 || cut > end * 1000 - 600) continue
      if (power(cut - 240, cut + 240) <= Math.min(0.003 ** 2, lower / 4)) return cut / 1000
    }
  }
}
