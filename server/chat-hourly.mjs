import { DateTime } from 'luxon'
import { check, zone } from './db.mjs'
import { mentionedDay, parseCalendarNumber, quotedClock, requestsReminder } from './reminder-time.mjs'
import { intervalHours, nextHourly } from '../shared/recurrence.mjs'

const minute = "yyyy-MM-dd'T'HH:mm"
const frequency = /(?:每(?:间隔|隔)?|间隔)([零〇一二三四五六七八九十百两\d]+)?个?小时/g
const calendarDay =
  /今天|今日|今晚|今早|今夜|明天|明日|明早|明晚|大后天|后天|(?:下下?|本|这)?个?(?:周|星期|礼拜)[一二三四五六日天1-7]|(?:\d{4}[年/-]|今年|明年)?[零〇一二三四五六七八九十两\d]{1,3}[月/-][零〇一二三四五六七八九十两\d]{1,3}[日号]?/g
const limit =
  /(?:截止(?:到|至)?|截至|直到|持续到|结束时间(?:改为|为|是)?|到|至|[~—])(?=今天|今日|今[早晚夜年]|明[日天早晚年]|大?后天|(?:下下?|本|这)?个?(?:周|星期|礼拜)|凌晨|上午|早上|早晨|中午|晚上|下午|傍晚|夜里|[早晚]?[零〇一二三四五六七八九十两\d]+[年月日号点时:/-])/
const uncertain = /大概|左右|大约|提前|小时(?:半|[零一二三四五六七八九十两\d]+分)/
const durationOrCount =
  /(?:持续|连续|共|总计|仅限|只)[零一二三四五六七八九十两\d]+(?:天|日|周|个月|小时|次)|(?:[二三四五六七八九十两2-9]|[1-9]\d+)次/
const timeHelp = '请明确按小时重复的开始和结束时间，例如「从今天 14:00 到明天 18:00，每隔两小时提醒我喝水」。'

function normalize(value) {
  // Preserve the separator in "2027-1-2 09:00" while allowing spaces around units.
  return value
    .normalize('NFKC')
    .replace(/(\d)\s+(?=\d{1,2}\s*[:点时])/g, '$1T')
    .replace(/\s/g, '')
}

export function quotedHourRule(text) {
  const matches = [...text.matchAll(frequency)]
  if (!matches.length) return null
  const [[raw, digits]] = matches
  if (matches.length !== 1 || (!digits && raw !== '每小时' && raw !== '每个小时')) return 'invalid'
  return 'hourly:' + (digits ? parseCalendarNumber(digits) : 1)
}

function endpoint(text, now) {
  const days = text.match(calendarDay) || []
  check(days.length <= 1, timeHelp)
  const date = days.length ? mentionedDay(days[0], now) : null
  check(!days.length || date?.isValid, timeHelp)
  // Do not let the numbers in a calendar date become part of a clock.
  const clock = quotedClock(text.replace(calendarDay, (token) => (/[早晚夜]$/.test(token) ? token : ' ')))
  check(clock || !/早上|早晨|上午|下午|晚上|凌晨|今[早晚夜]|明[早晚]/.test(text), timeHelp)
  return { date, clock }
}

export function hourlyWindow(text, source, now) {
  text = normalize(text)
  source = normalize(source)
  const index = source.indexOf(text)
  check(index !== -1, timeHelp)
  const left = source
    .slice(0, index)
    .split(/[。;!?]/)
    .at(-1)
  const right = source.slice(index + text.length).split(/[。;!?]/)[0]
  // Do not let partial evidence silently remove an anchor or a stopping condition.
  const omitted = left + ' ' + right
  check(
    !omitted.match(calendarDay) &&
      !limit.test(omitted) &&
      !/开始|截止|截至|直到|持续|为止|结束时间|[零一二三四五六七八九十两\d][点时:]/.test(omitted),
    timeHelp,
  )
  check(
    !/(?:不要|禁止|别|不必|不想|不用|不需要|无需)(?:从|在).{0,30}(?:每|间隔)/.test(left + text),
    '请确认是否要按小时重复。',
  )
  const [start, end, extra] = text.split(limit)
  const clause = left + text + right
  check(extra === undefined && !uncertain.test(clause) && !durationOrCount.test(clause), timeHelp)
  if (end === undefined) {
    check(
      !/截止|截至|直到|持续|为止|结束时间|[今明后]天结束|到(?:周末|月底|下个?月|年底)/.test(text),
      timeHelp,
    )
    return { start }
  }
  const { date, clock } = endpoint(end, now)
  check(date || clock, timeHelp)
  const day = date || endpoint(start, now).date || now
  return { start, until: day.toISODate() + 'T' + (clock || '23:59') }
}

// Reconstruct the schedule from the user's quote at message time. Provider
// dates, clocks and the time spent waiting for approval cannot move it.
export function resolveHourly(text, source, now, changes, before) {
  now = now.setZone(zone)
  const { start, until } = hourlyWindow(text, source, now)
  check(until || changes.repeatUntil == null, '原话没有指定重复结束时间。')
  if (until) {
    changes.repeatUntil = until
    // A range describes the series. It is not a per-occurrence due date.
    if (changes.dueDate && !/待办截止|截止日期|到期日/.test(text)) delete changes.dueDate
  } else delete changes.repeatUntil

  const { date, clock } = endpoint(start, now)
  const hours = intervalHours(changes.repeatRule)
  let first
  if (clock) {
    const anchor = (date || now).toISODate() + 'T' + clock
    first = nextHourly(changes.repeatRule, anchor, now.toFormat(minute), until)
  } else if (before?.planDate && before.planTime && !date && !/现在|此刻/.test(start)) {
    first = before.planDate + 'T' + before.planTime
  } else {
    check(!date || date.hasSame(now, 'day'), '请说明首次计划的具体时刻。')
    const roundUp = now.second || now.millisecond ? 1 : 0
    first = now.startOf('minute').plus({ hours, minutes: roundUp }).toFormat(minute)
  }
  check(first && (!until || first <= until), '结束前没有下一次提醒，请调整首次时间或结束时间。')
  changes.planDate = first.slice(0, 10)
  changes.planTime = first.slice(11)
  if (changes.remindAt || requestsReminder(text)) {
    check(DateTime.fromISO(first, { zone }) > now, '首次提醒时间已过，请确认首次日期和时间。')
    changes.remindAt = first
  }
  return true
}
