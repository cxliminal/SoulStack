import { DateTime } from 'luxon'
import { check, zone } from './db.mjs'
import { quotedClock, requestsReminder, resolveTime } from './reminder-time.mjs'
import { hourlyWindow, quotedHourRule, resolveHourly } from './chat-hourly.mjs'
import { intervalHours, nextDate, validRule } from '../shared/recurrence.mjs'
import { DEFAULT_HOLIDAY_CONFIG, nextChineseWorkday } from '../shared/holidays.mjs'

const weekdays = '一二三四五六日'
const stopped =
  /(?:停止|取消|关闭|去掉|不再|结束)(?:后续|以后|所有|这个|该|的)*重复(?!系列|待办|任务)|(?:停止|取消|关闭).{1,40}(?:后续|以后)重复|不再生成下一|(?:以后|之后|后续)都?不重复/
const seriesScope =
  /(?:整个|整条|全部|所有|全)(?:(?:重复)?系列|重复待办|重复任务)|(?:这次|本次|当前|本期)(?:及|和|以及)(?:之后|以后|后续)|(?:以后|后续|今后|往后|之后)(?:的)?(?:都|全部|每次|每期|所有)|所有(?:后续|期次)|(?:从现在起|从今起|从这次开始|从本次起)都/
const onceScope = /本次|这一次|这次|这一期|本期|当前这期|当前一期|这回/
const allSeriesScope = new RegExp(seriesScope.source, 'g')
const deniedSeries = new RegExp(
  '(?:别|不要|不用|无需|不想|禁止)(?:动|影响|改动?|更改|取消|修改|删除)?(?:' + seriesScope.source + ')',
  'g',
)
const negated =
  /(?:别|不要|不用|无需|不想|不必|不需要|禁止|不是)(?:再|设置|改成|按|停止|结束|关闭|改动?|更改|取消|修改)?(?:每|间隔|天天|重复|整个系列|后续|全部|本次|这次)|不再(?:每|间隔|天天)/
const scopeHelp = '请说明只改本次，还是修改整个系列。'
const firstHelp = '请说明第一次的计划日期和明确的重复规则。'

function integer(token) {
  if (/^\d+$/.test(token)) return Number(token)
  const digit = (s) => '零一二三四五六七八九'.indexOf(s === '两' ? '二' : s)
  const n = token.match(/^(?:([一二三两])百零?)?(?:([一二三四五六七八九]?)十)?([一二三四五六七八九两])?$/)
  if (!n) return NaN
  return digit(n[1] || '零') * 100 + (n[2] === undefined ? 0 : digit(n[2] || '一') * 10) + digit(n[3] || '零')
}

function frequency(text) {
  const after = text.match(
    /(?:完成|做完)(?:之后|以后|后)?(?:再|每)?(?:间隔|过|隔)?([零一二三四五六七八九十百两\d]+)天(?:之后|以后|后|再|重复|提醒|一次)/,
  )
  const cnWorkday = /(?:每个?法定工作日|中国法定工作日|跳过(?:法定)?节假日(?:的)?工作日|含调休(?:的)?工作日|法定工作日)/.test(text)
  const workday = !cnWorkday && /每个?工作日|每周一(?:到|至)周?五/.test(text)
  const week = !workday && !cnWorkday && text.match(/每(?:个)?(?:周|星期|礼拜)([一二三四五六日天1-7])?(?!次)/)
  const month = text.match(/每个?月(?:的)?(?:([零一二三四五六七八九十两\d]+)(?:日|号)|初)?/)
  const daily = /每天|每日|每一天|天天|每晚|每早|每个早上|每个晚上/.test(text)
  const hourly = quotedHourRule(text)
  const rules = [after, cnWorkday, workday, week, month, daily, hourly].filter(Boolean)
  if (
    rules.length !== 1 ||
    /每(?:周|月|天).*?(?:、|和|及|与)(?:周|星期)?[一二三四五六日天\d]|每(?:周|月|天)[两二三四五六七八九\d]次|每(?:个)?月(?:的)?(?:底|末|最后|第)|每周末/.test(
      text,
    ) ||
    (!workday && !cnWorkday && /每周[一二三四五六日天](?:到|至|[-~])/.test(text))
  )
    return null
  if (after) return { rule: 'after:' + integer(after[1]) }
  if (hourly) return { rule: hourly }
  if (cnWorkday) return { rule: 'cn_workdays' }
  if (workday) return { rule: 'weekdays' }
  if (daily) return { rule: 'daily' }
  if (week) {
    const n = week[1]
    return { rule: 'weekly', weekday: n ? Number(n) || weekdays.indexOf(n === '天' ? '日' : n) + 1 : null }
  }
  return { rule: 'monthly', monthDay: month[1] ? integer(month[1]) : month[0].endsWith('初') ? 1 : null }
}

function firstDate(text, spec, before, now, leadDays, holidayCfg = null) {
  const today = now.startOf('day')
  const relative = text.match(/今天|今日|今晚|今早|今夜|明天|明早|明晚|明日|大后天|后天/)
  const explicit = text.match(/(?:(\d{4})[年\/-])?(\d{1,2})[月\/-](\d{1,2})[日号]?/)
  const nextWeek = text.match(/下(?:周|星期)([一二三四五六日天])/)
  let date
  if (relative) date = today.plus({ days: '今明后大'.indexOf(relative[0][0]) })
  else if (explicit)
    date = DateTime.fromObject(
      { year: +explicit[1] || now.year, month: +explicit[2], day: +explicit[3] },
      { zone },
    )
  else if (nextWeek)
    date = today
      .startOf('week')
      .plus({ weeks: 1, days: weekdays.indexOf(nextWeek[1] === '天' ? '日' : nextWeek[1]) })
  else if (/下周[开起]|下星期[开起]/.test(text)) date = today.startOf('week').plus({ weeks: 1 })
  else if (/下个?月[开起]/.test(text)) date = today.startOf('month').plus({ months: 1 })
  else if (before?.planDate) date = DateTime.fromISO(before.planDate, { zone })
  const fixed = !!date
  check(fixed || !['weekly', 'monthly'].includes(spec.rule) || spec.weekday || spec.monthDay, firstHelp)
  check(fixed || !spec.rule.startsWith('after:'), firstHelp)
  date ??= today.plus({ days: leadDays })
  check(date.isValid && date >= today, firstHelp)
  if (spec.weekday) date = date.plus({ days: (spec.weekday - date.weekday + 7) % 7 })
  if (spec.monthDay != null) {
    const start = date.startOf('month')
    const day = spec.monthDay
    check(day >= 1 && day <= 31, firstHelp)
    let month = start
    while (month.daysInMonth < day || month.set({ day }) < date) month = month.plus({ months: 1 })
    date = month.set({ day })
  }
  if (spec.rule === 'weekdays' && date.weekday > 5) date = date.plus({ days: 8 - date.weekday })
  if (spec.rule === 'cn_workdays') {
    const next = nextChineseWorkday(date.toISODate(), holidayCfg || DEFAULT_HOLIDAY_CONFIG, { inclusive: true })
    if (next) date = DateTime.fromISO(next, { zone })
  }
  return { date, fixed }
}

function reminderLead(text) {
  const lead = text.match(/提前([零一二三四五六七八九十百两\d]+)天/)
  const days = lead ? integer(lead[1]) : /前一天|前一晚/.test(text) ? 1 : 0
  check(Number.isSafeInteger(days), firstHelp)
  return days
}

function recurringTime(text, date, now) {
  // Resolve the clock from the quote; a model-generated timestamp cannot supply it.
  const clock = text
    .replace(/(?:完成|做完)(?:之后|以后|后)?(?:再|每)?(?:间隔|过|隔)?[零一二三四五六七八九十百两\d]+天(?:之后|以后|后)/g, '')
    .replace(/提前[零一二三四五六七八九十百两\d]+天|前一天/g, '')
    .replace(/(?:\d{4}[年\/-])?\d{1,2}[月\/-]\d{1,2}[日号]?/g, '')
    .replace(/大后天|今天|今日|明天|明日|后天|(?:每个?|下)(?:周|星期|礼拜)[一二三四五六日天1-7]/g, '')
    .replace(/今早|明早|每早(?!上)/g, '早上')
    .replace(/今晚|今夜|明晚|每晚(?!上)|前一晚/g, '晚上')
  return resolveTime(date.minus({ days: reminderLead(text) }).toISODate() + ' ' + clock, now)
}

// Called before module validation. Verify the quoted rule and scope independently
// of the model and obtain the series version from the selected record only.
export function recurrenceChanges({ op, evidence }, changes, before, now, source = evidence, holidayCfg = null) {
  const text = evidence.normalize('NFKC').replace(/\s/g, '')
  const active = before?.seriesActive && before.status === 'active'
  const editing = op === 'update' || op === 'cancel'
  if (op === 'create' && !('repeatRule' in changes)) {
    // Recover an explicit cadence if the model only returned the first task.
    const hourly = quotedHourRule(text)
    if (hourly) changes.repeatRule = hourly
    else if (/每天|每日/.test(text) && /[一二三四五六七八九十两\d][点时:]/.test(text)) changes.repeatRule = 'daily'
  }
  const hasRule = Object.hasOwn(changes, 'repeatRule')
  const message = source.normalize('NFKC').replace(/\s/g, '')
  const positive = message.replace(deniedSeries, '')
  check(!('seriesVersion' in changes), '系列版本由服务端核对。')
  if (hasRule || (active && editing)) check(!negated.test(positive), '原话中有否定，请确认重复规则和范围。')
  if (active && editing) {
    const instruction = text.replace(deniedSeries, '')
    const whole = seriesScope.test(instruction) || stopped.test(instruction)
    const once = onceScope.test(instruction.replace(allSeriesScope, ''))
    check(whole !== once, scopeHelp)
    if (whole) check(message === positive, scopeHelp)
    const scope = whole ? 'series' : 'once'
    check(!('repeatScope' in changes) || changes.repeatScope === scope, scopeHelp)
    check(scope === 'series' || (!hasRule && !('repeatUntil' in changes)), '仅改本次不能修改重复规则。')
    changes.repeatScope = scope
    changes.seriesVersion = before.seriesVersion
  } else {
    check(!('repeatScope' in changes), '这个操作不需要指定系列范围。')
    if (before?.seriesId && seriesScope.test(text)) check(false, '请选中系列内未完成且未取消的待办来修改整个系列。')
  }
  if (op === 'update')
    check(
      Object.keys(changes).some((k) => !['repeatScope', 'seriesVersion'].includes(k)),
      '请说明需要修改的内容。',
    )
  if (!['create', 'update'].includes(op)) {
    check(
      !hasRule && !(op === 'cancel' && stopped.test(text)),
      '如需停止重复，请保留本次待办并停止后续重复。',
    )
    return
  }
  if (hasRule && changes.repeatRule === null) {
    check(active && changes.repeatScope === 'series' && stopped.test(text), '请明确说明是否停止后续重复。')
    return
  }
  if (!hasRule) {
    if (active) check(!stopped.test(text), '请确认是否保留本次并停止后续重复。')
    if ('repeatUntil' in changes) {
      check(active && intervalHours(before.repeatRule), '请先指定按小时重复的待办。')
      const { until } = hourlyWindow(evidence, source, now)
      check(until, '请说明重复结束时间。')
      changes.repeatUntil = until
    }
    if (
      active &&
      changes.remindAt &&
      !/今天|今日|今晚|今早|今夜|明天|明早|明晚|明日|后天|\d[年\/月-]\d/.test(text)
    ) {
      const previous = reminderLead(text) ? null : before.remindAt?.slice(0, 10)
      const date = DateTime.fromISO(changes.planDate || previous || before.planDate, { zone })
      changes.remindAt = recurringTime(text, date, now)
      return true
    }
    return
  }
  check(!before?.seriesId || active, '已结束的历史待办不能修改重复规则。')
  const spec = frequency(text)
  check(
    spec && validRule(spec.rule) && spec.rule === changes.repeatRule,
    '原话无法核对重复规则，请明确频率或完成后间隔的天数。',
  )
  if (intervalHours(spec.rule)) return resolveHourly(evidence, source, now, changes, before)
  let { date, fixed } = firstDate(text, spec, before, now, changes.remindAt ? reminderLead(text) : 0, holidayCfg)
  if (changes.remindAt || (spec.rule === 'daily' && requestsReminder(text))) {
    let at = recurringTime(text, date, now.minus({ days: 1 }))
    if (!fixed && DateTime.fromISO(at, { zone }) <= now) {
      date = DateTime.fromISO(nextDate(spec.rule, date.toISODate(), date.toISODate(), holidayCfg), { zone })
      at = recurringTime(text, date, now)
    }
    check(DateTime.fromISO(at, { zone }) > now, '首次提醒时间已过，请确认首次日期和时间。')
    changes.remindAt = at
  } else if (spec.rule === 'daily') {
    const clock = quotedClock(evidence.normalize('NFKC'))
    if (clock) {
      changes.planTime = clock
      if (!fixed && DateTime.fromISO(date.toISODate() + 'T' + clock, { zone }) <= now)
        date = date.plus({ days: 1 })
    }
  }
  changes.planDate = date.toISODate()
  return !!changes.remindAt
}

// Recurring instances share a title. Collapse only an unambiguous live choice
// within one series; a request about a past instance always keeps the picker.
export function selectOccurrence(input, rows) {
  if (
    input.focusId ||
    input.candidates.length < 2 ||
    /历史|之前|上次|上一|昨天|前天|已完成|已取消|第.+期|\d[月\/-]\d/.test(input.text)
  )
    return
  const ids = new Set(input.candidates)
  const matches = rows.filter((r) => ids.has(r.id))
  if (!matches.every((r) => r.kind === 'task' && r.seriesId && r.seriesId === matches[0].seriesId)) return
  const current = matches.filter((r) => r.status === 'active' && r.seriesActive)
  if (current.length !== 1 || !input.records.some((r) => r.id === current[0].id)) return
  input.records = input.records.filter((r) => !ids.has(r.id) || r.id === current[0].id)
  input.candidates = []
}
