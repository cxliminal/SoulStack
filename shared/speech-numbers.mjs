// Compare quantities with matching units only. The second pass can suggest
// a different number, never rewrite a name, verb or instruction. Dates,
// amounts and times are not inferred from a conversation or its context.
const digits = '零一二三四五六七八九'
function quantity(value) {
  const raw = value.replaceAll('两', '二').replaceAll('〇', '零').replaceAll(',', '')
  const dot = raw.search(/[.点]/u)
  if (dot > 0) {
    const whole = quantity(raw.slice(0, dot))
    if (whole == null) return null
    const decimal = raw.slice(dot + 1).replace(/[零一二三四五六七八九]/gu, (v) => String(digits.indexOf(v)))
    return (whole + '.' + decimal).replace(/0+$/, '').replace(/\.$/, '')
  }
  // A decimal multiplier (3.5 万元) belongs to its unit, whereas a
  // compound amount (三万五千元) must be replaced as a single number.
  for (const [unit, scale] of [
    ['亿', 100000000],
    ['万', 10000],
  ]) {
    if (!raw.includes(unit)) continue
    const [prefix, suffix, extra] = raw.split(unit)
    // Colloquial 一万五 is ambiguous. Never guess the missing scale.
    if (!prefix || extra != null || /^[一二三四五六七八九0-9]$/u.test(suffix)) return null
    const high = quantity(prefix)
    const low = suffix ? quantity(suffix) : '0'
    if (high == null || low == null || Number(low) >= scale) return null
    const value = Number(high) * scale + Number(low)
    return Number.isSafeInteger(value) ? String(value) : null
  }
  if (/^\d+$/.test(raw)) return raw
  if (/^[零一二三四五六七八九]+$/.test(raw)) return Array.from(raw, (c) => digits.indexOf(c)).join('')
  let n = 0,
    part = null,
    previousScale = Infinity
  const units = { 十: 10, 百: 100, 千: 1000 }
  for (const char of raw) {
    if (digits.includes(char)) {
      if (part) return null
      part = digits.indexOf(char)
    } else if (units[char]) {
      // Place values decrease within a section. Do not turn a stutter or
      // an uncertain 是 / 十 into a new quantity such as 十七千 = 7010.
      if (previousScale <= units[char] || part === 0 || (part == null && (n || char !== '十'))) return null
      previousScale = units[char]
      n += (part ?? 1) * units[char]
      part = null
    } else return null
  }
  return String(n + (part || 0))
}

// Consume the entire amount before comparing it. A Chinese 点 before 分
// is a clock time, not the decimal point in a monetary amount.
const group = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+|[零〇一二两三四五六七八九十百千]+)`
const integer = String.raw`(?:${group}亿${group}(?:万(?:${group})?)?|${group}万${group}|${group})`
const amount = String.raw`${integer}(?:[.点][零〇一二三四五六七八九\d]+)?`
// Match the noun before the generic classifier. 三个月 is a duration,
// 三月 a calendar month, and neither can verify 三个小时.
const unitsOfMeasure =
  String.raw`个\s*(?:半\s*)?(?:小时|月|星期|工作日)|个\s*人(?![名物选才员事生类工形情口民格数权际])|` +
  '工作日|年级|小时|分钟|公斤|千克|公里|千米|年|月|日|号|点|时|分|秒|人|天|周|个|件|套|台|辆|斤|克|米|吨|岁|名|份'
const fields = new RegExp(
  [
    String.raw`(?<week>星期|礼拜|周)\s*(?<day>[一二三四五六日天1-7])`,
    String.raw`百分之\s*(?<rate>${amount})`,
    String.raw`(?<percent>${amount})\s*[%％]`,
    String.raw`(?<money>${amount})\s*(?<currency>万元|亿元|元|块)`,
    String.raw`(?<![\d:：])(?<hours>[01]?\d|2[0-3])[:：](?<minutes>[0-5]\d)(?![\d:：])`,
    String.raw`(?<spokenHour>${integer})\s*(?:点|时)\s*(?:(?<spokenMinute>${integer})\s*分(?!钟)|(?<half>半))`,
    String.raw`(?<count>${amount})\s*(?<unit>[万亿]?(?:${unitsOfMeasure}))`,
    String.raw`(?<bare>${amount})\s*(?<scale>万|亿)`,
  ].join('|'),
  'dgu',
)
function slots(raw) {
  const groups = new Map()
  function put(unit, at, length, val, style) {
    if (!groups.has(unit)) groups.set(unit, [])
    const field = { at, length, val, style }
    groups.get(unit).push(field)
    return field
  }
  for (const m of raw.matchAll(fields)) {
    const { hours, minutes, spokenHour, spokenMinute, half } = m.groups
    if (hours || spokenHour) {
      // Match clock minutes only to other clock minutes, never to a
      // duration, score or amount. Keep offsets in the original spelling.
      const hour = hours || spokenHour
      const minute = minutes || spokenMinute || half
      if (quantity(hour) == null || (!half && quantity(minute) == null)) continue
      const h = Number(quantity(hour))
      const mnt = half ? 30 : Number(quantity(minute))
      if (!(h <= 23 && mnt < 60)) continue
      const indices = m.indices.groups
      const at = (indices.minutes || indices.spokenMinute || indices.half)[0]
      const clock = put('点', m.index, hour.length, String(h), hours && hour.length === 2 ? 'padded' : '')
      clock.span = m[0].length
      clock.minute = put(
        'clock-minute',
        at,
        minute.length,
        String(mnt),
        minutes ? 'padded' : half ? 'half' : '',
      )
      continue
    }
    const { week, day, rate, percent, money, currency, count, unit: measure, bare, scale } = m.groups
    const token = day || rate || percent || money || count || bare
    // 几十 is an estimate, not the exact quantity 十.
    if (raw[m.index - 1] === '几' && /^[十百千万亿]/u.test(token)) continue
    const full = measure?.replace(/\s/gu, '')
    const extraHalf = !!full?.startsWith('个半')
    const label = full?.replace('个半', '个') || currency || scale
    const unit = week
      ? 'weekday'
      : rate || percent
        ? '%'
        : { 时: '点', 号: '日', 块: '元', 个小时: '小时', 个人: '人', 个星期: '周', 个工作日: '工作日' }[
            label
          ] || label
    if (unit === '年级' && /^[零〇一二两三四五六七八九]{2,}$/u.test(token)) continue
    // 零件 is usually the noun "part", even after a real count in
    // 两件备用零件. Keep 0件 and explicit statements such as 总计为零件.
    if (
      token === '零' &&
      label === '件' &&
      m[0] === '零件' &&
      !/(?:为|共计|合计|总计|等于)$/u.test(raw.slice(Math.max(0, m.index - 2), m.index))
    )
      continue
    // Adjacent digits in spoken ranges and common non-measure words
    // are insufficient evidence for a numeric alternative.
    if (unit !== '年' && /^(?:一两|两三|二三|三四|四五|五六|六七|七八|八九)$/u.test(token)) continue
    // Repeated number words in spontaneous speech ("一一件") are
    // ambiguous. Never offer "11件" on that evidence. Keep digit-by-digit
    // years, dates, identifiers and actual Arabic numerals intact.
    if (!['年', '日'].includes(unit) && /^([一二两三四五六七八九])\1+$/u.test(token)) continue
    const next = raw[m.index + m[0].length] || ''
    if (unit === '个' && /^\s*半/u.test(raw.slice(m.index + m[0].length))) continue
    if (unit === '年' && next === '轻' && token === '一') continue
    if (next === '儿' && (label === '块' || label === '点')) continue
    // Enumeration and expressions of degree must not shift the index
    // of a real clock later in the same utterance. Keep explicit times
    // such as 下午一点 and the clock-with-minutes branch above.
    if (label === '点') {
      const left = raw.slice(Math.max(0, m.index - 8), m.index).trimEnd()
      const right = raw.slice(m.index + m[0].length)
      if (left.endsWith('第')) continue
      if (
        token === '一' &&
        (/(?:多|少|再|稍微|适当)(?:留|用|拿|给|加|做|弄|写|说|讲|看|走|问|买|补|发|等|准备|安排|提供|调整)$/u.test(
          left,
        ) ||
          /(?:进来|出来|往前|往后|往左|往右|放宽|抓紧|便宜|清楚|详细|具体|明确|简单|仔细)$/u.test(left) ||
          /^(?:也|都)(?:不|没)/u.test(right))
      )
        continue
    }
    if (token === '一') {
      const before = raw[m.index - 1] || ''
      if (label === '块' && next !== '钱') {
        const right = raw.slice(m.index + m[0].length).trimStart()
        // 一块 can also mean "together". An amount later in this
        // sentence must stay aligned with its own independent reading.
        if (
          /[这那在到]/u.test(before) ||
          /^(?:去|来|走|吃|聊|商量|讨论|研究|合作|开会|出发|完成|参加)/u.test(right)
        )
          continue
        if (
          /(?:大家|我们|他们|咱们|你们|全员)都$/u.test(raw.slice(Math.max(0, m.index - 4), m.index)) &&
          /^\p{Script=Han}/u.test(right) &&
          !/^(?:[零一二三四五六七八九毛多钱]|人民币)/u.test(right)
        )
          continue
      }
      if (label === '点' && (/[这那有多大小好远近快慢高低早晚少差]/u.test(before) || next === '点')) continue
    }
    if (label === '分' && /[类析工歧支区享配]/u.test(next)) continue
    const val = week && '日天'.includes(token) ? '7' : quantity(token)
    if (val == null) continue
    const limit = { 点: 24, 月: 12, 日: 31 }[unit]
    if (limit && (Number(val) > limit || (unit !== '点' && Number(val) < 1))) continue
    if (extraHalf && (!/^\d+$/u.test(val) || token.includes('.') || token.includes('点'))) continue
    const field = put(unit, m.index + m[0].indexOf(token), token.length, extraHalf ? val + '.5' : val)
    if (extraHalf) field.halfUnit = true
    if (full) field.span = m[0].length
  }
  return groups
}

export function needsNumberCheck(text) {
  return /[\u4e00-\u9fff]/u.test(text) && slots(text).size > 0
}

function period(text, clock) {
  return text
    .slice(Math.max(0, clock.at - 8), clock.at)
    .match(/(凌晨|早上|上午|中午|下午|傍晚|晚上)\s*$/u)?.[1]
}

// Interpret a daypart only to check agreement. Never transfer a
// 24-hour figure into a 12-hour phrase or discard an explicit AM/PM.
function hourOfDay(clock, part) {
  const hour = Number(clock.val)
  if (hour === 12 && (part === '凌晨' || part === '晚上')) return 0
  if (hour > 0 && hour < 12 && ['下午', '傍晚', '晚上'].includes(part)) return hour + 12
  return hour
}

function clockFormats(text, a, second, b) {
  const left = period(text, a)
  const right = period(second, b)
  if (left && right && left !== right) return 'conflict'
  const uses24Hours = (clock) => Number(clock.val) > 12
  if (left === right && (!left || uses24Hours(a) === uses24Hours(b))) return
  if (hourOfDay(a, left) === hourOfDay(b, right) && (a.minute?.val ?? '0') === (b.minute?.val ?? '0'))
    return 'equivalent'
  // The same hour may be spoken with or without the period. With
  // different hour figures there is no safe partial substitution.
  if (a.val !== b.val || (!left && a.style === 'padded') || (!right && b.style === 'padded'))
    return 'conflict'
}

export function disputedTime(text, second) {
  const a = slots(text).get('点')
  if (!a) return false
  const b = slots(second).get('点')
  if (a.length !== b?.length || !a.some((t, i) => clockFormats(text, t, second, b[i]) === 'conflict'))
    return false
  const frame = (s) =>
    s
      .replace(fields, '#')
      .replace(/(?:凌晨|早上|上午|中午|下午|傍晚|晚上)\s*#/gu, '#')
      .replace(/[^\p{L}\p{N}#]/gu, '')
  return frame(text) === frame(second)
}

// Review values in speech order. Grouping only by matching unit can
// exchange a deposit denominated in 万元 with a balance in 元.
function alignedFields(groups) {
  return Array.from(groups, ([unit, entries]) =>
    unit === 'clock-minute' ? [] : entries.map((field) => ({ unit, field })),
  )
    .flat()
    .sort((a, b) => a.field.at - b.field.at)
}

export function compareNumbers(text, second) {
  const primary = slots(text)
  const proof = slots(second)
  const changes = []
  function change(a, b, unit) {
    if (b.val === a.val || b.val.length > 10) return
    let value = unit === 'weekday' ? (Number(b.val) === 7 ? '日' : digits[Number(b.val)]) : b.val
    if (a.style === 'padded') value = value.padStart(2, '0')
    if (a.style === 'half') value += '分'
    changes.push({ ...a, value })
  }
  const original = alignedFields(primary)
  const other = alignedFields(proof)
  // Extra unrelated fillers should not hide a disagreement on a unique
  // amount. Never move a number across another matched position.
  let last = -1
  const offsets = new Map()
  for (const [i, { unit, field: a }] of original.entries()) {
    const position = offsets.get(unit) || 0
    offsets.set(unit, position + 1)
    const candidates = proof.get(unit)
    if (primary.get(unit).length !== candidates?.length) continue
    const b = candidates[position]
    if (b.at <= last) return ''
    last = b.at
    if (original.length === other.length && other[i].field !== b) continue
    // A minute belongs only to its own hour. Matching minute lists
    // separately can silently move a half-hour from one time to another.
    // Copy the entire duration when either side has an explicit 半.
    // Replacing just the numeral would add the half a second time.
    if (a.halfUnit || b.halfUnit) {
      if (a.val !== b.val && b.val.length <= 10)
        changes.push({ at: a.at, length: a.span, value: second.slice(b.at, b.at + b.span) })
      continue
    }
    if (unit === '点') {
      if (clockFormats(text, a, second, b)) continue
      if (
        /^(?:过|差|一刻|三刻|多)/u.test(text.slice(a.at + a.span)) ||
        /^(?:过|差|一刻|三刻|多)/u.test(second.slice(b.at + b.span))
      )
        continue
      if (!!a.minute !== !!b.minute) {
        if (a.val !== b.val || (a.minute || b.minute).val !== '0') {
          changes.push({ at: a.at, length: a.span, value: second.slice(b.at, b.at + b.span) })
        }
        continue
      }
      if (a.minute && b.minute) change(a.minute, b.minute, 'clock-minute')
    }
    change(a, b, unit)
  }
  if (!changes.length) return ''
  for (const { at, length, value } of changes.sort((a, b) => b.at - a.at)) {
    text = text.slice(0, at) + value + text.slice(at + length)
  }
  return text
}

// A numeric hit in the local evaluation requires the unit as well as the
// value. Keep duplicates so two amounts need two distinct occurrences.
export function measuredQuantities(text, { wholeClocks = false } = {}) {
  const result = []
  for (const [unit, entries] of slots(text.normalize('NFKC'))) {
    for (const { at, val } of entries) result.push({ at, unit, val })
  }
  const facts = []
  for (const { unit, val } of result.sort((a, b) => a.at - b.at)) {
    // An explicit 09:00 is equivalent to 九点. A distinct minute
    // cannot partially satisfy 九点 or a separate duration in minutes.
    if (unit === 'clock-minute' && wholeClocks) {
      if (val !== '0') facts[facts.length - 1] += '分=' + val
    } else facts.push((unit === 'clock-minute' ? '分' : unit) + '=' + val)
  }
  return facts
}

// Equate decimal currency scales only for the warning check. No floating
// point conversions, no changed display units or inferred amounts.
function comparable(value) {
  const match = /^(万|亿)?元=(\d+)(?:\.(\d+))?$/u.exec(value)
  if (!match) return value
  const [, scale, whole, fraction = ''] = match
  const shift = scale === '万' ? 4 : scale === '亿' ? 8 : 0
  const integer = (whole + fraction.slice(0, shift).padEnd(shift, '0')).replace(/^0+(?=\d)/u, '')
  return '元=' + integer + '.' + fraction.slice(shift).replace(/0+$/u, '')
}

// Do not splice a different unit into the transcript. Only flag a
// disagreement if every word outside the quantities is identical.
export function disputedUnit(text, second) {
  const a = measuredQuantities(text, { wholeClocks: true })
  const b = measuredQuantities(second, { wholeClocks: true })
  if (!a.length || a.length !== b.length) return false
  if (
    !a.some(
      (value, i) => value.split('=')[0] !== b[i].split('=')[0] && comparable(value) !== comparable(b[i]),
    )
  )
    return false
  const frame = (value) =>
    value
      .normalize('NFKC')
      .replace(fields, '#')
      .replace(/[^\p{L}\p{N}#]/gu, '')
  return frame(text) === frame(second)
}

// A speaker may have given an estimate. Matching a precise reading
// from a different decoder is only grounds for a warning, never rounding.
const estimates = new RegExp(
  String.raw`(?:[零〇一二两三四五六七八九十百千万亿0-9]{0,8}[十百千万亿0-9][几多来]|几[十百千])(?<unit>[万亿]?(?:${unitsOfMeasure}|元|块)|万|亿)`,
  'gu',
)

function estimateAgainst(estimate, exact) {
  if (!/[几多来]/u.test(estimate)) return false
  const compact = (s) => s.normalize('NFKC').replace(/[\s，。！？；、]/gu, '')
  const a = compact(estimate)
  const b = compact(exact)
  const estimatesFound = [...a.matchAll(estimates)]
  if (!estimatesFound.length) return false
  const measurements = [...b.matchAll(fields)].filter(
    (m) => b[m.index - 1] !== '几' && measuredQuantities(m[0]).length,
  )
  for (const m of estimatesFound) {
    const before = a.slice(Math.max(0, m.index - 2), m.index)
    const after = a.slice(m.index + m[0].length, m.index + m[0].length + 2)
    for (const other of measurements) {
      if (!other[0].endsWith(m.groups.unit)) continue
      const start = other.index
      const end = start + other[0].length
      if (
        (before ? b.slice(Math.max(0, start - before.length), start) === before : !start) &&
        (after ? b.slice(end, end + after.length) === after : end === b.length)
      )
        return true
    }
  }
  return false
}

export function disputedEstimate(text, candidate) {
  return estimateAgainst(text, candidate) || estimateAgainst(candidate, text)
}
