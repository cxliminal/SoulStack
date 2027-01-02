import { quietCut, speechTerms } from '../shared/speech.mjs'
import { measuredQuantities } from '../shared/speech-numbers.mjs'
import { VoiceActivity, meetingGate } from '../shared/voice-activity.mjs'
import { preciseText, vocabulary } from './speech-reading.mjs'
import { changesDecision } from './meeting-proof.mjs'

// Recut a single input, after the speaker pass, using two different
// acoustic boundaries. The original speaker timeline always owns the text.
export function passageWindows(pcm) {
  const even = []
  const limit = 20 * 16000
  for (let start = 0; start < pcm.length;) {
    let end = Math.min(pcm.length, start + limit)
    if (end < pcm.length) {
      const remaining = pcm.length - start
      const target = start + Math.floor(remaining / Math.ceil(remaining / limit))
      end = quietCut(pcm, Math.max(start + 48000, target - 45000), Math.min(target + 32000, end), target)
    }
    even.push({ start, end })
    start = end
  }
  const gate = new VoiceActivity()
  // FFmpeg has already high-pass filtered the entire input.
  const options = { ...meetingGate, maximum: 14000, preview: false, highpass: false, quietSilence: 0 }
  const gated = []
  function take(frame, through) {
    if (frame?.event !== 'final') return
    const end = through - (frame.carryMs || 0) * 16
    gated.push({ start: end - frame.samples.length, end })
  }
  for (let i = 0; i < pcm.length; i += 320) {
    const frame = pcm.subarray(i, i + 320)
    let power = 0
    for (const x of frame) power += x * x
    take(gate.push({ pcm: frame, rms: Math.sqrt(power / frame.length) / 32768 }, options), i + frame.length)
  }
  take(gate.finish(), pcm.length)
  return [even, gated]
}

const letters = /[\p{L}\p{N}]/gu
const compact = (text) => (text.match(letters) || []).join('')
const protectedWord = /[零〇幺一二两三四五六七八九十百千万亿兆半第不没非否无未别勿]/u

// Each odd slot is the hearing aligned to one character of the first
// pass. Each even slot is a possible insertion before the next character.
// Only one <=180 s block is ever compared. Refuse very divergent texts.
function align(source, hypothesis) {
  const n = source.length,
    m = hypothesis.length
  const width = m + 1
  if (!n || !m || (n + 1) * width > 4000000 || Math.abs(n - m) > n * 0.38) return
  const cost = new Uint16Array((n + 1) * width)
  for (let j = 1; j <= m; j++) cost[j] = j
  for (let i = 1; i <= n; i++) {
    let k = i * width
    cost[k] = i
    for (let j = 1; j <= m; j++) {
      k++
      cost[k] = Math.min(
        cost[k - 1] + 1,
        cost[k - width] + 1,
        cost[k - width - 1] + Number(source[i - 1] !== hypothesis[j - 1]),
      )
    }
  }
  if (cost.at(-1) > n * 0.38) return
  const slots = Array(n * 2 + 1).fill('')
  let i = n,
    j = m
  while (i || j) {
    const k = i * width + j
    if (i && j && cost[k] === cost[k - width - 1] + Number(source[i - 1] !== hypothesis[j - 1])) {
      slots[2 * i - 1] = hypothesis[--j]
      i--
    } else if (i && cost[k] === cost[k - width] + 1) i--
    else slots[2 * i] = hypothesis[--j] + slots[2 * i]
  }
  return slots
}

// Agreement on whole contiguous edits is essential. Taking individual
// characters from different hearings can turn two readings into a third
// that none of the recognizers heard.
export function contextReading(rows, passages, proof = [], terms = '', retried = false) {
  const chars = []
  for (const [index, row] of rows.entries()) {
    for (const match of row.originalText.matchAll(letters))
      chars.push({ index, at: match.index, token: match[0] })
  }
  const source = chars.map((c) => c.token)
  const [first, second] = passages.map((t) => align(source, Array.from(compact(t))))
  if (!first || !second) return rows
  const originals = source.flatMap((c) => ['', c]).concat('')
  const witnesses = [0, 1].map((i) =>
    align(source, Array.from(proof.map((pair) => compact(pair[i] || '')).join(''))),
  )
  const hints = [...vocabulary(terms).split('、'), ...speechTerms(terms).flat()].filter(Boolean)
  const keep = rows.map(
    (row) =>
      row.alternativeText ||
      /待复核|待核对/u.test(row.reviewReason || '') ||
      row.text !== row.originalText ||
      !/^[\p{Script=Han}\p{N}\p{P}\s]+$/u.test(row.text) ||
      hints.some((name) => row.text.includes(name)),
  )
  const edits = []
  const changed = (i) => first[i] !== originals[i] || second[i] !== originals[i]
  for (let i = 1; i < originals.length - 1; i++) {
    if (!changed(i)) continue
    const start = i
    while (i + 1 < originals.length) {
      if (changed(i + 1)) i++
      else if (!originals[i + 1] && i + 2 < originals.length && changed(i + 2)) i += 2
      else break
    }
    const left = chars[Math.floor((start - 1) / 2)]
    const right = chars[Math.floor(i / 2)]
    if (!right || left.index !== right.index || keep[left.index]) continue
    const row = rows[left.index]
    const word = (slots) => slots.slice(start, i + 1).join('')
    const old = word(originals),
      value = word(first)
    if (
      old === value ||
      word(second) !== value ||
      Math.max(old.length, value.length) > 4 ||
      Math.abs(old.length - value.length) > 2 ||
      !/^\p{Script=Han}+$/u.test(old + value) ||
      protectedWord.test(old + value) ||
      compact(row.text).length <= Math.max(2, old.length)
    )
      continue
    const at = left.at + (start % 2 ? 0 : left.token.length)
    const end = right.at + (i % 2 ? right.token.length : 0)
    if (row.originalText.slice(at, end) !== old) continue
    const anchors = [start - (start % 2 ? 2 : 1), i + (i % 2 ? 2 : 1)].filter(
      (k) => k > 0 && k < originals.length,
    )
    if (!anchors.some((k) => first[k] === originals[k] && second[k] === originals[k])) continue
    // After a decoder ran out of words or got stuck, the two long
    // passes alone cannot overrule an independent per-utterance reading.
    if (
      retried &&
      (witnesses.some((w) => w && word(w) === old) ||
        !witnesses.some((w) => w && word(w) === value && anchors.some((k) => w[k] === originals[k])))
    )
      continue
    // A longer replacement needs a further acoustic witness or an
    // occurrence elsewhere in the transcript. No prompt or outside notes.
    const repeated =
      value.length >= 2 &&
      (originals
        .slice(0, start - 1)
        .join('')
        .includes(value) ||
        originals
          .slice(i + 2)
          .join('')
          .includes(value))
    if (
      !repeated &&
      witnesses.every((w) => w && word(w) === old && anchors.some((k) => w[k] === originals[k]))
    )
      continue
    if (!repeated && old.length > 1 && value.length > 1 && !witnesses.some((w) => w && word(w) === value))
      continue
    edits.push({ index: left.index, at, end, value })
  }
  const next = rows.slice()
  for (const { index, at, end, value } of edits.reverse()) {
    const row = next[index]
    let left = row.originalText.slice(0, at)
    let right = row.originalText.slice(end)
    if (!value) {
      // A removed hesitation may own a leading or duplicated pause.
      if (!left) right = right.replace(/^[，、；。！？,.!?]+/u, '')
      else if (/^[，、；。！？,.!?]/u.test(right)) left = left.replace(/[，、；,]+$/u, '')
    }
    const text = left + value + right
    if (!compact(text) || hints.some((name) => text.includes(name))) continue
    if (changesDecision(row.originalText, text)) continue
    if (measuredQuantities(row.originalText).join('|') !== measuredQuantities(text).join('|')) continue
    next[index] = { ...row, text, originalText: text }
  }
  return next
}

// No hints, no saved context and no new rows. If a passage cannot be
// decoded, the original per-speaker readings are complete on their own.
export async function hearPassages(samples, rows, proof, terms, read) {
  if (samples.length < 16 * 16000 || rows.length < 2 || !rows.some((row) => /\p{Script=Han}/u.test(row.text)))
    return rows
  const pcm = Int16Array.from(samples, (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32768))))
  const passages = []
  let retried = false
  const original = compact(rows.map((row) => row.originalText).join(''))
  for (const windows of passageWindows(pcm)) {
    let heard = ''
    for (const { start, end } of windows) {
      if (!rows.some((r) => Math.min(end, 16 * r.endMs) - Math.max(start, 16 * r.startMs) >= 1600)) continue
      let result
      try {
        result = await read({ pcm: pcm.slice(start, end), language: 'Chinese', passage: true })
      } catch {
        return rows
      }
      if (!result?.fireRedText) return rows
      if (result.fireRedRetried) retried = true
      if (result.fireRedText === '<sil>') continue
      const text = preciseText(result.fireRedText, (end - start) / 16000, '', '')
      if (!text) return rows
      heard += text
    }
    // All edits require agreement between both cuts. An exact match
    // on even one cut means no possible edit, including at boundaries.
    if (!heard || compact(heard) === original) return rows
    passages.push(heard)
  }
  return contextReading(rows, passages, proof, terms, retried)
}
