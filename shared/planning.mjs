import { DateTime } from 'luxon'
import { calendarForLookup, isChineseWorkday } from './holidays.mjs'

const zone = 'Asia/Shanghai'
export const DEFAULT_HOURS = Object.freeze({
  start: '09:00',
  end: '18:00',
  breakStart: '12:00',
  breakEnd: '13:00',
  workdaysOnly: true,
  defaultMinutes: 30,
})

function minute(time) {
  if (typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
}

function clock(n) {
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
}

function workWindows(hours) {
  const start = minute(hours.start)
  const end = minute(hours.end)
  if (!(end > start)) return []
  if (hours.breakStart === '' && hours.breakEnd === '') return [[start, end]]
  const a = minute(hours.breakStart)
  const b = minute(hours.breakEnd)
  if (!(b > a)) return []
  return [
    [start, Math.min(end, a)],
    [Math.max(start, b), end],
  ].filter(([lo, hi]) => lo < hi)
}

const live = (item) => !item.deletedAt && !item.hidden && item.status !== 'cancelled'

// Convert meeting timestamps just once per requested range. An imported meeting
// may have identical start and end timestamps but a known recording length.
function prepare({ hours, holidays, now, blocks = [], meetings = [] }) {
  const config = { ...DEFAULT_HOURS, ...hours }
  const current = now ? DateTime.fromISO(now, { zone }) : null
  if (current && !current.isValid) throw new RangeError('当前时间无效')
  const byDate = new Map()
  const booked = new Set()
  for (const block of blocks) {
    if (!live(block)) continue
    if (block.taskId) booked.add(block.taskId)
    if (!byDate.has(block.date)) byDate.set(block.date, [])
    byDate.get(block.date).push(block)
  }
  const intervals = []
  for (const meeting of meetings) {
    if (!live(meeting) || !meeting.startedAt) continue
    const start = +DateTime.fromISO(meeting.startedAt, { zone })
    let end = meeting.endedAt && +DateTime.fromISO(meeting.endedAt, { zone })
    if (!(end > start)) {
      end = start + (meeting.durationSeconds || 0) * 1000
      if (meeting.status === 'recording' && current && start < +current + 60000) {
        // The current minute is in use. Do not guess when the recording will end.
        end = Math.max(end, +current + 60000)
      }
    }
    if (end > start) intervals.push({ meeting, start, end })
  }
  return {
    hours: config,
    windows: workWindows(config),
    holidays: calendarForLookup(holidays),
    today: current?.toISODate(),
    elapsed: current && current.hour * 60 + current.minute,
    byDate,
    booked,
    intervals,
  }
}

function occupancy(date, midnight, blocks, intervals) {
  const rows = []
  function add({ id, title }, kind, lo, hi) {
    if (!(lo < hi)) return
    const start = clock(Math.floor(lo))
    const end = clock(Math.ceil(hi))
    rows.push({ lo, hi, item: { id, kind, title, date, start, end } })
  }
  for (const block of blocks) {
    add(block, 'block', minute(block.start), minute(block.end))
  }
  for (const { meeting, start, end } of intervals) {
    if (end <= midnight || start >= midnight + 86400000) continue
    add(meeting, 'meeting', Math.max(0, (start - midnight) / 60000), Math.min(1440, (end - midnight) / 60000))
  }
  return rows.sort((a, b) => a.lo - b.lo || a.hi - b.hi)
}

function conflictPairs(rows) {
  // Compare actual instants before rounding to display minutes. Adjacent
  // meetings that switch mid-minute do not overlap.
  const conflicts = []
  for (const [i, first] of rows.entries()) {
    for (let j = i + 1; j < rows.length && rows[j].lo < first.hi; j++) {
      const next = rows[j]
      conflicts.push({
        a: first.item,
        b: next.item,
        start: next.item.start,
        end: clock(Math.ceil(Math.min(first.hi, next.hi))),
      })
    }
  }
  return conflicts
}

function availability(date, context) {
  const { hours, windows, holidays, today, elapsed, byDate, intervals } = context
  const midnight = DateTime.fromISO(date, { zone })
  if (!midnight.isValid || midnight.toISODate() !== date)
    return { date, working: false, busyMinutes: 0, free: [], rows: [] }
  const working = !hours.workdaysOnly || isChineseWorkday(date, holidays)
  const rows = occupancy(date, +midnight, byDate.get(date) || [], intervals)
  const free = []
  let busyMinutes = 0
  const earliest = date < today ? 1440 : date === today ? elapsed : 0
  function gap(lo, hi) {
    const start = Math.max(lo, earliest)
    if (hi > start) free.push({ date, start: clock(start), end: clock(hi), minutes: hi - start })
  }
  // A single cursor per work window counts overlapping reservations once.
  // Elapsed time clips free slots only. Occupancy always covers the entire day.
  for (const [start, end] of working ? windows : []) {
    let cursor = start
    for (const { lo, hi } of rows) {
      if (lo >= end) break
      if (hi <= cursor) continue
      const busyStart = Math.max(Math.floor(lo), cursor)
      gap(cursor, busyStart)
      cursor = Math.min(Math.ceil(hi), end)
      busyMinutes += cursor - busyStart
      if (cursor === end) break
    }
    gap(cursor, end)
  }
  return { date, working, busyMinutes, free, rows }
}

function summarize(date, context) {
  const { rows, free, ...summary } = availability(date, context)
  return {
    ...summary,
    free,
    freeMinutes: free.reduce((sum, slot) => sum + slot.minutes, 0),
    occupied: rows.map(({ item }) => item),
    conflicts: conflictPairs(rows),
  }
}

export function analyzeDay(options) {
  return summarize(options.date, prepare(options))
}

export function analyzeDays({ dates, ...options }) {
  const context = prepare(options)
  return dates.map((date) => summarize(date, context))
}

function orderedTasks(tasks, preferences) {
  const unique = new Map()
  for (const task of tasks) {
    if (!task.id || unique.has(task.id) || (task.kind && task.kind !== 'task')) continue
    if (task.status === 'active' && live(task)) unique.set(task.id, task)
  }
  const rank = (t) => preferences.get(t.id)?.index ?? preferences.size
  const limit = (t) => t.planDate || t.dueDate || '9999-12-31'
  const priority = { high: 0, medium: 1, low: 2 }
  return [...unique.values()].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      limit(a).localeCompare(limit(b)) ||
      (priority[a.priority] ?? 3) - (priority[b.priority] ?? 3) ||
      Number(!!b.planDate) - Number(!!a.planDate) ||
      (b.estimateMinutes || 0) - (a.estimateMinutes || 0),
  )
}

// Reserve the exact suggested time only if the entire task fits. Both halves
// of the remaining gap remain available to the following tasks.
function reserve(slots, duration, suggestion, eligible) {
  const preferred = minute(suggestion?.start)
  let index = slots.findIndex(
    (slot) =>
      slot.date === suggestion?.date &&
      eligible(slot) &&
      slot.lo <= preferred &&
      preferred + duration <= slot.hi,
  )
  const matched = index !== -1
  if (!matched) index = slots.findIndex((slot) => eligible(slot) && slot.hi - slot.lo >= duration)
  if (index === -1) return null
  const { date, lo, hi } = slots[index]
  const start = matched ? preferred : lo
  const end = start + duration
  const rest = []
  if (lo < start) rest.push({ date, lo, hi: start })
  if (end < hi) rest.push({ date, lo: end, hi })
  slots.splice(index, 1, ...rest)
  return { date, start: clock(start), end: clock(end), matched }
}

export function scheduleTasks({ tasks = [], from, days = 1, suggestions = [], today, ...options }) {
  const first = DateTime.fromISO(from, { zone })
  if (!first.isValid || first.toISODate() !== from || !Number.isInteger(days) || days < 1 || days > 14) {
    throw new RangeError('请选择有效起始日期和 1 至 14 天的排期范围')
  }
  const context = prepare(options)
  const calendar = Array.from({ length: days }, (_, i) =>
    availability(first.plus({ days: i }).toISODate(), context),
  )
  const slots = calendar.flatMap(({ free }) =>
    free.map(({ date, start, end }) => ({ date, lo: minute(start), hi: minute(end) })),
  )
  const preferences = new Map()
  if (Array.isArray(suggestions)) {
    for (const item of suggestions) {
      if (item?.taskId && !preferences.has(item.taskId))
        preferences.set(item.taskId, { item, index: preferences.size })
    }
  }
  const scheduled = []
  const unscheduled = []
  for (const task of orderedTasks(tasks, preferences)) {
    const { title, id: taskId, planDate, dueDate } = task
    const overdue = dueDate && dueDate < (today ?? context.today)
    const warning = overdue ? '已逾期（' + dueDate + ' 截止），' : ''
    const skip = (reason) => unscheduled.push({ taskId, title, reason: warning + reason })
    if (context.booked.has(taskId)) {
      skip('已有时间块，请直接调整原安排')
      continue
    }
    const duration = task.estimateMinutes ?? context.hours.defaultMinutes
    if (!Number.isInteger(duration) || duration <= 0) {
      skip('请检查预计时长')
      continue
    }
    const eligible = ({ date }) =>
      (!planDate || date === planDate) && (!dueDate || overdue || date <= dueDate)
    const suggestion = preferences.get(taskId)?.item
    const placement = reserve(slots, duration, suggestion, eligible)
    if (!placement) {
      if (planDate && (planDate < from || planDate > calendar.at(-1).date || planDate < context.today))
        skip('原计划日 ' + planDate + ' 不在可排范围内，请先调整计划日')
      else if (!calendar.some(eligible)) skip('截止日 ' + dueDate + ' 早于可安排日期')
      else if (!calendar.some((day) => eligible(day) && day.working)) skip('可安排日期均为休息日')
      else skip('可排时段内没有连续 ' + duration + ' 分钟的空闲')
      continue
    }
    const { matched, ...time } = placement
    const modelReason =
      matched && typeof suggestion.reason === 'string' && suggestion.reason.trim().slice(0, 160)
    const reason = modelReason || (planDate ? '按原计划日安排' : '按可用时间安排') + ' ' + duration + ' 分钟'
    scheduled.push({ taskId, title, ...time, reason: warning + reason })
  }
  return { scheduled, unscheduled }
}
