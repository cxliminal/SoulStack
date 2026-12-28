import { DateTime } from 'luxon'

const zone = 'Asia/Shanghai'
const minute = "yyyy-MM-dd'T'HH:mm"
const day = 1440
const isBirthday = (r) =>
  r.tags?.some((t) => t === '生日' || t === '生日祝福') || /生日(?:快乐|祝福)?$/.test(r.title?.trim())
const isMeeting = (r) =>
  r.tags?.some((t) => ['会议', '面试', '预约'].includes(t)) ||
  /开会|例会|周会|晨会|面试|会议$|评审会|视频会|预约看诊|复诊/.test(r.title?.trim())

function label(minutes, dayBased) {
  if (!minutes) return '到点提醒'
  if (minutes === day && !dayBased) return '提前 24 小时'
  if (minutes % day === 0) return '提前 ' + minutes / day + ' 天'
  if (minutes % 60 === 0) return '提前 ' + minutes / 60 + ' 小时'
  return '提前 ' + minutes + ' 分钟'
}

// One anchor per item. A reserved start is authoritative. A separate manual
// reminder on another day must never move the event to the reminder's date.
function schedule(r, block) {
  if (r.kind === 'block') return [r.date && r.start && r.date + 'T' + r.start, [60, 10]]
  if (r.kind === 'project' || r.kind === 'milestone')
    return [r.dueDate && r.dueDate + 'T09:00', [3 * day, day]]
  const birthday = isBirthday(r)
  const clock = r.remindAt?.slice(0, 10)
  const explicit = clock && ((!r.planDate && !r.dueDate) || clock === r.planDate || clock === r.dueDate)
  const scheduled = block?.start || r.planTime
  // An interval is already a reminder cadence. A manual alarm replaces the
  // on-time bell. Ordinary day/meeting leads would add several extra rings.
  if (r.repeatRule?.startsWith('hourly:'))
    return [!r.remindAt && scheduled && r.planDate && r.planDate + 'T' + scheduled, [0]]
  const at =
    scheduled && r.planDate
      ? r.planDate + 'T' + scheduled
      : explicit
        ? r.remindAt
        : birthday
          ? (r.planDate || r.dueDate) && (r.planDate || r.dueDate) + 'T08:00'
          : r.dueDate
            ? r.dueDate + 'T18:00'
            : r.planDate && r.planDate + 'T09:00'
  if (birthday) return [at, [7 * day, day]]
  if (isMeeting(r)) return [at, [60, 10]]
  if (r.learningPlanId || r.learningStageId) return [at, [30, 5]]
  // A daily task's previous occurrence already falls 24 hours before this one.
  if (['daily', 'weekdays', 'cn_workdays', 'after:1'].includes(r.repeatRule)) return [at, [15]]
  return [at, [day, 15]]
}

export function autoReminderPlan(record, { block, now = Date.now(), includePast = false } = {}) {
  if (record.autoRemind === false || record.deletedAt || (record.status && record.status !== 'active'))
    return []
  const [eventAt, leads] = schedule(record, block)
  if (!eventAt) return []
  const start = DateTime.fromISO(eventAt, { zone })
  if (!start.isValid || (!includePast && +start <= +now)) return []
  const rows = []
  for (const minutes of leads) {
    const at = start.minus({ minutes })
    const time = at.toFormat(minute)
    if (time === record.remindAt || (!includePast && +at <= +now)) continue
    rows.push({ eventAt, time, minutes, label: label(minutes, leads[0] > day) })
  }
  // A newly reserved slot starting in a few minutes still needs a bell.
  // Do not add this fallback if a manual notification covers the same window.
  if (
    !includePast &&
    !rows.length &&
    !record.autoReminders?.some((a) => a.eventAt === eventAt && a.minutes > 0) &&
    (!record.remindAt || record.remindAt > eventAt || +DateTime.fromISO(record.remindAt, { zone }) <= +now)
  )
    rows.push({ eventAt, time: eventAt, minutes: 0, label: label(0) })
  return rows
}
