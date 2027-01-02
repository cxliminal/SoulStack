import { changesDecision, conflictingWords } from './meeting-proof.mjs'
import { toneReading } from './meeting-mandarin.mjs'
import {
  measuredQuantities,
  compareNumbers,
  disputedUnit,
  disputedTime,
  disputedEstimate,
} from '../shared/speech-numbers.mjs'
import { vocabulary } from './speech-reading.mjs'

const compact = (s) => s.replace(/[^\p{L}\p{N}]/gu, '')

// Only flag a negation if every other word agrees. Never replace an entire
// statement with the reviewer's unpunctuated or differently formatted text.
function negation(text, proof) {
  const a = compact(text)
  const b = compact(proof)
  if (!/\p{Script=Han}/u.test(a + b) || Math.min(a.length, b.length) < 2) return
  const [long, short] = a.length > b.length ? [a, b] : [b, a]
  const n = long.length - short.length
  if (n < 1 || n > 2) return
  let at = 0
  while (at < short.length && short[at] === long[at]) at++
  const word = long.slice(at, at + n)
  if (!/^(不|别|无|没|未|勿|没有|不要|不能|无需|不得|并非)$/u.test(word)) return
  if (long.slice(at + n) !== short.slice(at)) return
  const letters = Array.from(text.matchAll(/[\p{L}\p{N}]/gu))
  const offset = letters[at]?.index ?? letters.at(-1).index + letters.at(-1)[0].length
  if (a === long && text.slice(offset, offset + n) !== word) return
  return text.slice(0, offset) + (a === long ? text.slice(offset + n) : word + text.slice(offset))
}

// Hints alone are insufficient evidence. Require an unprompted reading of
// a user-supplied spelling, one differing Han character, and a unique site.
function spelling(text, proof, terms) {
  if (!terms) return
  const names = vocabulary(terms)
    .split('、')
    .filter(
      (name) =>
        /^[\u3400-\u9fff]{3,14}$/u.test(name) &&
        !/[零〇一二两三四五六七八九十百千万亿不没无未别]/u.test(name),
    )
  const matches = []
  const heard = compact(proof)
  for (const name of names) {
    if (!heard.includes(name) || text.includes(name)) continue
    for (let i = 0; i <= text.length - name.length; i++) {
      const candidate = text.slice(i, i + name.length)
      if (!/^[\u3400-\u9fff]+$/u.test(candidate) || names.includes(candidate)) continue
      let differences = 0
      for (let j = 0; j < name.length && differences < 2; j++) if (candidate[j] !== name[j]) differences++
      if (differences !== 1 || /[零〇一二两三四五六七八九十百千万亿不没无未别]/u.test(candidate)) continue
      const prefix = compact(text.slice(0, i)).slice(-2)
      const suffix = compact(text.slice(i + name.length)).slice(0, 2)
      if (!heard.includes(prefix + name + suffix)) continue
      matches.push(text.slice(0, i) + name + text.slice(i + name.length))
      if (matches.length > 1) return
    }
  }
  return matches[0]
}

// A strong contextual bias can repeat a weekday in an unrelated clause.
// Only warn when a different weekday occurs between the *same* anchors
// in the first-pass audio and another decoder also disputes this spot.
// Never offer a replacement date based on this evidence.
export function disputedWeekday(text, fast, readings = []) {
  if (!fast || !/(?:星期|礼拜|周)/u.test(text)) return
  const simplify = (s) => compact(s.normalize('NFKC'))
  const dates = (s) => [...s.matchAll(/(?:星期|礼拜|周)([一二三四五六日天1-7])(?![0-9])/gu)]
  const day = (s) => ('日天'.includes(s) ? 7 : Number(s) || '零一二三四五六'.indexOf(s))
  const current = simplify(text),
    direct = simplify(fast)
  const a = dates(current),
    b = dates(direct)
  if (!a.length || a.length !== b.length) return
  const conflicts = a.filter((m, i) => day(m[1]) !== day(b[i][1]))
  if (conflicts.length !== 1) return
  const [match] = conflicts
  const before = current.slice(Math.max(0, match.index - 4), match.index)
  const end = match.index + match[0].length
  const after = current.slice(end, end + 4)
  if (before.length < 3 || after.length < 3) return
  function between(s) {
    const pos = s.indexOf(before)
    if (pos < 0 || s.indexOf(before, pos + 1) !== -1) return
    const i = pos + before.length
    const j = s.indexOf(after, i)
    if (j >= i && j - i <= 4) return s.slice(i, j)
  }
  if (between(current) !== match[0] || between(direct) !== b[a.indexOf(match)][0]) return
  let disputed = false
  for (const value of readings) {
    if (!value) continue
    const key = simplify(value)
    if (key === current || key === direct) continue
    const phrase = between(key)
    if (phrase == null) continue
    if (dates(phrase).some((m) => day(m[1]) === day(match[1]))) return
    disputed = true
  }
  if (disputed) return match[0]
}

export function reviewMeetingText(text, proof, terms, otherReadings = []) {
  if (!text) return null
  const candidates = [proof, ...otherReadings].filter((s) => s && s !== text)
  for (const candidate of candidates) {
    const negative = negation(text, candidate)
    if (negative) return { reason: '否定词待复核', alternativeText: negative }
  }
  for (const candidate of candidates) {
    const matching = toneReading(text, candidate)
    if (matching) return { reason: '数字待复核', alternativeText: matching }
  }
  if (candidates.some((candidate) => disputedEstimate(text, candidate)))
    return { reason: '数字待复核', alternativeText: '' }
  if (candidates.some((candidate) => disputedTime(text, candidate)))
    return { reason: '时间待复核', alternativeText: '' }
  if (candidates.some((candidate) => disputedUnit(text, candidate)))
    return { reason: '数量单位待复核', alternativeText: '' }
  for (const candidate of candidates) {
    const number = compareNumbers(text, candidate)
    if (number) return { reason: '数字待复核', alternativeText: number }
  }
  const conflict = candidates.find((candidate) => conflictingWords(text, candidate))
  if (conflict) return { reason: '关键词待复核', alternativeText: conflict }
  // Spellings must be heard independently, without vocabulary prompting.
  const term = proof && spelling(text, proof, terms)
  if (term) return { reason: '术语待复核', alternativeText: term }
  // The financial meanings cannot be distinguished by pronunciation. A
  // notice is useful even if all decoders agree. Never invent a correction.
  if (/[订定]金(?!额|融|属|价|牌)/u.test(text) && /[元块万千百付收退款]/u.test(text))
    return { reason: '同音词待核对（定金 / 订金）', alternativeText: '' }
  return null
}

// A classifier or weekday may survive even when the preceding syllable
// was decoded as an ordinary word. Require two independent audio readings.
// At least one must align character by character with the surrounding
// words. A warning must never supply a guessed price, date or quantity.
function missingMeasure(text, witnesses) {
  const raw = compact(text.normalize('NFKC'))
  if (!/^[\u3400-\u9fff]{5,120}$/u.test(raw)) return
  const readings = witnesses
    .filter(Boolean)
    .map((s) => compact(s.normalize('NFKC')))
    .filter((s) => s !== raw)
  if (readings.length < 2) return
  const marks = /[不没非否无未别勿]|(?:上|下|本)周/gu
  const atRisk = (s) => (s.match(marks) || []).join('|')
  const known = new Map()
  function counts(s, id) {
    if (!known.has(s)) known.set(s, measuredQuantities(s))
    return known.get(s).filter((x) => x === id).length
  }
  for (const [i, other] of readings.entries()) {
    if (other.length !== raw.length || atRisk(other) !== atRisk(raw) || changesDecision(raw, other)) continue
    const matches = other.matchAll(
      /(?:星期|礼拜|周)[一二三四五六日天]|[一二两三四五六七八九十][百千万亿]?[元辆件台套份名吨米斤]/gu,
    )
    for (const { index: start, 0: token } of matches) {
      const end = start + token.length
      const site = raw.slice(start, end)
      if (site === token || /^(.)\1+$/u.test(site) || /[几某每那这本各第末半余约多]/u.test(site)) continue
      const day = /^(星期|礼拜|周)/u.test(token)
      if (day && site.slice(0, -1) !== token.slice(0, -1)) continue
      if (
        !day &&
        (start < 2 ||
          /[零〇幺一二两三四五六七八九十百千万亿兆]/u.test(site[0]) ||
          /[数近约第每几多]/u.test(raw[start - 1]))
      )
        continue
      const left = raw.slice(Math.max(0, start - 3), start)
      const right = raw.slice(end, end + 3)
      if (left.length + right.length < 3 || (left && other[start - 1] !== left.at(-1))) continue
      const context = left + right
      const heard = other.slice(start - left.length, start) + other.slice(end, end + right.length)
      if (Array.from(context).filter((x, n) => x !== heard[n]).length > 1) continue
      // Ignore values that are only suffixes of longer amounts. The
      // other witness has to repeat the fact near this same position.
      if (!day && /[0-9零〇幺一二两三四五六七八九十百千万亿点]/u.test(other[start - 1])) continue
      const [id] = measuredQuantities(token)
      if (!id || counts(other, id) <= counts(text, id)) continue
      if (
        readings.some(
          (v, j) =>
            j !== i &&
            counts(v, id) > counts(text, id) &&
            counts(v.slice(Math.max(0, start - 4), end + 4), id) > 0,
        )
      )
        return day ? '时间待复核' : '数字待复核'
    }
  }
}

// Keep the replaced reading available to the editor. A more important
// warning about a quantity or a negation always takes precedence.
export function confirmMeetingText(pass, initial, fast, proof, terms) {
  const { text, previous, phrase, reason } = pass.confirm(initial, fast, proof)
  const readings = pass.readings()
  const review = reviewMeetingText(text, proof, terms, readings)
  if (!review && !previous && !reason) {
    // An optional tonal recheck of the same decoder is not a new vote.
    const missing = missingMeasure(text, [fast, proof, ...readings.slice(0, 2)])
    if (missing) return { text, review: { reason: missing, alternativeText: '' } }
    const date = disputedWeekday(text, fast, [proof, ...readings])
    if (date) return { text, review: { reason: `「${date}」时间待复核`, alternativeText: '' } }
  }
  if (!review && phrase)
    return { text, review: { reason: `「${phrase}」附近${reason || '待复核'}`, alternativeText: '' } }
  if (review || !previous) return { text, review }
  return { text, review: { reason: reason || '术语待复核', alternativeText: previous } }
}
