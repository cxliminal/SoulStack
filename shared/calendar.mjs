import { DateTime } from 'luxon'
import { birthdayInYear, parseContactDate, solarToLunar } from './contact-dates.mjs'
import { dayInfo, DEFAULT_HOLIDAY_CONFIG } from './holidays.mjs'
import { taskStatus } from './task-status.mjs'

const zone = 'Asia/Shanghai'

export const CALENDAR_LAYERS = [
  { key: 'task', label: '待办与提醒' },
  { key: 'block', label: '独立时间块' },
  { key: 'project', label: '项目与里程碑' },
  { key: 'learning', label: '学习与复习' },
  { key: 'birthday', label: '人脉生日' },
  { key: 'meeting', label: '会议记录' },
  { key: 'automation', label: '定时任务预告' },
]

export function monthGridDates(year, month) {
  const first = DateTime.fromObject({ year, month, day: 1 }, { zone })
  const start = first.minus({ days: first.weekday - 1 })
  const dates = []
  for (let i = 0; i < 42; i++) {
    const dt = start.plus({ days: i })
    dates.push({
      iso: dt.toISODate(),
      day: dt.day,
      month: dt.month,
      year: dt.year,
      weekday: dt.weekday,
      inMonth: dt.month === month,
    })
  }
  return dates
}

export function weekDates(anchorIso) {
  const base = DateTime.fromISO(anchorIso, { zone })
  const monday = base.minus({ days: base.weekday - 1 })
  const dates = []
  for (let i = 0; i < 7; i++) {
    const dt = monday.plus({ days: i })
    dates.push({
      iso: dt.toISODate(),
      day: dt.day,
      month: dt.month,
      year: dt.year,
      weekday: dt.weekday,
      inMonth: true,
    })
  }
  return dates
}

export function dayMeta(isoDate, holidayConfig = DEFAULT_HOLIDAY_CONFIG) {
  const holiday = dayInfo(isoDate, holidayConfig)
  const lunar = solarToLunar(isoDate)
  return {
    iso: isoDate,
    holiday,
    lunar,
    subLabel: holiday?.name || lunar?.shortLabel || '',
  }
}

/**
 * Aggregate all dated Soul Stack records across modules into a Map<isoDate, CalendarEvent[]>.
 * Designed to be memoized per view range / state update.
 */
export function buildCalendarIndex({
  records = [],
  timeBlocks = [],
  taskOnly = false,
  remindersOnly = false,
  includeCancelled = false,
  meetings = [],
  automations = [],
  today = DateTime.now().setZone(zone).toISODate(),
  years = null,
}) {
  const byDate = new Map()
  const add = (date, event) => {
    if (!date || typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date)) return
    let list = byDate.get(date)
    if (!list) {
      list = []
      byDate.set(date, list)
    }
    list.push(event)
  }

  const live = records.filter((r) => !r.deletedAt && !r.hidden)
  const targetYears = years?.length
    ? [...new Set(years)]
    : [Number(today.slice(0, 4)) - 1, Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]

  const reviewDueByDate = new Map()
  const reservations = new Map()
  for (const block of timeBlocks) {
    if (block.taskId) reservations.set(block.taskId, block)
    else if (!taskOnly)
      add(block.date, {
        id: 'block:' + block.id,
        kind: 'block',
        layer: 'block',
        subType: 'block',
        title: block.title,
        time: block.start,
        endTime: block.end,
        status: 'active',
        block,
      })
  }

  for (const r of live) {
    if (taskOnly && r.kind !== 'task') continue
    if (r.kind === 'task') {
      if (r.status === 'cancelled' && !includeCancelled) continue
      const reservation = r.status === 'cancelled' ? null : reservations.get(r.id)
      const block = reservation?.date === r.planDate ? reservation : null
      const remindDate = r.status === 'active' && r.remindAt ? r.remindAt.slice(0, 10) : null
      const remindTime = r.remindAt ? r.remindAt.slice(11, 16) : null
      // All occurrences share one state. Moving the plan date must not
      // change whether the underlying task has missed its deadline.
      const state = taskStatus(r, today)
      const task = {
        recordId: r.id,
        kind: 'task',
        layer: 'task',
        status: r.status,
        state,
        priority: r.priority,
        overdue: state === 'delayed',
        record: r,
      }
      if (remindersOnly) {
        for (const alert of r.autoReminders || []) {
          add(alert.time.slice(0, 10), {
            ...task,
            id: 'auto-rem:' + alert.id,
            subType: 'autoReminder',
            title: alert.label + ' · ' + r.title,
            time: alert.time.slice(11, 16),
          })
        }
        if (remindDate) add(remindDate, {
          ...task, id: 'task-rem:' + r.id, subType: 'reminder', title: '提醒 · ' + r.title, time: remindTime,
        })
        continue
      }
      if (r.planDate) {
        add(r.planDate, {
          ...task,
          id: `task-plan:${r.id}`,
          subType: 'plan',
          title: r.title,
          time: block?.start ?? r.planTime ?? (remindDate === r.planDate ? remindTime : null),
          ...(block && { block, endTime: block.end }),
        })
      }
      if (r.dueDate && r.dueDate !== r.planDate) {
        add(r.dueDate, {
          ...task,
          id: `task-due:${r.id}`,
          subType: 'due',
          title: `截止 · ${r.title}`,
          time: remindDate === r.dueDate ? remindTime : null,
        })
      }
      if (
        remindDate &&
        ((remindDate !== r.planDate && remindDate !== r.dueDate) ||
          ((block || r.planTime) && remindDate === r.planDate && remindTime !== (block?.start ?? r.planTime)))
      ) {
        add(remindDate, {
          ...task,
          id: `task-rem:${r.id}`,
          subType: 'reminder',
          title: `提醒 · ${r.title}`,
          time: remindTime,
        })
      }
    } else if (r.kind === 'project') {
      if (r.status !== 'cancelled' && r.dueDate) {
        add(r.dueDate, {
          id: `project-due:${r.id}`,
          recordId: r.id,
          kind: 'project',
          layer: 'project',
          subType: 'due',
          title: `项目截止 · ${r.title}`,
          time: null,
          status: r.status,
          record: r,
        })
      }
    } else if (r.kind === 'milestone') {
      if (r.dueDate) {
        add(r.dueDate, {
          id: `milestone:${r.id}`,
          recordId: r.projectId,
          kind: 'milestone',
          layer: 'project',
          subType: 'milestone',
          title: `里程碑 · ${r.title}`,
          time: null,
          status: r.status,
          record: r,
        })
      }
    } else if (r.kind === 'learningPlan') {
      if (r.status !== 'cancelled' && r.targetDate) {
        add(r.targetDate, {
          id: `lplan:${r.id}`,
          recordId: r.id,
          kind: 'learningPlan',
          layer: 'learning',
          subType: 'target',
          title: `学习目标 · ${r.title}`,
          time: null,
          status: r.status,
          record: r,
        })
      }
    } else if (r.kind === 'learningStage') {
      if (r.targetDate) {
        add(r.targetDate, {
          id: `lstage:${r.id}`,
          recordId: r.planId,
          kind: 'learningStage',
          layer: 'learning',
          subType: 'stage',
          title: `学习阶段 · ${r.title}`,
          time: null,
          status: r.status,
          record: r,
        })
      }
    } else if (r.kind === 'learningEntry') {
      if (r.studiedOn) {
        add(r.studiedOn, {
          id: `lentry:${r.id}`,
          recordId: r.planId,
          kind: 'learningEntry',
          layer: 'learning',
          subType: 'entry',
          title: r.durationMinutes ? `学习 ${r.durationMinutes}m · ${r.title}` : `学习 · ${r.title}`,
          time: null,
          status: 'completed',
          record: r,
        })
      }
    } else if (r.kind === 'learningCard') {
      if (!r.suspended && r.nextReviewDate) {
        const d = r.nextReviewDate <= today ? today : r.nextReviewDate
        reviewDueByDate.set(d, (reviewDueByDate.get(d) || 0) + 1)
      }
    } else if (r.kind === 'person' && Array.isArray(r.customFields)) {
      for (const cf of r.customFields) {
        if (cf.archived || cf.type !== 'birthday') continue
        const parsed = parseContactDate(cf.value)
        if (!parsed) continue
        const seenIso = new Set()
        for (const y of targetYears) {
          const checkYears = parsed.calendar === 'lunar' ? [y - 1, y, y + 1] : [y]
          for (const cy of checkYears) {
            const iso = birthdayInYear(parsed, cy)
            if (!iso || seenIso.has(iso)) continue
            if (!targetYears.includes(Number(iso.slice(0, 4)))) continue
            seenIso.add(iso)
            add(iso, {
              id: `bday:${r.id}:${cf.fieldId}:${iso}`,
              recordId: r.id,
              kind: 'person',
              layer: 'birthday',
              subType: 'birthday',
              title: `${r.title} · ${cf.name}`,
              time: null,
              status: 'active',
              record: r,
            })
          }
        }
      }
    }
  }

  for (const [date, count] of reviewDueByDate.entries()) {
    add(date, {
      id: `review:${date}`,
      recordId: null,
      kind: 'learningReview',
      layer: 'learning',
      subType: 'review',
      title: `间隔复习 · ${count} 张到期`,
      time: null,
      status: 'active',
      count,
    })
  }

  for (const m of meetings || []) {
    if (m.deletedAt || m.status === 'cancelled' || !m.startedAt) continue
    const dt = DateTime.fromISO(m.startedAt, { zone })
    if (!dt.isValid) continue
    add(dt.toISODate(), {
      id: `meeting:${m.id}`,
      recordId: m.id,
      kind: 'meeting',
      layer: 'meeting',
      subType: 'meeting',
      title: `会议 · ${m.title}`,
      time: dt.toFormat('HH:mm'),
      status: m.status,
      record: m,
    })
  }

  for (const rule of automations || []) {
    if (rule.deletedAt || rule.status !== 'active' || !rule.nextRunAt) continue
    const dt = DateTime.fromISO(rule.nextRunAt, { zone })
    if (!dt.isValid) continue
    add(dt.toISODate(), {
      id: `auto:${rule.id}`,
      recordId: rule.id,
      kind: 'automation',
      layer: 'automation',
      subType: 'automation',
      title: `定时任务 · ${rule.name}`,
      time: dt.toFormat('HH:mm'),
      status: 'active',
      record: rule,
    })
  }

  const order = {
    block: 0,
    birthday: 0,
    meeting: 1,
    reminder: 2,
    plan: 3,
    due: 4,
    milestone: 5,
    review: 6,
    target: 7,
    stage: 8,
    entry: 9,
    automation: 10,
  }
  for (const list of byDate.values()) {
    list.sort((a, b) => {
      if (a.time && b.time && a.time !== b.time) return a.time.localeCompare(b.time)
      if (a.time && !b.time) return -1
      if (!a.time && b.time) return 1
      return (order[a.subType] ?? 99) - (order[b.subType] ?? 99)
    })
  }

  return byDate
}

// RFC 5545 3.3.11 TEXT escaping
function escapeIcsText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
}

// RFC 5545 3.1 UTF-8 safe 75-octet line folding
function foldIcsLine(line) {
  const encoder = new TextEncoder()
  if (encoder.encode(line).length <= 75) return line
  const parts = []
  let current = ''
  let currentBytes = 0
  const maxFirst = 75
  const maxRest = 74 // accounting for leading space
  for (const ch of line) {
    const chBytes = encoder.encode(ch).length
    const limit = parts.length === 0 ? maxFirst : maxRest
    if (currentBytes + chBytes > limit) {
      parts.push(parts.length === 0 ? current : ' ' + current)
      current = ch
      currentBytes = chBytes
    } else {
      current += ch
      currentBytes += chBytes
    }
  }
  if (current) parts.push(parts.length === 0 ? current : ' ' + current)
  return parts.join('\r\n')
}

function addIcsEvent(
  lines,
  { uid, summary, description = '', date, dateTimeIso, durationSeconds, stampUtc, transparent },
) {
  const dt = DateTime.fromISO(dateTimeIso || date, { zone })
  if (!dt.isValid) return
  lines.push('BEGIN:VEVENT')
  lines.push(foldIcsLine(`UID:${escapeIcsText(uid)}@soulstack.local`))
  lines.push(`DTSTAMP:${stampUtc}`)
  if (dateTimeIso) {
    const duration = durationSeconds > 0 ? durationSeconds : 30 * 60
    lines.push(`DTSTART;TZID=${zone}:${dt.toFormat("yyyyMMdd'T'HHmmss")}`)
    lines.push(`DTEND;TZID=${zone}:${dt.plus({ seconds: duration }).toFormat("yyyyMMdd'T'HHmmss")}`)
  } else {
    lines.push(`DTSTART;VALUE=DATE:${dt.toFormat('yyyyMMdd')}`)
    lines.push(`DTEND;VALUE=DATE:${dt.plus({ days: 1 }).toFormat('yyyyMMdd')}`)
  }
  lines.push(foldIcsLine(`SUMMARY:${escapeIcsText(summary)}`))
  if (transparent) lines.push('TRANSP:TRANSPARENT')
  if (description) lines.push(foldIcsLine(`DESCRIPTION:${escapeIcsText(description)}`))
  lines.push('END:VEVENT')
}

export function buildIcsFeed({
  records = [],
  timeBlocks = [],
  meetings = [],
  automations = [],
  today = DateTime.now().setZone(zone).toISODate(),
}) {
  const stampUtc = DateTime.now().toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Soul Stack//Personal Calendar//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    foldIcsLine('X-WR-CALNAME:Soul Stack 日历'),
    `X-WR-TIMEZONE:${zone}`,
  ]

  const year = Number(today.slice(0, 4))
  // Use the calendar index for both surfaces: one occurrence per day, including
  // prior lunar years whose twelfth month lands in January or February.
  const index = buildCalendarIndex({
    records,
    meetings,
    automations,
    timeBlocks,
    today,
    years: [year, year + 1],
  })
  for (const [date, events] of index) {
    for (const event of events) {
      const r = event.record
      if (event.kind === 'learningEntry' || (event.kind !== 'meeting' && event.status !== 'active')) continue
      if (event.layer === 'birthday' && date < today) continue
      const item = {
        uid: event.id.replaceAll(':', '-'),
        summary: event.title,
        date,
        dateTimeIso: event.time ? date + 'T' + event.time : null,
        transparent: !event.block && event.kind !== 'meeting',
        stampUtc,
      }
      if (event.kind === 'task') {
        item.description = r.description
        item.summary = event.subType === 'due' ? `[截止] ${r.title}` : r.title
        if (event.time && !event.block) {
          item.uid = `task-rem-${r.id}`
          item.durationSeconds = r.estimateMinutes * 60
        }
      } else if (event.kind === 'meeting') {
        item.summary = `[会议] ${r.title}`
        item.description = r.notes
        item.dateTimeIso = r.startedAt
        const elapsed = (Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000
        item.durationSeconds = elapsed > 0 ? elapsed : r.durationSeconds
      } else if (event.kind === 'milestone') {
        item.summary = `[里程碑] ${r.title}`
      }
      if (event.block) {
        item.uid = 'block-' + event.block.id
        item.durationSeconds = DateTime.fromISO(date + 'T' + event.endTime, { zone }).diff(
          DateTime.fromISO(item.dateTimeIso, { zone }),
          'seconds',
        ).seconds
      }
      addIcsEvent(lines, item)
    }
  }

  lines.push('END:VCALENDAR', '')
  return lines.join('\r\n')
}
