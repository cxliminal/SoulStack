// Compare quantities with matching units only. The second pass can suggest
// a different number, never rewrite a name, verb or instruction. Dates,
// amounts and times are not inferred from a conversation or its context.
const digits = '零一二三四五六七八九'
function quantity(value) {
  const raw = value.replaceAll('两', '二').replaceAll('〇', '零')
  if (/^\d+$/.test(raw)) return raw
  if (/^[零一二三四五六七八九]+$/.test(raw)) return Array.from(raw, (c) => digits.indexOf(c)).join('')
  let n = 0,
    part = null
  const units = { 十: 10, 百: 100, 千: 1000 }
  for (const char of raw) {
    if (digits.includes(char)) part = digits.indexOf(char)
    else if (units[char]) {
      n += (part ?? 1) * units[char]
      part = null
    } else return null
  }
  return String(n + (part || 0))
}

const fields =
  /(星期|礼拜|周)\s*([一二三四五六日天1-7])|(\d+|[零〇一二两三四五六七八九十百千]+)\s*(小时|分钟|万元|亿元|年|月|日|号|点|时|分|秒|元|块|人|天|周|个|件|套|台|万|亿)/gu
function slots(raw) {
  const groups = new Map()
  for (const m of raw.matchAll(fields)) {
    const prefix = m[1] || ''
    const token = m[2] || m[3]
    const unit = prefix ? 'weekday' : { 时: '点', 号: '日', 块: '元' }[m[4]] || m[4]
    const val = prefix && '日天'.includes(token) ? '7' : quantity(token)
    if (val == null) continue
    if (!groups.has(unit)) groups.set(unit, [])
    groups
      .get(unit)
      .push({ at: m.index + (prefix ? m[0].length - token.length : 0), length: token.length, val })
  }
  return groups
}

export function needsNumberCheck(text) {
  return /[\u4e00-\u9fff]/u.test(text) && slots(text).size > 0
}

export function compareNumbers(text, second) {
  const primary = slots(text)
  const proof = slots(second)
  const changes = []
  for (const [unit, items] of primary) {
    const others = proof.get(unit)
    if (items.length !== others?.length) continue
    for (const [i, a] of items.entries()) {
      const b = others[i]
      if (b.val === a.val || b.val.length > 10) continue
      if (unit === '点' && Number(b.val) > 24) continue
      if (unit === '月' && Number(b.val) > 12) continue
      if (unit === '日' && Number(b.val) > 31) continue
      const value = unit === 'weekday' ? (Number(b.val) === 7 ? '日' : digits[Number(b.val)]) : b.val
      changes.push({ ...a, value })
    }
  }
  if (!changes.length) return ''
  for (const { at, length, value } of changes.sort((a, b) => b.at - a.at)) {
    text = text.slice(0, at) + value + text.slice(at + length)
  }
  return text
}
