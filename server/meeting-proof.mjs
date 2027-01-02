import { measuredQuantities } from '../shared/speech-numbers.mjs'

export const sensitive = /[零〇幺一二两三四五六七八九十百千万亿兆半第不没非否无未别勿]/u
// Optional spelling votes cannot overturn a decision or shift a time.
const decisions =
  /同意|批准|确认|拒绝|驳回|允许|禁止|通过|否决|取消|撤销|暂停|继续|终止|恢复|上午|下午|中午|凌晨|早上|晚上/gu
export function changesDecision(text, candidate) {
  const facts = (s) => (s.match(decisions) || []).join('|')
  return facts(text) !== facts(candidate)
}

// An otherwise exact substring can omit the very word that changes
// its meaning. Check the context on the cut side of the join too.
export function droppedQualifier(prefix) {
  return (
    sensitive.test(prefix.slice(-1)) ||
    /(?:\p{N}|[不没非否无未别勿][是会能要再可应许准得敢用想让必需将]|不能再|不可以|没有|并未|不需要)$/u.test(
      prefix,
    ) ||
    prefix.endsWith('严禁') ||
    changesDecision('', prefix.slice(-2))
  )
}

// A conflicting word is shown verbatim only when the surrounding
// characters are identical. An omitted phrase alone is insufficient.
export function conflictingWords(text, candidate) {
  if (!changesDecision(text, candidate)) return false
  const frame = (s) => s.replace(/[^\p{N}\p{L}]/gu, '').replace(decisions, '#')
  return frame(text) === frame(candidate)
}

const strip = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{N}\p{L}]/gu, '')
const chinese = (s) => /^[\p{Script=Han}\p{N}\s\p{P}]+$/u.test(s)

// Use the acoustic decoder's positions only on its exact, one-token-per-Han
// transcript. Even one independent reading of a neighbouring pair clears
// the hint. This never proposes a replacement or presents a probability.
export function uncertainPhrase(raw, quality, witnesses) {
  if (!Array.isArray(quality?.low) || !/^[\u3400-\u9fff]{2,360}$/u.test(raw)) return
  const others = witnesses.filter(Boolean).map(strip)
  if (others.length < 2 || others.includes(raw)) return
  for (const i of quality.low) {
    if (!Number.isInteger(i) || i < 0 || i >= raw.length || /[嗯呃呀啊嘛唉哦噢诶呢吧]/u.test(raw[i])) continue
    const pairs = [raw.slice(Math.max(0, i - 1), i + 1), raw.slice(i, i + 2)].filter((s) => s.length === 2)
    if (!others.some((s) => pairs.some((pair) => s.includes(pair))))
      return raw.slice(Math.max(0, i - 2), i + 3)
  }
}

// Only replace a complete, otherwise identical reading. The independent
// decoder has to confirm the full word in place. The fast path must also
// support more characters of this spelling than the initial one.
export function checkWord(initial, first, fast, proof, context = '') {
  if (!first || !fast || !proof || initial === first || !chinese(initial) || !chinese(first)) return initial
  const a = strip(initial),
    b = strip(first)
  if (a === b || a.length !== b.length || a.length < 5 || a.length > 240) return initial
  let i = 0,
    j = a.length
  while (a[i] === b[i]) i++
  while (a[j - 1] === b[j - 1]) j--
  if (j - i < 2 || j - i > 3 || sensitive.test(a.slice(i, j) + b.slice(i, j))) return initial
  if (!/^[\u3400-\u9fff]+$/u.test(a.slice(i, j) + b.slice(i, j))) return initial
  if (changesDecision(a, b)) return initial
  if (measuredQuantities(initial).join('|') !== measuredQuantities(first).join('|')) return initial
  if (context && context.split('、').some((name) => initial.includes(name) !== first.includes(name)))
    return initial
  const left = a.slice(Math.max(0, i - 2), i),
    right = a.slice(j, j + 2)
  const witness = strip(proof),
    quick = strip(fast)
  const confirmed = left + b.slice(i, j) + right
  if (
    !witness.includes(confirmed) ||
    witness.indexOf(confirmed) !== witness.lastIndexOf(confirmed) ||
    witness.includes(left + a.slice(i, j) + right)
  )
    return initial
  const locate = quick.indexOf(left)
  if (locate < 0) return initial
  const start = left ? locate + left.length : 0,
    end = start + (j - i)
  if (quick.slice(end, end + right.length) !== right || (!right && end !== quick.length)) return initial
  if (left && quick.indexOf(left, locate + 1) >= 0) return initial
  const local = quick.slice(start, end)
  if (sensitive.test(local) || !/^[\u3400-\u9fff]+$/u.test(local)) return initial
  const same = (s) => [...local].filter((c, p) => c === s[p + i]).length
  if (same(b) < Math.ceil((j - i) / 2) || same(a) > 0) return initial
  // Apart from the disputed word keep all punctuation and spacing.
  const chars = Array.from(initial.matchAll(/[\p{N}\p{L}]/gu))
  const startAt = chars[i]?.index
  if (startAt == null || initial.slice(startAt, startAt + j - i) !== a.slice(i, j)) return initial
  const adjusted = initial.slice(0, startAt) + b.slice(i, j) + initial.slice(startAt + j - i)
  return measuredQuantities(initial).join('|') === measuredQuantities(adjusted).join('|') ? adjusted : initial
}

function oneSpelling(text) {
  if (typeof text !== 'string' || text.length > 480 || !/[\u3400-\u9fff]/u.test(text)) return
  const matches = Array.from(text.matchAll(/[a-z]+(?: +[a-z]+)*/giu))
  if (matches.length !== 1) return
  const [{ 0: word, index }] = matches
  const value = strip(word)
  if (!/^[a-z]{2,16}$/u.test(value)) return
  const before = text.slice(0, index),
    after = text.slice(index + word.length)
  if (/[.\d+_\-\/#]$/u.test(before) || /^[.\d+_\-\/#]/u.test(after)) return
  if (!/^[\p{Script=Han}\s\p{P}]+$/u.test(before + after)) return
  const pattern = strip(before) + '#' + strip(after)
  if (pattern.length < 6 || /[0-9]/u.test(pattern)) return
  return { value, pattern, before, after }
}

// Never accept a hint alone. Require the same surrounding words
// and spelling without any list, then with a shorter list when
// another unprompted ASR engine did not hear it.
export async function recheckLatin(text, context, fast, han, hear) {
  if (!context || !han || !fast) return
  const current = oneSpelling(text)
  if (!current) return
  const names = context.split('、').filter((s) => /^[a-zA-Z]{2,16}$/u.test(s))
  const allowed = names.map(strip)
  if (!names.length || allowed.includes(current.value)) return
  const witnesses = [fast, han].map((s) => oneSpelling(s)?.value)
  if (witnesses.includes(current.value)) return
  try {
    const raw = await hear('')
    const independent = oneSpelling(raw)
    if (!independent || independent.pattern !== current.pattern || !allowed.includes(independent.value))
      return
    if (!witnesses.includes(independent.value)) {
      if (names.length < 2) return
      const second = await hear(names.join(' '))
      if (!second || strip(second) !== strip(raw)) return
    }
    if (measuredQuantities(text).join('|') !== measuredQuantities(raw).join('|')) return
    const replacement = names[allowed.indexOf(independent.value)]
    return current.before + replacement + current.after
  } catch {
    return
  }
}

// A repeated reading must preserve the numbers, polarity and decisions.
const protectedWords =
  /[零〇幺一二两三四五六七八九十百千万亿兆几半第不没非否无未别勿]|今天|明天|后天|昨天|星期|周|小时|分钟|早上|下午|晚上|前天|每日|每月|今年|去年|明年|下月|上月/gu

function repeatCandidate(raw, first) {
  if (!first || !/^[\u3400-\u9fff]{8,80}$/u.test(raw) || !chinese(first)) return false
  const s = strip(first)
  if (!/^[\u3400-\u9fff]+$/u.test(s) || Math.abs(s.length - raw.length) > 1 || s === raw) return false
  const facts = (v) => (v.match(protectedWords) || []).join('|')
  if (facts(raw) !== facts(s) || changesDecision(raw, s)) return false
  const known = measuredQuantities(raw).join('|')
  if (known && known !== measuredQuantities(first).join('|')) return false
  const anchors = [...s].filter((c, i) => c === raw[i]).length
  return anchors >= Math.ceil(s.length / 4)
}

// A rare failure mode on distorted, fast speech affects a whole utterance.
// Use the same samples and two different alignments of the acoustic frames.
// The saved and live text always come from a complete local reading.
export async function recheckUnclear(raw, first, pcm, hear) {
  if (
    !first ||
    !chinese(first) ||
    !/^[\u3400-\u9fff]{8,80}$/u.test(raw) ||
    strip(first) === raw ||
    pcm.length > 16 * 16000
  )
    return
  const padded = (left, right) => {
    const samples = new Int16Array(pcm.length + left + right)
    samples.set(pcm, left)
    return samples
  }
  try {
    const second = await hear(padded(2880, 2880))
    if (!repeatCandidate(raw, second)) return
    if (strip(first) === strip(second)) return first
    const third = await hear(padded(5120, 1280))
    if (third && strip(third) === strip(second)) return second
  } catch {
    // Keep the completed first pass even if a verifier is unavailable.
  }
}

// A scale syllable by itself may be an ordinary word. Mark it only when
// another engine heard a numerical prefix, nobody confirms the local word,
// and there is a single, unambiguous place for the alert. No guessed amount.
export function disputedScale(raw, witnesses) {
  if (!/^[\u3400-\u9fff]{3,180}$/u.test(raw)) return
  const matches = Array.from(raw.matchAll(/[百千万亿]/gu))
  if (matches.length !== 1) return
  const [{ index, 0: scale }] = matches
  if (!index || index === raw.length - 1 || raw.startsWith('百分', index)) return
  const phrase = raw.slice(index - 1, index + 2)
  if (/[零〇幺一二两三四五六七八九十几半数上成]/u.test(phrase)) return
  const heard = witnesses.filter(Boolean).map(strip)
  if (heard.length < 2 || heard.some((t) => t.includes(phrase))) return
  const asNumber = new RegExp('[0-9一二两三四五六七八九十几百千万]' + scale, 'u')
  if (
    heard.some(
      (t) =>
        Math.abs(t.length - raw.length) <= 2 && asNumber.test(t.slice(Math.max(0, index - 2), index + 2)),
    )
  )
    return phrase
}

// A misheard classifier can erase a quantity. Require all three other
// engines to hear the same anchored phrase, and the acoustic decoder to
// have scored that very unit second. Never replace an existing measure.
const unitLetters = /^[辆件台套份名吨米元斤人天]$/u
const numberEnd = /[一二两三四五六七八九十百千万亿]+$/u
export function restoredUnit(text, raw, quality, witnesses) {
  if (quality?.units?.length !== 1 || !/^[\u3400-\u9fff]{4,180}$/u.test(raw) || strip(text) !== raw) return
  if (witnesses.length !== 3 || !witnesses.every(Boolean)) return
  const [index, unit] = quality.units[0]
  if (!Number.isInteger(index) || index < 3 || index >= raw.length || !unitLetters.test(unit)) return
  const old = raw[index]
  if (unitLetters.test(old) || sensitive.test(old) || /[几的了上下之和是周日月年时分秒点]/u.test(old)) return
  const number = raw.slice(0, index).match(numberEnd)?.[0]
  if (!number || number.length + 2 > index) return
  const left = raw.slice(index - number.length - 2, index)
  const phrase = left + unit
  const right = raw.slice(index + 1, index + 3)
  const others = witnesses.map(strip)
  if (
    !others.every(
      (v) => v.includes(phrase) && v.indexOf(phrase) === v.lastIndexOf(phrase) && !v.includes(left + old),
    )
  )
    return
  if (right && !others.some((v) => v.includes(phrase + right))) return
  const at = [...text.matchAll(/[\u3400-\u9fff]/gu)][index]?.index
  if (at == null || !text.slice(0, at).endsWith(number)) return
  const revised = text.slice(0, at) + unit + text.slice(at + 1)
  if (changesDecision(text, revised)) return
  const expected = measuredQuantities(number + unit)
  const before = measuredQuantities(text)
  const after = measuredQuantities(revised)
  if (expected.length !== 1 || after.length !== before.length + 1) return
  if (after.sort().join('|') !== [...before, ...expected].sort().join('|')) return
  return revised
}

// A low-confidence syllable can also swallow the number itself. Accept a
// complete reading only when the acoustic unit still ranks first or second,
// another reader heard the same count and object, and outside this short
// phrase all characters agree. Exclude money, dates and existing numbers.
export function restoredCount(text, raw, quality, first, fast, proof) {
  if (quality?.counts?.length !== 1 || !first || !fast || !proof) return
  const [index, unit] = quality.counts[0]
  if (!Number.isInteger(index) || index < 3 || index + 1 >= raw.length || !/^[辆件台套份吨米斤]$/u.test(unit))
    return
  if (!/^[\u3400-\u9fff]{5,120}$/u.test(raw) || strip(text) !== raw || !chinese(first)) return
  const goal = strip(first)
  if (
    goal.length !== raw.length ||
    goal[index] !== unit ||
    !/^[一二两三四五六七八九十]$/u.test(goal[index - 1])
  )
    return
  const head = index - 2
  const old = raw.slice(head, index + 1)
  if (
    sensitive.test(old + goal[head]) ||
    /[这那各每某本另几全]/u.test(raw[index - 1]) ||
    changesDecision(text, first)
  )
    return
  if (goal.slice(0, head) !== raw.slice(0, head) || goal.slice(index + 1) !== raw.slice(index + 1)) return
  if (measuredQuantities(text).length) return
  const count = goal.slice(index - 1, index + 1)
  const expected = measuredQuantities(count)
  if (expected.length !== 1 || measuredQuantities(first).join('|') !== expected[0]) return
  const witnesses = [strip(fast), strip(proof)]
  if (witnesses.some((s) => s.includes(old))) return
  const anchor = goal.slice(index - 1, index + 2)
  if (
    !witnesses.some(
      (s) =>
        s.length === raw.length &&
        s.slice(index - 1, index + 2) === anchor &&
        s.indexOf(anchor) === s.lastIndexOf(anchor),
    )
  )
    return
  return first
}

// A low-confidence pair might be a number followed by a measure. Do not
// infer a new number from a single other decoder. Offer its full reading
// for replay only when every surrounding character agrees.
export function possibleCount(raw, first, quality) {
  if (!quality?.low?.length || !first || !/^[\u3400-\u9fff]{5,120}$/u.test(raw) || !chinese(first))
    return false
  const alt = strip(first)
  if (alt.length !== raw.length || changesDecision(raw, first)) return false
  const start = quality.low.find((i) => raw[i] !== alt[i])
  if (start == null) return false
  const counts = [...alt.matchAll(/[一二两三四五六七八九十][辆件台套份名吨斤人]/gu)]
  for (const { index: i, 0: count } of counts) {
    if (i < 1 || i + 2 >= alt.length || start < i || start > i + 1 || sensitive.test(raw.slice(i, i + 2)))
      continue
    if (raw.slice(0, i) !== alt.slice(0, i) || raw.slice(i + 2) !== alt.slice(i + 2)) continue
    const before = measuredQuantities(raw)
    const after = measuredQuantities(first)
    const field = measuredQuantities(count)
    return field.length === 1 && [...before, ...field].sort().join('|') === after.sort().join('|')
  }
  return false
}

// A forced English turn can translate a spoken connective while leaving
// every other word alone. Only accept this small class of equivalent
// readings. Never insert a word from this list or supply it to the models.
const connectives = new Map([
  ['because', /^(因为|由于)/u],
  ['so', /^(所以|于是|因此)/u],
  ['but', /^(但是|不过|可是)/u],
  ['if', /^(如果|假如|要是)/u],
  ['then', /^(然后|那么)/u],
  ['although', /^虽然/u],
  ['however', /^(然而|不过)/u],
  ['actually', /^(其实|实际上)/u],
  ['unless', /^除非/u],
  ['first', /^首先/u],
  ['therefore', /^(因此|所以)/u],
])

export async function recheckConnector(first, fast, verify, listen) {
  const tokens = (text) => /^[a-z .!?,，。！？]+$/iu.test(text) && text.toLowerCase().match(/[a-z]+/gu)
  const a = tokens(first)
  const b = tokens(fast)
  if (!a || !b || a.length < 4 || Math.abs(a.length - b.length) > 1 || a[0] === b[0]) return
  const meaning = connectives.get(a[0])
  if (!meaning) return
  const start = b.length - a.length + 1
  const sensitive =
    /^(?:one|two|three|four|five|six|seven|eight|nine|ten|zero|no|not|never|yes|none|neither|cannot|without|only)$/u
  if (b.slice(0, start).some((word) => sensitive.test(word))) return
  const sameTail = (t) => t && t.length === a.length - 1 && t.every((w, i) => w === a[i + 1])
  if (!sameTail(b.slice(start))) return
  try {
    const match = meaning.exec(await verify())
    if (!match) return
    const other = await listen()
    if (other?.startsWith(match[0]) && sameTail(tokens(other.slice(match[0].length)))) return other
  } catch {
    // Either verifier is optional. Keep the complete first reading.
  }
}
