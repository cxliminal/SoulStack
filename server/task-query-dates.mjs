import { DateTime } from 'luxon'
import { mentionedDay, parseCalendarNumber } from './reminder-time.mjs'
import { calendarForLookup, dayInfo, DEFAULT_HOLIDAY_CONFIG } from '../shared/holidays.mjs'

const amount = '[零〇一二三四五六七八九十百两0-9]{1,6}'
const rolling = new RegExp(`(?:最近|近|过去|未来|接下来)(${amount})(天|周|星期|礼拜)`, 'g')
const calendarDay = new RegExp(
  `(?:上上|上|这|本|下下|下)?个?(?:周|星期|礼拜)(?!日程|一共)[一二三四五六日天1-7]|` +
    `(?:(?:\\d{4}[年/-]|明年|今年|去年)?${amount}[月/-]|(?:上上|上|这|本|下下|下)个?月)${amount}[日号]?|` +
    `前天|昨日|昨天|昨晚|今天|今日|今晚|今早|今夜|明天|明日|明晚|明早|大后天|后天`,
  'g',
)
const calendarPeriod = new RegExp(
  `(?:上上|上|这|本|下下|下)个?(?:周末|周|星期|礼拜|月|季度)|` +
    `(?:(?:\\d{4}年|明年|今年|去年)?(?:${amount}月|第?[一二三四1-4]季度))|\\d{4}年|明年|今年|去年`,
  'g',
)
const offsets = { 上上: -2, 上: -1, 本: 0, 这: 0, 下: 1, 下下: 2 }
const between = /^(?:到|至|~|—|–|-)$/
const and = /^(?:与|和|或|以及|、|,|还有|及)$/
const directional = /^(?:之|以)?(?:前|后)|^起/

function interval(first, last = first) {
  if (!first?.isValid || !last?.isValid || last < first) return null
  return { from: first.toISODate(), through: last.toISODate() }
}

function reference(raw, today, holidays, previous) {
  const relativeMonth = raw.match(/^(上上|上|这|本|下下|下)个?月(.+?)[日号]?$/)
  if (relativeMonth) {
    const month = today.startOf('month').plus({ months: offsets[relativeMonth[1]] })
    const day = parseCalendarNumber(relativeMonth[2])
    return day >= 1 && day <= month.daysInMonth ? month.set({ day }) : null
  }
  // In “下周一、周三、周日” the following weekdays belong to the
  // same week. Dates without a year can cross from December to January.
  if (previous && /^(?:周|星期|礼拜)/.test(raw)) return mentionedDay(raw, previous.startOf('week'), holidays)
  if (previous && /^[^年/-]+月|^\d{1,2}[/-]/.test(raw) && !/^(?:今年|明年|去年)/.test(raw)) {
    const month = parseCalendarNumber(raw.split(/[月/-]/)[0])
    return mentionedDay(previous.year + Number(month < previous.month) + '年' + raw, today, holidays)
  }
  return mentionedDay(raw.replace(/^去年/, today.year - 1 + '年'), today, holidays)
}

function period(raw, today) {
  const relative = raw.match(/^(上上|上|这|本|下下|下)个?(周末|周|星期|礼拜|月|季度)$/)
  if (relative) {
    const [, prefix, unit] = relative
    const key = unit === '月' ? 'month' : unit === '季度' ? 'quarter' : 'week'
    const start = today.startOf(key).plus({ [key]: offsets[prefix] })
    return [unit === '周末' ? start.plus({ days: 5 }) : start, start.endOf(key)]
  }
  const [yearText] = raw.match(/^\d{4}年|^明年|^今年|^去年/) || ['']
  const year = /^\d/.test(yearText)
    ? Number(yearText.slice(0, 4))
    : today.year + ({ 明年: 1, 去年: -1 }[yearText] || 0)
  const suffix = raw.slice(yearText.length)
  const quarter = suffix.endsWith('季度')
  const n = parseCalendarNumber(suffix.replace(/^第|(?:季度|月)$/g, ''))
  const month = quarter ? 3 * n - 2 : suffix ? n : 1
  if (!(month >= 1 && month <= 12) || !year) return null
  const start = DateTime.fromObject({ year, month, day: 1 }, { zone: today.zone })
  return [start, start.endOf(quarter ? 'quarter' : suffix ? 'month' : 'year')]
}

function parts(text, matches) {
  return matches.map((match, i) => ({
    raw: match[0],
    join: i ? text.slice(matches[i - 1].index + matches[i - 1][0].length, match.index) : '',
    tail: text.slice(match.index + match[0].length),
  }))
}

export function queryDates(text, now, holidays) {
  const today = now.startOf('day')
  const spans = [...text.matchAll(rolling)]
  if (spans.length) {
    if (spans.length > 1 || text.replace(rolling, '').match(calendarDay)) {
      return null
    }
    const [raw, count, unit] = spans[0]
    const days = parseCalendarNumber(count) * (unit === '天' ? 1 : 7)
    if (!(days > 0 && days <= 3660)) return null
    return /未来|接下来/.test(raw)
      ? interval(today, today.plus({ days: days - 1 }))
      : interval(today.minus({ days: days - 1 }), today)
  }
  if (/明后天/.test(text)) return interval(today.plus({ days: 1 }), today.plus({ days: 2 }))
  const dates = parts(text, [...text.matchAll(calendarDay)])
  // Refuse mixed or partial periods instead of reporting a precise total for
  // just one of them.
  if (dates.length && text.replace(calendarDay, '').match(calendarPeriod)) return null
  if (dates.length) {
    const days = []
    for (const { raw, join, tail } of dates) {
      if (directional.test(tail) || (join && !and.test(join) && !between.test(join))) return null
      const date = reference(raw, today, holidays, days.at(-1))
      if (!date?.isValid) return null
      days.push(date)
    }
    if (days.length === 1) return interval(days[0])
    if (days.length === 2 && between.test(dates[1].join)) return interval(...days)
    if (dates.slice(1).some((p) => !and.test(p.join))) return null
    return { days: [...new Set(days.map((d) => d.toISODate()))].sort() }
  }
  const periods = parts(text, [...text.matchAll(calendarPeriod)])
  if (periods.length) {
    if (
      periods.length > 2 ||
      (periods.length === 2 && !between.test(periods[1].join)) ||
      directional.test(periods.at(-1).tail)
    )
      return null
    const first = period(periods[0].raw, today)
    const last = periods.length === 1 ? first : period(periods[1].raw, today)
    return first && last ? interval(first[0], last[1]) : null
  }
  const mentioned = mentionedDay(text, today, holidays)
  if (mentioned) return interval(mentioned)
  if (/周末/.test(text)) return interval(today.startOf('week').plus({ days: 5 }), today.endOf('week'))
  return {}
}

export function dayFilter(text, holidays) {
  if (/下一?个?(?:法定)?工作日/.test(text)) return null
  const type = text.match(/非工作日|休息日|法定工作日|工作日|双休日/)?.[0]
  if (!type) return null
  const calendar = calendarForLookup(holidays || DEFAULT_HOLIDAY_CONFIG)
  const cache = new Map()
  function test(day) {
    if (!cache.has(day)) {
      if (type === '工作日' || type === '双休日') {
        const weekend = DateTime.fromISO(day, { zone: 'utc' }).weekday > 5
        cache.set(day, type === '双休日' ? weekend : !weekend)
      } else {
        const info = dayInfo(day, calendar)
        cache.set(day, Boolean(info && info.isWorkday === (type === '法定工作日')))
      }
    }
    return cache.get(day)
  }
  return { type, test }
}
