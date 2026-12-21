import { DateTime } from 'luxon'
import { DEFAULT_HOLIDAY_CONFIG, nextChineseWorkday } from './holidays.mjs'

const labels = {
  daily: '每天',
  weekdays: '每个工作日',
  cn_workdays: '中国法定工作日',
  weekly: '每周',
  monthly: '每月',
}
export function validRule(rule) {
  return (
    typeof rule === 'string' &&
    (Object.hasOwn(labels, rule) || (/^after:[1-9]\d{0,2}$/.test(rule) && Number(rule.slice(6)) <= 365))
  )
}
export function repeatLabel(rule) {
  if (!validRule(rule)) return '不重复'
  return labels[rule] || '完成 ' + rule.slice(6) + ' 天后'
}
const date = (value) => DateTime.fromISO(value, { zone: 'Asia/Shanghai' })
export function nextDate(rule, anchor, base, holidayConfig = null) {
  if (!validRule(rule) || !anchor || !base) return null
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

// Quick actions in lists, calendars and the inspector act on one occurrence.
// The full editor can opt in to series-wide changes with its original version.
export function scopeTaskEdit(record, op, changes) {
  if (
    record.kind !== 'task' || !record.seriesId || !record.seriesActive ||
    record.status !== 'active' || !['update', 'cancel'].includes(op)
  ) return changes
  return {
    ...changes,
    repeatScope: changes.status === 'completed' ? 'once' : changes.repeatScope ?? 'once',
    seriesVersion: changes.seriesVersion ?? record.seriesVersion,
  }
}
