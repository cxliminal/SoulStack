import { changesDecision, droppedQualifier } from './meeting-proof.mjs'
import { compareNumbers, measuredQuantities } from '../shared/speech-numbers.mjs'

export const fireRedFolder = 'fire-red-asr2-int8-v1'

// Compare independent spellings without changing how the speaker's numbers
// are displayed. This deliberately does not interpret amounts or dates.
const digits = '零一二三四五六七八九'
function key(value) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/[零一二三四五六七八九〇幺]/gu, (v) =>
      v === '幺' ? '1' : v === '〇' ? '0' : String(digits.indexOf(v)),
    )
}

// Trace exact character anchors only. Punctuation goes before the following
// matching word. Insertions, deletions and substitutions are never copied
// from the punctuation source. The table is bounded to one short utterance.
function punctuate(text, reference) {
  const a = Array.from(text)
  const b = [],
    stops = []
  for (const char of reference) {
    if (/[\p{L}\p{N}]/u.test(char)) b.push(char)
    else if (/[，、。！？；：,.?!]/u.test(char)) stops[b.length] = char
  }
  if (!stops.length || a.length > 512 || b.length > 512) return text
  const stride = b.length + 1
  const cost = new Uint16Array((a.length + 1) * stride)
  for (let j = 0; j < stride; j++) cost[j] = j
  for (let i = 1; i <= a.length; i++) {
    const offset = i * stride
    cost[offset] = i
    for (let j = 1; j < stride; j++) {
      const k = offset + j
      cost[k] = Math.min(
        cost[k - stride] + 1,
        cost[k - 1] + 1,
        cost[k - stride - 1] + Number(a[i - 1] !== b[j - 1]),
      )
    }
  }
  const marks = []
  let i = a.length,
    j = b.length
  while (i && j) {
    const k = i * stride + j
    if (a[i - 1] === b[j - 1]) {
      if (i > 1 && j > 1 && stops[j - 1]) marks[i - 1] = stops[j - 1]
      i--
      j--
    } else if (cost[k] === cost[k - stride - 1] + 1) {
      i--
      j--
    } else if (cost[k] === cost[k - stride] + 1) i--
    else j--
  }
  return a.map((char, index) => (marks[index] || '') + char).join('') + (stops[b.length] || '')
}

// For a much longer reading, require an independent five-character
// passage near the missing end, not just a shared word at the beginning.
function corroboratedTail(shorter, longer, direct) {
  if (longer.length < shorter.length + 5 || direct.length < shorter.length + 3) return false
  // If the only difference is a qualifier at the join, matching even
  // the entire rest of the sentence cannot resolve that conflict.
  if (longer.startsWith(shorter) && direct.startsWith(shorter) && longer.length !== direct.length) {
    const [a, b] = longer.length > direct.length ? [longer, direct] : [direct, longer]
    const n = shorter.length
    const extra = a.length - b.length
    if (a.slice(n + extra) === b.slice(n) && droppedQualifier(a.slice(n, n + extra))) return false
  }
  for (let i = longer.length - 5; i >= Math.max(shorter.length - 1, longer.length - 16); i--) {
    const fragment = longer.slice(i, i + 5)
    if (!shorter.includes(fragment) && direct.includes(fragment)) return true
  }
  return false
}

// A classifier can sound like a common word. If the primary reading
// loses a quantity entirely, prefer a whole closely matching reading
// supported independently by the fast decoder. Never splice or invent a
// unit. A disputed value still goes to the normal review path.
const measurements = (text) => measuredQuantities(text).filter((item) => !item.startsWith('个='))
function lostMeasurement(text, reference, fast) {
  const facts = measurements(reference)
  if (!facts.length) return false
  const existing = measurements(text)
  if (facts.length <= existing.length || facts.join('|') !== measurements(fast).join('|')) return false
  let matched = 0
  for (const value of facts) if (value === existing[matched]) matched++
  if (matched !== existing.length || changesDecision(text, reference)) return false
  const negatives = (value) => (value.match(/[不未别没无勿否非]/gu) || []).join('')
  if (negatives(text) !== negatives(reference)) return false
  const a = key(text),
    b = key(reference)
  const digitsIn = (value) => (value.match(/[0-9两十百千万亿]/gu) || []).join('')
  if (digitsIn(a) !== digitsIn(b)) return false
  return closeReading(a, b, Math.max(1, Math.floor(Math.min(a.length, b.length) * 0.24)))
}

export function mandarinReading(raw, reference, fast, context = '') {
  const text = raw.trim()
  const original = reference || fast
  if (text === '<sil>') {
    if (/^[啊哦嗯呃哇哎诶]+$/u.test(key(original)) && key(original) !== key(fast)) return ''
    return original
  }
  // Capitalization, code switching and explicitly provided terminology
  // are handled by the contextual decoder.
  if (!/^[\p{Script=Han}\p{N}]+$/u.test(text) || /[a-z\u3040-\u30ff\uac00-\ud7af]/iu.test(original))
    return original
  const primary = key(text)
  const other = key(original)
  if (primary === other) return original
  if (context && context.split('、').some((name) => original.includes(name) && !text.includes(name)))
    return original
  if (reference && fast && lostMeasurement(text, reference, fast)) return reference
  if (reference && other.length > primary.length) {
    const direct = key(fast)
    if (other === direct || corroboratedTail(primary, other, direct)) return original
  }
  return punctuate(text, original)
}

// Only the rolling preview can skip the contextual pass for a number,
// and only when the two readings match digit for digit.
export function canPreviewMandarin(raw, fast, context = '') {
  if (context || !raw || !fast) return false
  const direct = fast.replace(/[\p{P}\s]/gu, '')
  if (!direct || !/^[\p{Script=Han}]+$/u.test(raw)) return false
  // Fast ITN can concatenate a list of short identifiers. Ask the full
  // reader to recover pauses instead of displaying one long wrong ID.
  if (/[0-9]{6}/u.test(key(raw)) || (key(raw).match(/[0-9]{2,}/gu) || []).length > 1) return false
  if (/^[\p{Script=Han}]+$/u.test(direct)) return true
  if (!/^[\p{Script=Han}0-9，、。！？；：\s]+$/u.test(fast) || /\d\D+\d/u.test(fast)) return false
  return key(direct) === key(raw)
}

// An interactive final may avoid an additional decoding pass when two
// independent Chinese readings agree closely. Saved meetings still get
// both passes. Keep mixed language, business vocabulary and risky details
// on the full path, even if the fast output looks plausible.
export function canUseMandarinAlone(raw, fast, context = '') {
  if (context || !raw || !fast) return false
  const direct = fast.replace(/[\p{P}\s]/gu, '')
  if (!/^[\p{Script=Han}]+$/u.test(raw + direct) || !direct || raw.length > 360 || direct.length > 360)
    return false
  if (
    /[不未别没无勿零〇幺两百千万亿]|[一二三四五六七八九十](?:[一二三四五六七八九十年月日号点时分秒元人台件套天周])|[周星期][一二三四五六日天]/u.test(
      raw + ' ' + direct,
    )
  )
    return false
  if (measurements(raw).length || measurements(direct).length) return false
  if (raw === direct) return true
  const tolerance = Math.floor(Math.min(raw.length, direct.length) * 0.16)
  return closeReading(raw, direct, tolerance)
}

function closeReading(raw, direct, tolerance) {
  if (raw === direct) return true
  if (
    Math.max(raw.length, direct.length) > 512 ||
    !tolerance ||
    Math.abs(raw.length - direct.length) > tolerance
  )
    return false
  const row = Uint16Array.from({ length: direct.length + 1 }, (_, i) => i)
  for (let i = 1; i <= raw.length; i++) {
    let diag = row[0]
    row[0] = i
    for (let j = 1; j <= direct.length; j++) {
      const old = row[j]
      row[j] = Math.min(old + 1, row[j - 1] + 1, diag + Number(raw[i - 1] !== direct[j - 1]))
      diag = old
    }
  }
  return row[direct.length] <= tolerance
}

// Two full decoder paths differ only by 是 / 十 immediately before
// a quantity. Keep the other words and punctuation byte-for-byte. Never
// turn an unrelated numerical disagreement into a change of a verb.
export function toneReading(text, alternate) {
  if (typeof alternate !== 'string') return ''
  const a = text.replace(/[\p{P}\s]/gu, '')
  const b = alternate.replace(/[\p{P}\s]/gu, '')
  if (a.length !== b.length || a === b || !/^[\u3400-\u9fff]+$/u.test(a + b)) return ''
  let i = 0
  while (a[i] === b[i]) i++
  if (
    !['是十', '十是'].includes(a[i] + b[i]) ||
    a.slice(i + 1) !== b.slice(i + 1) ||
    /[是第零一二两三四五六七八九十百千万亿]/u.test(a[i - 1] || '') ||
    !/^[一二三四五六七八九]/u.test(a.slice(i + 1)) ||
    !compareNumbers(a, b)
  )
    return ''
  const at = Array.from(text.matchAll(/[\u3400-\u9fff]/gu))[i].index
  const result = text.slice(0, at) + b[i] + text.slice(at + 1)
  return compareNumbers(text, result) ? result : ''
}

export { key as readingKey, closeReading }
