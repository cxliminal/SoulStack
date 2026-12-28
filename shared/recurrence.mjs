import { DateTime } from 'luxon'
import { DEFAULT_HOLIDAY_CONFIG, nextChineseWorkday } from './holidays.mjs'

const labels = {
  daily: '每天',
  weekdays: '每个工作日',
  cn_workdays: '中国法定工作日',
  weekly: '每周',
  monthly: '每月',
}
export const maxRepeatHours = 168
export function intervalHours(rule) {
  if (typeof rule !== 'string' || !/^hourly:[1-9]\d{0,2}$/.test(rule)) return null
  const hours = Number(rule.slice(7))
  return hours <= maxRepeatHours ? hours : null
}
export function validRule(rule) {
  return (
    typeof rule === 'string' &&
    (Object.hasOwn(labels, rule) ||
      !!intervalHours(rule) ||
      (/^after:[1-9]\d{0,2}$/.test(rule) && Number(rule.slice(6)) <= 365))
  )
}
export function repeatLabel(rule) {
  if (!validRule(rule)) return '不重复'
  if (intervalHours(rule)) return '每 ' + intervalHours(rule) + ' 小时'
  return labels[rule] || '完成 ' + rule.slice(6) + ' 天后'
}
const date = (value) => DateTime.fromISO(value, { zone: 'Asia/Shanghai' })
const minute = "yyyy-MM-dd'T'HH:mm"

export function reminderOffsetMinutes(plan, remindAt) {
  return remindAt ? date(remindAt).diff(date(plan), 'minutes').minutes : null
}

// Both the occurrence and its alarm must fit inside a bounded series.
export function lastHourlyStart(until, reminderMinutes) {
  return until && reminderMinutes > 0
    ? date(until).minus({ minutes: reminderMinutes }).toFormat(minute)
    : until
}

// The first occurrence and an occurrence exactly on the last minute both count.
function countThrough(hours, start, end) {
  if (!hours || !start.isValid || !end.isValid) return null
  return Math.max(0, Math.floor(end.diff(start, 'hours').hours / hours) + 1)
}

export function hourlyCount(rule, anchor, until, remindAt = null) {
  if (!until || !anchor) return null
  const through = lastHourlyStart(until, reminderOffsetMinutes(anchor, remindAt))
  return countThrough(intervalHours(rule), date(anchor), date(through))
}

// Keep the original minute even when catching up across midnight. Choose the
// first slot strictly after the lower bound, without iterating missed slots.
export function nextHourly(rule, anchor, after = anchor, until = null) {
  if (!anchor || !after) return null
  const hours = intervalHours(rule)
  const start = date(anchor)
  const steps = countThrough(hours, start, date(after))
  if (steps === null) return null
  const next = start.plus({ hours: steps * hours }).toFormat(minute)
  return next.length === 16 && (!until || next <= until) ? next : null
}

export function nextDate(rule, anchor, base, holidayConfig = null) {
  if (!validRule(rule) || intervalHours(rule) || !anchor || !base) return null
  const start = date(anchor)
  const at = date(base)
  if (!start.isValid || !at.isValid) return null
  if (rule.startsWith('after:')) return at.plus({ days: Number(rule.slice(6)) }).toISODate()
  if (at < start) return start.toISODate()
  if (rule === 'monthly') {
    // Clamp Feb 28/29 but keep the original day for March and later months.
    const onDay = (month) => month.set({ day: Math.min(start.day, month.daysInMonth) })
    const current = onDay(at)
    return (current > at ? current : onDay(at.plus({ months: 1 }))).toISODate()
  }
  if (rule === 'weekly') return at.plus({ days: (start.weekday - at.weekday + 7) % 7 || 7 }).toISODate()
  if (rule === 'cn_workdays') {
    return nextChineseWorkday(at.toISODate(), holidayConfig || DEFAULT_HOLIDAY_CONFIG, {
      inclusive: false,
      maxSteps: 366,
    })
  }
  const next = at.plus({ days: 1 })
  return (rule === 'weekdays' && next.weekday > 5 ? next.plus({ days: 8 - next.weekday }) : next).toISODate()
}

export { scopeTaskEdit } from './recurring-edit.mjs'
