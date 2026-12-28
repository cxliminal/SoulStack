import { DateTime } from 'luxon'
import { local, zone, check } from './db.mjs'
import { nextChineseWorkday, DEFAULT_HOLIDAY_CONFIG } from '../shared/holidays.mjs'

const dateHelp = '请补充具体的提醒日期和时间，例如「明天晚上八点提醒我」。'
const multiple = '检测到多个时间，请分别说明每件事的提醒时间。'
const vague = '请提供唯一、明确的提醒时间。'
const digits = '零一二三四五六七八九'
const integer = String.raw`[零〇一二三四五六七八九十百两\d]{1,6}`

export { number as parseCalendarNumber }
function number(value) {
  if (/^\d+$/.test(value)) return Number(value)
  const text = value.replaceAll('两', '二').replaceAll('〇', '零')
  if (/^[零一二三四五六七八九]$/.test(text)) return digits.indexOf(text)
  if (/^零[零一二三四五六七八九]$/.test(text)) return digits.indexOf(text[1])
  const match = text.match(
    /^(?:([一二三四五六七八九])百(?:零(?=[一二三四五六七八九]$))?)?(?:([一二三四五六七八九]?)十)?([一二三四五六七八九])?$/,
  )
  if (!match || (match[1] && match[3] && match[2] === undefined && !text.includes('零'))) return NaN
  return (
    digits.indexOf(match[1] || '零') * 100 +
    (match[2] === undefined ? 0 : digits.indexOf(match[2] || '一') * 10) +
    digits.indexOf(match[3] || '零')
  )
}

const duration = `(?:半个?小时|[一三]刻钟|${integer}个?半小时|${integer}个?小时(?:半|${integer}分钟?)?|${integer}分钟?)`
const fromNow = new RegExp(
  `(?:再?过(${duration})(?=(?:提醒|通知|叫我|响铃|闹钟))|(${duration})(?:之|以)?后)`,
  'g',
)
const beforeEvent = new RegExp(`提前(${duration})`, 'g')

function durationMinutes(raw) {
  if (/^半/.test(raw)) return 30
  if (raw.endsWith('刻钟')) return number(raw[0]) * 15
  const [hours, minutes] = raw.replace('个', '').replace('半小时', '小时半').split('小时')
  if (minutes === undefined) return number(hours.replace(/分钟?$/, ''))
  const extra = minutes === '半' ? 30 : minutes ? number(minutes.replace(/分钟?$/, '')) : 0
  check(extra < 60, vague)
  return number(hours) * 60 + extra
}

function futureMinute(dt, now) {
  check(dt.isValid && dt > now, '这个时间已经过去了。请确认下一个具体提醒日期和时间。')
  return dt.toFormat("yyyy-MM-dd'T'HH:mm")
}

function calendarReference(source, now, holidayCfg) {
  const today = now.startOf('day')
  const dates = []
  let part = ''
  const date = new RegExp(
    String.raw`(?<!\d)(?:(\d{4})[年/-]|(明年|今年))?(${integer})[月/-](${integer})[日号]?(?!\d)`,
    'g',
  )
  const dayOffset = new RegExp(`(${integer})天(?:之|以)?后`, 'g')
  const rest = source
    .replace(date, (_, year, relative, month, day) => {
      const y = year ? Number(year) : now.year + Number(relative === '明年')
      const m = number(month),
        d = number(day)
      check(m >= 1 && m <= 12 && d >= 1 && d <= 31, dateHelp)
      dates.push(DateTime.fromObject({ year: y, month: m, day: d }, { zone }))
      return ' '
    })
    .replace(/昨天|昨日|昨晚|前天|今天|今日|今晚|今早|今夜|明天|明早|明晚|明日|大后天|后天/g, (value) => {
      dates.push(today.plus({ days: '前昨今明后大'.indexOf(value[0]) - 2 }))
      if (/[早晚夜]/.test(value)) part = value
      return ' '
    })
    .replace(dayOffset, (_, n) => {
      const days = number(n)
      check(Number.isSafeInteger(days) && days > 0, dateHelp)
      dates.push(today.plus({ days }))
      return ' '
    })
    .replace(/(上上|上|下下|下|本|这)?个?(?:周|星期|礼拜)([一二三四五六日天1-7])/g, (_, range, weekday) => {
      const day = Number(weekday) || '一二三四五六日'.indexOf(weekday === '天' ? '日' : weekday) + 1
      const weeks = range
        ? { 上上: -2, 上: -1, 下下: 2, 下: 1, 本: 0, 这: 0 }[range]
        : Number(day < today.weekday)
      dates.push(today.startOf('week').plus({ weeks, days: day - 1 }))
      return ' '
    })
    .replace(/下一?个?(法定)?工作日/g, (_, legal) => {
      let next = today.plus({ days: 1 })
      if (legal) {
        const day = nextChineseWorkday(today.toISODate(), holidayCfg || DEFAULT_HOLIDAY_CONFIG)
        check(day, dateHelp)
        next = DateTime.fromISO(day, { zone })
      } else {
        while (next.weekday > 5) next = next.plus({ days: 1 })
      }
      dates.push(next)
      return ' '
    })
  check(dates.length && dates.every((d) => d.isValid), dateHelp)
  check(
    dates.every((d) => d.hasSame(dates[0], 'day')),
    multiple,
  )
  return { day: dates[0], part, rest }
}

// For preference retrieval a date is optional. Reuse the same Beijing day
// resolution as reminders without inventing a clock or requiring a future day.
export function mentionedDay(text, now, holidayCfg) {
  if (!now?.isValid) return null
  try {
    return calendarReference(text.normalize('NFKC'), now.setZone(zone), holidayCfg).day
  } catch (error) {
    if (error.status === 400) return null
    throw error
  }
}

// “九点十五分” and “九点十五位嘉宾” differ by a single classifier.
const quantityUnit =
  '个人|个人次|人|位|个|名|台|件|本|份|辆|杯|张|元|块|场|次|条|组|种|家|只|天|周|月|年|号|楼|层|间|页|封|箱|瓶|套|公里|米|公斤|分钟后'
const quantity = new RegExp(String.raw`^\s*${integer}\s*(?:${quantityUnit})`)
const bareMinute = String.raw`(?:\d{2}|[零〇][一二三四五六七八九]|[一二三四五]?十[一二三四五六七八九]?)(?![零〇一二三四五六七八九十两\d]|\s*(?:${quantityUnit}))`
const clock = new RegExp(
  String.raw`(凌晨|上午|早上|早晨|中午|晚上|下午|傍晚|夜里|早|晚)?\s*(${integer})\s*(点钟|[点时:])\s*(半|一刻|三刻|${integer}(?=\s*分)|${bareMinute})?`,
  'g',
)
function clockTime(rest, defaultPart) {
  const clocks = [...rest.matchAll(clock)]
  check(clocks.length <= 1, multiple)
  check(clocks.length === 1, dateHelp)
  const [raw, prefix, h, separator, m] = clocks[0]
  const tail = rest.slice(clocks[0].index + raw.length)
  if (!m && /^\s*[零〇一二三四五六七八九十两\d]/.test(tail)) check(quantity.test(tail), vague)
  check(!/^\s*(?::|秒|分.{0,4}秒|过一会|[到至或~\-]\s*[零〇一二三四五六七八九十两\d])/.test(tail), vague)
  const part = prefix || defaultPart
  let hour = number(h)
  const minute = { 半: 30, 一刻: 15, 三刻: 45 }[m] ?? (m ? number(m) : 0)
  check(separator !== ':' || (m && /^\d{2}$/.test(m)), dateHelp)
  check(hour >= 0 && hour < 24 && minute >= 0 && minute < 60, dateHelp)
  if (!part && separator !== ':' && hour > 0 && hour < 12)
    check(false, '请说明是上午还是下午，以及具体的提醒日期。')
  if (/晚|夜|凌晨/.test(part) && hour === 12) check(false, '午夜可能跨天，请写明具体日期和 24 小时制时间。')
  if (part === '中午') {
    check([1, 2, 11, 12, 13, 14].includes(hour), dateHelp)
    if (hour < 3) hour += 12
  } else if (/晚|下午|夜/.test(part)) {
    check(hour > 0, dateHelp)
    if (hour < 12) hour += 12
  } else if (/早|上午|凌晨/.test(part)) {
    check(hour <= 12, dateHelp)
  }
  return { hour, minute }
}

export function quotedClock(text) {
  if (!text.match(clock)) return null
  const { hour, minute } = clockTime(text, text.match(/明早|今早|明晚|今晚|今夜|每早|每晚/)?.[0])
  return [hour, minute].map((n) => String(n).padStart(2, '0')).join(':')
}

const reminderWord = /提醒|通知|叫我|闹钟/
const denied =
  /不(?:自动)?提醒|(?:不用|不要|别|无需|不必|不需要|不想|不再|取消|关闭|去掉|删除|清除|移除|清空)(?!忘)[^，,。；;！？!?\n]{0,40}(?:提醒|通知|叫我|闹钟)|(?:提醒|通知|闹钟)(?:也|就|先|给我|帮我|都|请|直接|一并|就请|暂时)*(?:取消|关闭|去掉|移除|删除|清除|清空|不用了|不要了|不需要了)/

export const requestsReminder = (text) => reminderWord.test(text) && !denied.test(text)

// Inspect the original instruction around the verbatim quote as well. A quote
// beginning after a negation must never be read as an affirmative instruction.
function reminderContext(text, evidence) {
  const start = text.indexOf(evidence)
  const left = text
    .slice(0, start)
    .split(/[。；;！？!?\n]/)
    .at(-1)
  const right = text.slice(start + evidence.length).split(/[。；;！？!?\n]/)[0]
  const clause = (left + evidence + right).normalize('NFKC').replace(/\s/g, '')
  const quote = evidence.normalize('NFKC').replace(/\s/g, '')
  return { left, right, clause, quote }
}

export function checkReminderIntent(text, evidence, before, next) {
  const { left, right, clause, quote } = reminderContext(text, evidence)
  if (next === null) {
    if (!before?.remindAt) return
    check(
      denied.test(clause) &&
        !/(?:别|不要|不用|不想|不必|无需|不需要)(?:再|帮我|给我)?(?:取消|关闭|去掉|删除|清除|清空|移除)|保留(?!自动提醒).{0,12}提醒/.test(
          clause,
        ),
      '请明确说明是否取消这条待办的提醒。',
    )
    return
  }
  const context = reminderWord.test(quote)
    ? left.split(/[，,]/).at(-1) + quote + right.split(/[，,]/)[0]
    : clause
  check(
    !denied.test(context.replace(/\s/g, '')) && (reminderWord.test(clause) || before?.remindAt),
    '未确认要安排提醒，请明确说明。',
  )
}

// A model may request a clock or a change to the default. Only the user's
// words determine the actual clock and which alarms may be disabled.
export function applyScheduleIntent(text, evidence, before, changes, kind, planTimeResolved = false) {
  const { clause, quote } = reminderContext(text, evidence)
  if (!planTimeResolved && changes.planTime && changes.planTime !== before?.planTime) {
    const source = evidence.normalize('NFKC').replace(beforeEvent, '')
    const { hour, minute } = clockTime(source, source.match(/明早|今早|明晚|今晚|今夜/)?.[0])
    changes.planTime = [hour, minute].map((n) => String(n).padStart(2, '0')).join(':')
  }
  const off =
    denied.test(clause) && !/(?:不要|别|不用|无需|不必|不需要)(?:再)?(?:取消|关闭|删除)/.test(clause)
  // "关闭自动提醒，保留手动提醒" names both kinds but authorizes only one change.
  const manual = /手动(?:设置的)?提醒/
  const auto = /自动提醒/
  const manualOnly =
    /保留[^,，。]{0,6}自动提醒|自动提醒(?:则|仍然|继续|请)?保留/.test(clause) ||
    (manual.test(clause) && !auto.test(clause))
  const autoOnly =
    /保留[^,，。]{0,6}手动(?:设置的)?提醒|手动(?:设置的)?提醒(?:则|仍然|继续|请)?保留/.test(clause) ||
    (auto.test(clause) && !manual.test(clause))
  if ('autoRemind' in changes && changes.autoRemind !== (before?.autoRemind ?? true)) {
    check(
      changes.autoRemind
        ? !denied.test(clause) &&
            /(?:开启|打开|恢复|启用|重新设置|加上).{0,15}(?:提醒|通知)|自动提醒.{0,4}(?:打开|恢复|开启|启用)/.test(
              quote,
            )
        : off && !manualOnly,
      '请明确说明是否调整自动提醒。',
    )
  }
  if (off && (denied.test(quote) || changes.remindAt === null || changes.autoRemind === false)) {
    if (!manualOnly) changes.autoRemind = false
    if (kind === 'task' && before?.remindAt) {
      if (autoOnly && changes.remindAt === null) delete changes.remindAt
      else if (!autoOnly && !changes.remindAt) changes.remindAt = null
    }
  }
}

// A reminder must come from the user's text, never an inferred timestamp from a model.
export function resolveTime(evidence, now = local(), holidayCfg = null) {
  now = now.setZone(zone)
  const source = evidence.normalize('NFKC').replace(/(?<=\d)\s*:\s*(?=\d)/g, ':')
  check(
    !/(?:不用|不要|别|无需|不必|取消)(?:再|给我|设置)?(?:提醒|通知|叫我|闹钟)|左右|大约|大概|差不多|(?:分钟?|小时|点)?[到至或~\-]\s*[零一二三四五六七八九十两\d]+分钟/.test(
      source,
    ),
    vague,
  )
  const compact = source.replace(/\s+/g, '')
  const delays = [...compact.matchAll(fromNow)]
  const leads = [...compact.matchAll(beforeEvent)]
  check(delays.length + leads.length <= 1, multiple)
  if (delays.length) {
    const [match, preceded, followed] = delays[0]
    const amount = preceded || followed
    const rest = compact.replace(match, '')
    check(
      !/点|时|:|[今明后]天|明早|[今明]晚|周|星期|日|提前|分钟|天后|[年号月]|[至到或~.\-]$/.test(rest),
      multiple,
    )
    check(!/[\d.到至或~\-]$/.test(compact.slice(0, delays[0].index)), vague)
    const minutes = durationMinutes(amount)
    check(Number.isSafeInteger(minutes) && minutes > 0, vague)
    const roundUp = now.second || now.millisecond ? 1 : 0
    return futureMinute(now.startOf('minute').plus({ minutes: minutes + roundUp }), now)
  }
  const lead = leads.length ? durationMinutes(leads[0][1]) : 0
  check(!leads.length || (Number.isSafeInteger(lead) && lead > 0), vague)
  // Allow dictation to insert spaces inside the duration. Keep the rest
  // untouched so unrelated dates and numbers cannot merge into the time.
  const timed = leads.length ? source.replace(new RegExp([...leads[0][0]].join('\\s*')), '') : source
  check(!/提前(?!\s*[零一二三四五六七八九十两\d]+\s*天)/.test(timed), vague)
  check(!/上(?:个)?(?:周|星期|礼拜)|昨天|昨日|昨晚|前天/.test(timed), vague)
  const { day, part, rest } = calendarReference(timed, now, holidayCfg)
  const dayLeads = [...rest.matchAll(new RegExp(String.raw`提前\s*(${integer})\s*天|前一天|前一晚`, 'g'))]
  check(dayLeads.length + leads.length <= 1, multiple)
  const days = dayLeads.length ? number(dayLeads[0][1] || '一') : 0
  check(Number.isSafeInteger(days) && (!dayLeads.length || days > 0), vague)
  const at = day.set(clockTime(rest, /前一晚/.test(rest) ? '晚上' : part)).minus({ minutes: lead, days })
  return futureMinute(at, now)
}
