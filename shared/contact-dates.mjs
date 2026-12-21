import calendar from 'solarlunar'

export const MIN_YEAR = 1900
export const MAX_YEAR = 2100
const validYear = (year) => Number.isInteger(year) && year >= MIN_YEAR && year <= MAX_YEAR
const dayMs = 86_400_000
const lunarYearStart = [Date.UTC(MIN_YEAR, 0, 31)]
for (let year = MIN_YEAR; year < MAX_YEAR; year++)
  lunarYearStart.push(lunarYearStart.at(-1) + calendar.lYearDays(year) * dayMs)

export function lunarDayName(day) {
  return Number.isInteger(day) && day >= 1 && day <= 30 ? calendar.toChinaDay(day) : ''
}

// Two month boundaries in the packaged table differ from the HKO almanac.
// Keep the adjacent pair's total unchanged. See T1933c.txt and T2097c.txt at
// https://www.hko.gov.hk/tc/gts/time/calendar/text/files/
function monthLength(year, month, leap) {
  if (year === 1933 && leap && month === 5) return 30
  if (year === 1933 && month === 6) return 29
  if (year === 2097 && month === 6) return 29
  if (year === 2097 && month === 7) return 30
  return leap ? calendar.leapDays(year) : calendar.monthDays(year, month)
}

// With no birth year allow only dates possible in at least one supported year.
const leapLimits = new Map()
for (let year = MIN_YEAR; year <= MAX_YEAR; year++) {
  const m = calendar.leapMonth(year)
  if (m) leapLimits.set(m, Math.max(leapLimits.get(m) || 0, monthLength(year, m, true)))
}

export function lunarMonths(year) {
  if (year !== null && !validYear(year)) return []
  const months = []
  for (let month = 1; month <= 12; month++) {
    const label = calendar.toChinaMonth(month)
    const days = year === null ? 30 : monthLength(year, month, false)
    months.push({ month, leap: false, label, days })
    const leapDays =
      year === null
        ? leapLimits.get(month)
        : calendar.leapMonth(year) === month
          ? monthLength(year, month, true)
          : 0
    if (leapDays) months.push({ month, leap: true, label: '闰' + label, days: leapDays })
  }
  return months
}

export function isContactDate(date) {
  if (!date || typeof date !== 'object' || Array.isArray(date)) return false
  const { year, month, day, leap } = date
  if (year !== null && !validYear(year)) return false
  if (
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isInteger(day) ||
    day < 1 ||
    typeof leap !== 'boolean'
  )
    return false
  if (date.calendar === 'solar') return !leap && day <= calendar.solarDays(year ?? 2000, month)
  if (date.calendar !== 'lunar') return false
  if (year === null) return day <= (leap ? leapLimits.get(month) || 0 : 30)
  if (leap && calendar.leapMonth(year) !== month) return false
  return day <= monthLength(year, month, leap)
}

const digits = '零一二三四五六七八九'
const values = new Map([
  ['正', 1],
  ['冬', 11],
  ['腊', 12],
  ['廿', 20],
])
for (let i = 1; i <= 31; i++) {
  const tens = i < 10 ? '' : (i < 20 ? '' : digits[Math.floor(i / 10)]) + '十'
  values.set(tens + (i % 10 ? digits[i % 10] : ''), i)
  if (i <= 30) values.set(lunarDayName(i), i)
}
const readNumber = (text) => (/^\d{1,2}$/.test(text) ? Number(text) : values.get(text))
const readYear = (text) =>
  text ? Number(text.replace(/[〇零一二三四五六七八九]/g, (c) => (c === '〇' ? 0 : digits.indexOf(c)))) : null

export function parseContactDate(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  const text = value
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, '')
    .replaceAll('曆', '历')
    .replaceAll('農', '农')
    .replaceAll('陰', '阴')
    .replaceAll('陽', '阳')
    .replaceAll('閏', '闰')
    .replaceAll('臘', '腊')
  const prefix = text.match(/^(农历|阴历|阳历|公历)/)?.[0] || ''
  const raw = text.slice(prefix.length)
  const lunarPrefix = prefix === '农历' || prefix === '阴历'
  const numeric = raw.match(/^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/)
  let result
  if (numeric) {
    result = {
      calendar: lunarPrefix ? 'lunar' : 'solar',
      year: +numeric[1],
      month: +numeric[3],
      day: +numeric[4],
      leap: false,
    }
  } else {
    const parts = raw.match(
      /^(?:(\d{4}|[〇零一二三四五六七八九]{4})年)?(闰?)([\d一二三四五六七八九十正冬腊]{1,2})月([\d一二三四五六七八九十廿初]{1,3})([日号號]?)$/,
    )
    if (!parts) return null
    const [, year, leap, m, d, suffix] = parts
    const lunar = !!(lunarPrefix || leap || /[正冬腊]/.test(m) || /[初廿]/.test(d))
    if (lunar && prefix && !lunarPrefix) return null
    // “八月十五” can denote either calendar. A clear marker disambiguates it.
    if (!lunar && !prefix && !suffix && !/^\d+$/.test(d)) return null
    result = {
      calendar: lunar ? 'lunar' : 'solar',
      year: readYear(year),
      month: readNumber(m),
      day: readNumber(d),
      leap: !!leap,
    }
  }
  return isContactDate(result) ? result : null
}

export function formatContactDate(date) {
  if (!isContactDate(date)) return ''
  const year = date.year === null ? '' : date.year + '年'
  if (date.calendar === 'solar') return year + date.month + '月' + date.day + '日'
  return '农历' + year + (date.leap ? '闰' : '') + calendar.toChinaMonth(date.month) + lunarDayName(date.day)
}

const iso = (time) => new Date(time).toISOString().slice(0, 10)
export function birthdayInYear(date, year) {
  if (!validYear(year) || !isContactDate(date) || (date.year !== null && year < date.year)) return null
  const { month, day } = date
  if (date.calendar === 'solar')
    return iso(Date.UTC(year, month - 1, Math.min(day, calendar.solarDays(year, month))))
  // Count civil days using the actual length of each month. The library's
  // lunar2solar rejects day 30 of some leap months and the two range edges.
  const leap = calendar.leapMonth(year)
  let offset = 0
  for (let m = 1; m < month; m++) offset += monthLength(year, m, false)
  if (leap && leap < month) offset += monthLength(year, leap, true)
  const useLeap = date.leap && leap === month
  if (useLeap) offset += monthLength(year, month, false)
  offset += Math.min(day, monthLength(year, month, useLeap)) - 1
  return iso(lunarYearStart[year - MIN_YEAR] + offset * dayMs)
}

export function nextBirthday(date, todayISO) {
  if (!isContactDate(date) || typeof todayISO !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(todayISO)) return null
  const [year, month, day] = todayISO.split('-').map(Number)
  if (year < MIN_YEAR || year > MAX_YEAR + 1 || day < 1 || day > calendar.solarDays(year, month)) return null
  // In January, the upcoming birthday may still belong to the prior lunar year.
  const start = Math.max(MIN_YEAR, date.year ?? MIN_YEAR, date.calendar === 'lunar' ? year - 1 : year)
  for (let candidate = start; candidate <= MAX_YEAR; candidate++) {
    const birthday = birthdayInYear(date, candidate)
    if (birthday >= todayISO) return birthday
  }
  return null
}

/**
 * Convert an ISO solar date (YYYY-MM-DD) into HKO-calibrated lunar components for calendar display.
 */
export function solarToLunar(isoDate) {
  if (typeof isoDate !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(isoDate)) return null
  const [y, m, d] = isoDate.split('-').map(Number)
  if (y < MIN_YEAR || y > MAX_YEAR || m < 1 || m > 12 || d < 1 || d > calendar.solarDays(y, m)) return null
  const targetMs = Date.UTC(y, m - 1, d)
  if (targetMs < lunarYearStart[0]) return null
  let lunarYear = y
  while (lunarYear > MIN_YEAR && lunarYearStart[lunarYear - MIN_YEAR] > targetMs) lunarYear--
  while (lunarYear < MAX_YEAR && lunarYearStart[lunarYear - MIN_YEAR + 1] <= targetMs) lunarYear++
  let rem = Math.round((targetMs - lunarYearStart[lunarYear - MIN_YEAR]) / dayMs)
  const leap = calendar.leapMonth(lunarYear)
  for (let month = 1; month <= 12; month++) {
    const len = monthLength(lunarYear, month, false)
    if (rem < len) {
      const day = rem + 1
      const monthLabel = calendar.toChinaMonth(month)
      const dayLabel = lunarDayName(day)
      return {
        year: lunarYear,
        month,
        day,
        leap: false,
        monthLabel,
        dayLabel,
        shortLabel: day === 1 ? monthLabel : dayLabel,
      }
    }
    rem -= len
    if (leap === month) {
      const leapLen = monthLength(lunarYear, month, true)
      if (rem < leapLen) {
        const day = rem + 1
        const monthLabel = '闰' + calendar.toChinaMonth(month)
        const dayLabel = lunarDayName(day)
        return {
          year: lunarYear,
          month,
          day,
          leap: true,
          monthLabel,
          dayLabel,
          shortLabel: day === 1 ? monthLabel : dayLabel,
        }
      }
      rem -= leapLen
    }
  }
  return null
}
