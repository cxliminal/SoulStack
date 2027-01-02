import { readingKey as key, closeReading } from './meeting-mandarin.mjs'
import { changesDecision } from './meeting-proof.mjs'
import { measuredQuantities } from '../shared/speech-numbers.mjs'

// A glossary can bias an identifier. Keep a term that appears in
// any reading, and never treat a digit from a hint as independent
// evidence. Unrelated names do not disable the number checks.
function hintedCode(context, readings) {
  if (!context) return false
  const lines = readings.map(key)
  return context.split('、').some((term) => {
    const value = key(term)
    return /[0-9十两百千万亿]/u.test(value) || lines.some((line) => line.includes(value))
  })
}

// A single letter before a long digit string may be a label spoken
// in Mandarin. Change that span only if two unprompted readers heard
// the same label AND code, one confirms the rest of the sentence, and
// no further reading supports the literal alphanumeric code.
const spokenCode =
  /(?:编号|单号|货号|分机号|房间号|批次号?|尾号|机号|区号|代码|验证码|卡号|工号|号码|座机号)是?([零〇幺一二三四五六七八九]{4,16})(?![零〇幺一二三四五六七八九十百千万亿两])/u

export function corroboratedLabel(text, han, fast, proof, context = '') {
  if (!han || !fast || !proof || !text || text.length > 180) return
  if (hintedCode(context, [text, han, fast, proof])) return
  const slot = /[a-z][零〇幺一二三四五六七八九十]{4,18}/iu.exec(text)
  if (!slot || !/^[\u3400-\u9fff，、。！？；：\s]+$/u.test(text.replace(slot[0], ''))) return
  const match = spokenCode.exec(han)
  if (!match || !/^[\u3400-\u9fff]+$/u.test(han) || /[a-z]/iu.test(fast)) return
  const [label, code] = match
  const prefix = text.slice(0, slot.index)
  if (!/[\u3400-\u9fff]$/u.test(prefix) || !key(slot[0]).endsWith(key(code))) return
  if (!/^[零〇幺一二三四五六七八九]?十?$/u.test(slot[0].slice(1, -code.length))) return
  if (key(proof).includes(key(slot[0])) || !key(fast).includes(key(label))) return
  const updated = text.replace(slot[0], label)
  if (![key(han), key(fast)].includes(key(updated))) return
  if (measuredQuantities(text).length || measuredQuantities(updated).length) return
  return updated
}

// Keep the exact digit sequence, including leading zeroes and repetitions.
// We only use normalized characters for comparison, never for rendering.
const labeledCode =
  /(验证码|会议室|房间号|分机号?|电话号码|号码|编号|机号|代码|货号|订单号?|批次号?|尾号|工号|座机号|单号|卡号|邮编|区号|电话)是?([a-z十]?[0-9]{3,16})(?![0-9a-z十百千万亿两点元个周岁年月日号])/gu

function identifier(line) {
  const labels = [...line.matchAll(labeledCode)]
  if (labels.length !== 1) return
  const [{ index, 0: all, 1: name, 2: code }] = labels
  return {
    name,
    code,
    label: all.slice(0, -code.length),
    prefix: line.slice(0, index),
    right: line.slice(index + all.length),
  }
}

// A single initial can also sound like a digit. Keep the entire suffix,
// including the number of repetitions. Require the exact alternative group
// in an independent reading, and no vote for the existing group.
function initialReading(text, source, alternate, target, fast, proof) {
  const { code, label } = source
  if (label !== target.label || code.length < 5 || code.slice(1) !== target.code.slice(1)) return
  if (!/^[0-9a-z]+$/u.test(code + target.code) || /^[a-z]/u.test(code) === /^[a-z]/u.test(target.code)) return
  const readings = [fast, proof]
  const groups = readings.map((t) => key(t).match(/[a-z]*[0-9]{3,}/gu) || [])
  // Normalization alone could join separate numbers or remove a decimal.
  const confirms = (g, i) => {
    if (g.length !== 1 || g[0] !== target.code) return false
    const blocks = readings[i].normalize('NFKC').match(/[a-z]*[0-9零一二三四五六七八九〇幺]{3,}/giu) || []
    return blocks.some((value) => key(value) === target.code)
  }
  if (!groups.some(confirms)) return
  const other = groups.flat()
  if (other.includes(code)) return
  if (other.some((v) => v !== target.code && v.length === code.length && v.slice(1) === code.slice(1))) return
  const at = (s, slot) => [...s.matchAll(/[\p{N}\p{L}]/gu)][slot.prefix.length + slot.label.length]?.index
  const a = at(text, source),
    b = at(alternate, target)
  if (a == null || b == null || /[.+_\/-]$/u.test(text.slice(0, a))) return
  if (
    key(text.slice(a, a + code.length)) !== code ||
    key(alternate.slice(b, b + code.length)) !== target.code
  )
    return
  const revised = text.slice(0, a) + alternate[b] + text.slice(a + 1)
  if (measuredQuantities(revised).length) return
  return revised
}

// Business identifiers have no measurement unit. When a letter sounds
// like a digit or one decoder drops a repeat, preserve both readings.
// A label that sounds like a sequence of digits can replace that sequence
// only if two engines agree on the full sentence and a third confirms the
// whole remaining code. Don't use the caller's vocabulary as evidence.
export function verifyIdentifier(text, first, han, fast, proof, context = '') {
  if (!text || text.length > 180 || !first || !han || !proof || !fast) return
  if (hintedCode(context, [text, first, han, fast, proof])) return
  const main = key(text)
  if (!/\d{3}/u.test(main)) return
  const alternate = main === key(han) ? first : main === key(first) ? han : ''
  const alt = key(alternate)
  if (!alt || alt === main) return
  const target = identifier(alt)
  if (!target || measuredQuantities(text).length || measuredQuantities(alternate).length) return
  const { name, label, code, prefix, right } = target
  const source = identifier(main)
  const review = { text, reason: '编号待复核', previous: alternate }
  if (source) {
    if (source.name !== name || source.code === code) return
    const revised = initialReading(text, source, alternate, target, fast, proof)
    if (revised) return { text: revised, reason: '编号待复核', previous: text }
    if (source.prefix !== prefix || source.right !== right) return
    if (source.code.length <= code.length || /[a-z十]/u.test(source.code + code)) return review
    return
  }
  if (!prefix || !/^\d{4,}$/u.test(code) || !main.startsWith(prefix) || !main.endsWith(code + right)) return
  const wrong = main.slice(prefix.length, main.length - code.length - right.length)
  if (!/^[0-9十是]{2,3}$/u.test(wrong) || wrong.length !== label.length || !/\d/u.test(wrong)) return
  const separateCode = (s) => (s.match(/[a-z]*\d+/gu) || []).includes(code)
  const quick = key(fast),
    independent = key(proof)
  const agrees = (independent === alt && separateCode(quick)) || (quick === alt && separateCode(independent))
  if (!agrees || alternate !== first || !/^[\u3400-\u9fff，、。！？；：\s]+$/u.test(text + first))
    return review
  const pos = [...text.matchAll(/[\u3400-\u9fff]/gu)][prefix.length]?.index
  if (pos == null || !/^[\u3400-\u9fff]+$/u.test(text.slice(pos, pos + wrong.length))) return review
  const updated = text.slice(0, pos) + label + text.slice(pos + wrong.length)
  if (key(updated) !== alt || measuredQuantities(updated).length) return review
  return { text: updated, reason: '编号待复核', previous: text }
}

// A two- or three-syllable hint may sound like a short identifier.
// Check the same position in the unprompted readings. A disputed
// spelling alone can never establish a code or a replacement.
const shortLabel = /(?:编号|工号|分机号?|房间号|货号|尾号|批号|单号|卡号|号码|代码|区号|邮编)(?:是|为)?$/u
export function hintedIdentifier(text, context, unprompted) {
  if (!context || !text || text.length > 180) return
  const hints = context
    .split('、')
    .filter(
      (s) =>
        /^[\u3400-\u9fff]{2,3}$/u.test(s) &&
        !/[0-9两十百千万亿不没未别无非]/u.test(key(s)) &&
        text.includes(s),
    )
  if (hints.length !== 1) return
  const [word] = hints
  const at = text.indexOf(word)
  if (at !== text.lastIndexOf(word)) return
  const before = key(text.slice(0, at))
  const end = before.length + word.length
  const after = key(text.slice(at + word.length))
  if (before.length < 2 || !/(?:号|机|码|编)(?:是|为)?$/u.test(before)) return
  const same = []
  for (const line of unprompted) {
    if (!line || line.length > 200) continue
    const compact = key(line)
    const left = compact.slice(0, before.length)
    const label = shortLabel.exec(left)
    if (!label || compact.length !== end + after.length || compact.slice(end) !== after) continue
    if (
      !before.startsWith(left.slice(0, label.index)) ||
      [...before].filter((c, i) => c !== left[i]).length > 1
    )
      continue
    const value = compact.slice(before.length, end)
    const raw = Array.from(line.matchAll(/[\p{L}\p{N}]/gu))[before.length]?.index
    if (raw == null) continue
    const slot = line.slice(raw, raw + word.length)
    same.push({
      left,
      value,
      slot,
      complete: left === before && /^[0-9零〇幺一二三四五六七八九]+$/u.test(slot) && key(slot) === value,
    })
  }
  if (
    same.length < 2 ||
    !same.some((t) => /^[0-9]/u.test(t.value) && !/[号月日次天元个分时年点]/u.test(t.value))
  )
    return
  const review = { text, phrase: word, reason: '编号待复核' }
  const exact = same.filter((t) => t.complete)
  const first = exact[0]
  if (
    exact.length < 2 ||
    same.some((t) => t.value === word || (/[0-9]/u.test(t.value) && (!t.complete || t.value !== first.value)))
  )
    return review
  const previous = text.slice(0, at) + first.slot + text.slice(at + word.length)
  return { text, previous, reason: review.reason }
}

// On short extensions a sequence of digits can sound like ordinary words.
// Accept two complete readings at the same position. Preserve every other
// character, even when the decoders spelled the identifier label differently.
export function restoredIdentifier(text, first, fast, proof, context = '') {
  if (!text || !first || !fast || !proof || text.length > 120) return
  const lines = [text, first, fast, proof]
  if (lines.some((s) => s.length > 240) || hintedCode(context, lines)) return
  const slot = shortCode(first)
  if (!slot || !/([号机码编])(?:是|为)?$/u.test(slot.left)) return
  const { left, right, code, digits } = slot
  // Avoid ambiguous multi-number phrases or a separated identifier.
  if (/\d/u.test(left + right) || /[.+\/_-]/u.test(first.normalize('NFKC'))) return
  const main = key(text),
    from = main.slice(0, left.length)
  const label = shortLabel.exec(from)
  if (!label || !left.startsWith(from.slice(0, label.index)) || !closeReading(from, left, 1)) return
  if (
    /[没不未非无别勿否]/u.test(left + from) ||
    main.length !== left.length + code.length + right.length ||
    !main.endsWith(right)
  )
    return
  const pos = [...text.matchAll(/[\p{N}\p{L}]/gu)][from.length]?.index
  if (pos == null || /[\p{P}+\-−]/u.test(text.slice(0, pos).trimEnd().slice(-1))) return
  const old = text.slice(pos, pos + code.length)
  if (!/^[\u3400-\u9fff]+$/u.test(old) || /[不未非没无勿否别十两百千万亿]|\d{2}/u.test(key(old))) return
  const target = from + code + right
  let confirmed = false,
    otherLabel = false,
    sameLabel = false
  for (const value of [fast, proof]) {
    const reading = value.normalize('NFKC')
    if (
      /[0-9零〇幺一二三四五六七八九](?:[\p{P}\s]+|[点比十百千万亿两])[0-9零〇幺一二三四五六七八九]/u.test(
        reading,
      )
    )
      return
    const plain = key(reading)
    if (!/\d{2}/u.test(plain)) {
      if (plain.startsWith(from) && plain.endsWith(right) && plain.length === main.length) sameLabel = true
      continue
    }
    if (shortCode(reading)?.code !== code) return
    if (plain === target) confirmed = true
    if (plain === key(first)) otherLabel = true
  }
  if (!confirmed && !(otherLabel && sameLabel)) return
  const next = text.slice(0, pos) + digits + text.slice(pos + old.length)
  if (
    key(next) !== target ||
    changesDecision(text, next) ||
    measuredQuantities(text).length ||
    measuredQuantities(next).length
  )
    return
  return next
}

// Only a contiguous digit string counts. An additional digit separated
// by punctuation must not be reinterpreted as part of this identifier.
function shortCode(value) {
  if (!value || value.length > 120) return
  const text = value.normalize('NFKC')
  const runs = [...text.matchAll(/[零〇幺一二三四五六七八九0-9]{2,}/gu)]
  if (runs.length !== 1 || runs[0][0].length > 3) return
  const { 0: digits, index: at } = runs[0]
  if (
    /[a-z负+\-−./]$/iu.test(text.slice(0, at).trimEnd()) ||
    /^[.:/\-][0-9零一二三四五六七八九幺〇]/u.test(text.slice(at + digits.length))
  )
    return
  const left = key(text.slice(0, at)),
    right = key(text.slice(at + digits.length))
  if (/^[a-z0-9十百千万亿号年级月日点时分秒次元个件台]/u.test(right) || measuredQuantities(text).length)
    return
  return { left, right, code: key(digits), digits }
}

// In e.g. “分机号是六四”, 是 can be recognized as the scale word 十.
// Require two full, independent readings and preserve every other character.
export function identifierVerb(text, readings, context = '') {
  if (!text || !text.includes('十') || !readings.every(Boolean)) return
  const slot = shortCode(text)
  if (!slot || !slot.left.endsWith('十') || hintedCode(context, [text, ...readings])) return
  const before = slot.left.slice(0, -1)
  if (!shortLabel.test(before) || /[是为]$/u.test(before)) return
  const wanted = before + '是' + slot.code + slot.right
  let count = 0
  for (const other of readings) {
    if (key(other) === key(text)) continue
    if (key(other) !== wanted || shortCode(other)?.code !== slot.code) return
    count++
  }
  if (count < 2) return
  const pos = [...text.matchAll(/[\p{L}\p{N}]/gu)][before.length]?.index
  if (pos == null || text[pos] !== '十' || !/[零〇幺一二三四五六七八九0-9]/u.test(text[pos + 1])) return
  return text.slice(0, pos) + '是' + text.slice(pos + 1)
}

// A spoken name and a short sequence of digits can be indistinguishable.
// No name is inferred, even if a similar word occurs in the glossary.
// Weaker grammatical cues require a possible name in the caller's hints.
function numberAfterRole(text, context) {
  const match =
    /(?:(?:负责人|经办人|对接人|联系人|收件人|申请人|主持人|发言人|同事|经理)(?:是|叫|为)|((?:发|交|转)给|号的是))([0-9０-９零〇幺一二三四五六七八九]{2,3})(?=$|[，。！？、；,;!?])/u.exec(
      text,
    )
  if (!match) return
  const [, indirect, digits] = match
  if (
    indirect &&
    !context
      .split('、')
      .some(
        (s) =>
          s.length === digits.length && /^[\u3400-\u9fff]+$/u.test(s) && !/[0-9十百千万亿两]/u.test(key(s)),
      )
  )
    return
  return { text, phrase: digits, reason: '人名或编号待复核' }
}

// Keep all identifier decisions behind one check. A later pass must not
// replace a user-defined correction or use a vocabulary hint as a vote.
export function reviewIdentifier({ text, first, raw, fast, proof, context, fromMandarin }, reserved) {
  if (reserved(text)) return
  const changed = (value) => ({ text: value, previous: text, reason: '编号待复核' })
  if (text === first) {
    const warning = hintedIdentifier(text, context, [raw, fast, proof])
    if (warning && !reserved(warning.previous || '')) return warning
    const label = corroboratedLabel(text, raw, fast, proof, context)
    if (label && !reserved(label)) return changed(label)
  }
  if (fromMandarin && !reserved(first)) {
    const restored =
      identifierVerb(text, [first, fast, proof], context) ||
      restoredIdentifier(text, first, fast, proof, context)
    if (restored && !reserved(restored)) return changed(restored)
  }
  const answer = verifyIdentifier(text, first, raw, fast, proof, context)
  if (answer && !reserved(answer.text) && !reserved(answer.previous)) return answer
  if (!answer) return numberAfterRole(text, context)
}
