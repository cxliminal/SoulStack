import { DateTime } from 'luxon'
import { DEFAULT_HOLIDAY_CONFIG, isChineseWorkday, isStatutoryHoliday, calendarForLookup } from './holidays.mjs'

export const AUTOMATION_KINDS = ['cron', 'heartbeat']
export const AUTOMATION_STATUSES = ['active', 'paused']
export const ACTION_MODES = ['readonly', 'propose']
export const NOTIFICATION_POLICIES = ['always', 'on_findings', 'on_error', 'silent']
export const DATA_SCOPES = ['tasks', 'projects', 'learning', 'people', 'memory', 'receipts']
export const TIME_WINDOWS = [
  'today',
  'yesterday',
  'last_7_days',
  'this_week',
  'last_week',
  'this_month',
  'last_month',
  'this_year',
  'all_active',
  'report_cycle',
]

export const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
export const WEEKDAY_NAMES = {
  MO: '周一',
  TU: '周二',
  WE: '周三',
  TH: '周四',
  FR: '周五',
  SA: '周六',
  SU: '周日',
}
const ISO_TO_DAY = { 1: 'MO', 2: 'TU', 3: 'WE', 4: 'TH', 5: 'FR', 6: 'SA', 7: 'SU' }

export const SCOPE_LABELS = {
  tasks: '待办与提醒',
  projects: '项目与里程碑',
  learning: '学习全模块',
  people: '人脉与生日',
  memory: '已确认记忆',
  receipts: '操作回执',
}

export const TIME_WINDOW_LABELS = {
  today: '今天',
  yesterday: '昨天',
  last_7_days: '近 7 天',
  this_week: '本周',
  last_week: '上周',
  this_month: '本月',
  last_month: '上月',
  this_year: '本年',
  all_active: '全部活跃记录',
  report_cycle: '按日期切换日报、周报和月报',
}

// Early versions of the 19:00 template always stored this_month. Interpret
// those existing rules without creating a second rule or rewriting history.
export function automationWindow(rule) {
  if (
    rule.templateId === 'dynamic_daily_reports' &&
    rule.timeWindow === 'this_month' &&
    rule.actionMode === 'readonly'
  ) return 'report_cycle'
  return rule.timeWindow
}

export const NOTIFICATION_POLICY_LABELS = {
  always: '每次运行都通知',
  on_findings: '有新发现或待审批时通知',
  on_error: '仅运行失败时通知',
  silent: '静默（仅写入收件箱）',
}

export const automationTemplates = [
  {
    id: 'daily_report',
    name: '每日晚间日报',
    summary: '每天 21:00 按实际完成时间汇总今日待办、学习投入与明日提醒',
    kind: 'cron',
    rrule: 'RRULE:FREQ=DAILY;BYHOUR=21;BYMINUTE=0',
    actionMode: 'readonly',
    dataScopes: ['tasks', 'projects', 'learning', 'receipts'],
    timeWindow: 'today',
    notificationPolicy: 'always',
    autoArchive: false,
    prompt:
      '请根据今天（按实际完成时间归期）的真实数据生成今日晚间日报：1）已完成事项与真实产出；2）未完成或延后的待办及原因提示；3）今日学习投入（专注时长、证据与复习情况）；4）明天的重点提醒。只依据给定数据，绝不编造数字。',
  },
  {
    id: 'weekly_report',
    name: '每周复盘周报',
    summary: '每周日 21:00 汇总本周计划/完成/延后、学习与项目进展，可附下周排期提案',
    kind: 'cron',
    rrule: 'RRULE:FREQ=WEEKLY;BYDAY=SU;BYHOUR=21;BYMINUTE=0',
    actionMode: 'propose',
    dataScopes: ['tasks', 'projects', 'learning', 'people', 'memory', 'receipts'],
    timeWindow: 'this_week',
    notificationPolicy: 'always',
    autoArchive: false,
    prompt:
      '请生成本周复盘周报：1）本周完成情况（严格按实际完成时间归期）、取消与逾期/延后对比；2）各进行中项目与学习计划的真实推进和阶段进度；3）未解决的学习卡点与即将到来的人脉生日提醒；4）给出下周最优先的 3 条建议。如有明确需要顺延到下周一的逾期学习或工作待办，可生成少量待审批提案供我确认。',
  },
  {
    id: 'monthly_report',
    name: '月度复盘月报',
    summary: '每月 1 日 09:00 汇总上月完成度、学习累计与项目里程碑',
    kind: 'cron',
    rrule: 'RRULE:FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0',
    actionMode: 'readonly',
    dataScopes: ['tasks', 'projects', 'learning', 'people', 'receipts'],
    timeWindow: 'last_month',
    notificationPolicy: 'always',
    autoArchive: false,
    prompt:
      '请根据上月真实记录生成月度复盘报告：汇总完成待办数、项目里程碑推进、学习累计时长与复习正确率、关键操作趋势，并指出上月节奏中的亮点与需要调整的地方。严格忠于统计数据。',
  },
  {
    id: 'yearly_report',
    name: '年度复盘年报',
    summary: '每年 12 月 31 日 20:00 盘点全年完成记录、里程碑与学习成长',
    kind: 'cron',
    rrule: 'RRULE:FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=31;BYHOUR=20;BYMINUTE=0',
    actionMode: 'readonly',
    dataScopes: ['tasks', 'projects', 'learning', 'people', 'receipts'],
    timeWindow: 'this_year',
    notificationPolicy: 'always',
    autoArchive: false,
    prompt:
      '请根据本年度全部真实业务记录生成年度复盘年报：盘点全年完成事项、收官项目、完成的学习计划与累计学习投入、复习表现和重要人脉互动，提炼年度成长脉络。绝不虚构任何未记录的成果。',
  },
  {
    id: 'morning_brief',
    name: '工作日晨间简报',
    summary: '每个法定工作日 08:30 推送今日待办、到期复习卡与近期人脉生日（自动跳过节假日、含调休补班）',
    kind: 'cron',
    rrule: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=30',
    respectHolidays: true,
    actionMode: 'readonly',
    dataScopes: ['tasks', 'projects', 'learning', 'people', 'memory'],
    timeWindow: 'today',
    notificationPolicy: 'on_findings',
    autoArchive: true,
    prompt:
      '请生成简明的工作日晨间简报：列出今天计划和逾期的待办、今日到期的间隔复习卡片数量、未来 7 天内的人脉生日提醒，并结合我的已确认偏好记忆给出今日行动节奏建议。若今日完全没有待办、逾期、复习卡或生日提醒，请将 hasFindings 设为 false。',
  },
  {
    id: 'learning_watchdog',
    name: '学习防停滞巡检',
    summary: '每 2 天 19:30 在固定对话跟进学习停滞、逾期待办与未解卡点',
    kind: 'heartbeat',
    rrule: 'RRULE:FREQ=DAILY;INTERVAL=2;BYHOUR=19;BYMINUTE=30',
    actionMode: 'propose',
    dataScopes: ['learning', 'tasks', 'memory'],
    timeWindow: 'last_7_days',
    notificationPolicy: 'on_findings',
    autoArchive: true,
    prompt:
      '请巡检所有进行中的学习计划：检查是否有连续 3 天以上未记录学习/专注的计划、逾期的学习待办、积压超过 5 张的到期复习卡，或长期未解决的疑问卡点。如果一切节奏正常，保持安静（hasFindings 设为 false）；若有停滞或卡点，给出精炼提醒和一条具体重启行动建议。',
  },
  {
    id: 'dynamic_daily_reports',
    name: '19点动态日报·周报·月报',
    summary: '每天 19:00 优先出月末月报，其余周日出周报，周一至周五出日报，普通周六静默',
    kind: 'cron',
    rrule: 'RRULE:FREQ=DAILY;BYHOUR=19;BYMINUTE=0',
    actionMode: 'readonly',
    dataScopes: ['tasks', 'projects', 'learning', 'people', 'memory', 'receipts'],
    timeWindow: 'report_cycle',
    notificationPolicy: 'on_findings',
    autoArchive: true,
    prompt:
      '你是 SoulStack 的每日动态报告助手。每次运行时间是北京时间当日 19:00。先按当前日期严格选择一种模式，优先级必须是：第一，如果今天是当月最后一天，生成月报，统计范围为本月 1 日至今天；第二，否则如果今天是周日，生成周报，统计范围为本周周一至今天；第三，否则如果今天是工作日（周一至周五），生成日报，统计范围为今天；第四，如果今天是周六且不是当月最后一天，设置 hasFindings 为 false，不生成报告并保持安静。月报请总结本月真实完成事项、项目和里程碑动态、学习投入与复习情况、逾期或未完成事项、重要人脉动态，并给出下月建议。周报请总结本周真实完成、延后和逾期事项、项目与学习推进、卡点，并给出下周最优先的 3 条建议。日报请总结今日真实完成事项、未完成或延后事项、今日学习投入、明日重点提醒。严格按照实际完成时间归期，区分计划日期、截止日期和完成日期。只依据 SoulStack 提供的真实指标、记录和源链接，不编造数字、事件或原因。报告分成清晰的小节，inboxTitle 要包含模式和日期，inboxSummary 用一句话概括。若所选范围没有任何真实动态，设置 hasFindings 为 false。只读生成报告，不创建、修改、完成或取消任何业务记录。',
  },
  {
    id: 'blank',
    name: '自定义任务',
    summary: '自由编写任意指令，按自定义 RRULE 频率定时执行',
    kind: 'cron',
    rrule: 'RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    actionMode: 'readonly',
    dataScopes: ['tasks', 'projects', 'learning'],
    timeWindow: 'today',
    notificationPolicy: 'on_findings',
    autoArchive: false,
    prompt: '',
  },
]

const pad2 = (n) => String(n).padStart(2, '0')

export function parseRRule(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const clean = raw.trim().replace(/^RRULE:/i, '')
  const map = Object.create(null)
  for (const part of clean.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) return null
    const k = part.slice(0, idx).trim().toUpperCase()
    const v = part.slice(idx + 1).trim().toUpperCase()
    if (!k || !v || Object.hasOwn(map, k)) return null
    if (k !== 'FREQ' && k !== 'BYDAY' && !/^\d+$/.test(v)) return null
    map[k] = v
  }
  const freq = map.FREQ
  if (!['MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null

  // Reject unsupported fields instead of silently running at a different time.
  const allowed = new Set(['FREQ', 'INTERVAL'])
  if (freq !== 'MINUTELY') allowed.add('BYMINUTE')
  if (!['MINUTELY', 'HOURLY'].includes(freq)) allowed.add('BYHOUR')
  if (freq === 'WEEKLY') allowed.add('BYDAY')
  if (freq === 'YEARLY') allowed.add('BYMONTH')
  if (['MONTHLY', 'YEARLY'].includes(freq)) allowed.add('BYMONTHDAY')
  if (Object.keys(map).some((key) => !allowed.has(key))) return null

  const interval = map.INTERVAL !== undefined ? Number(map.INTERVAL) : 1
  if (!Number.isInteger(interval) || interval < 1) return null
  if (freq === 'MINUTELY' && (interval < 5 || interval > 1440)) return null
  if (freq === 'HOURLY' && interval > 168) return null
  if (freq === 'DAILY' && interval > 365) return null
  if (freq === 'WEEKLY' && interval > 52) return null
  if (freq === 'MONTHLY' && interval > 12) return null
  if (freq === 'YEARLY' && interval > 5) return null

  let byHour = map.BYHOUR !== undefined ? Number(map.BYHOUR) : null
  let byMinute = map.BYMINUTE !== undefined ? Number(map.BYMINUTE) : null
  if (byHour !== null && (!Number.isInteger(byHour) || byHour < 0 || byHour > 23)) return null
  if (byMinute !== null && (!Number.isInteger(byMinute) || byMinute < 0 || byMinute > 59)) return null

  let byDay = null
  if (map.BYDAY !== undefined) {
    const days = map.BYDAY.split(',')
    if (!days.every((d) => WEEKDAYS.includes(d))) return null
    byDay = WEEKDAYS.filter((day) => days.includes(day))
  }

  let byMonthDay = map.BYMONTHDAY !== undefined ? Number(map.BYMONTHDAY) : null
  if (byMonthDay !== null && (!Number.isInteger(byMonthDay) || byMonthDay < 1 || byMonthDay > 31)) return null

  let byMonth = map.BYMONTH !== undefined ? Number(map.BYMONTH) : null
  if (byMonth !== null && (!Number.isInteger(byMonth) || byMonth < 1 || byMonth > 12)) return null

  if (['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) {
    if (byHour === null) byHour = 9
    if (byMinute === null) byMinute = 0
  }
  if (freq === 'HOURLY' && byMinute === null) byMinute = 0
  if (freq === 'MONTHLY' && byMonthDay === null) byMonthDay = 1
  if (freq === 'YEARLY') {
    if (byMonth === null) byMonth = 12
    if (byMonthDay === null) byMonthDay = 31
  }

  return { freq, interval, byDay, byMonth, byMonthDay, byHour, byMinute }
}

export function buildRRule({
  freq = 'DAILY',
  interval = 1,
  byDay = null,
  byMonth = null,
  byMonthDay = null,
  byHour = 9,
  byMinute = 0,
}) {
  const parts = [`FREQ=${freq}`]
  const iv = Math.max(1, Math.round(Number(interval) || 1))
  if (freq === 'MINUTELY') {
    parts.push(`INTERVAL=${Math.max(5, Math.min(1440, iv))}`)
    return 'RRULE:' + parts.join(';')
  }
  if (freq === 'HOURLY') {
    parts.push(`INTERVAL=${Math.min(168, iv)}`)
    parts.push(`BYMINUTE=${Math.max(0, Math.min(59, Math.round(Number(byMinute) || 0)))}`)
    return 'RRULE:' + parts.join(';')
  }
  if (iv > 1) parts.push(`INTERVAL=${iv}`)
  if (freq === 'WEEKLY' && Array.isArray(byDay) && byDay.length) {
    const cleanDays = WEEKDAYS.filter((d) => byDay.includes(d))
    if (cleanDays.length) parts.push(`BYDAY=${cleanDays.join(',')}`)
  }
  if (freq === 'MONTHLY') {
    parts.push(`BYMONTHDAY=${Math.max(1, Math.min(31, Math.round(Number(byMonthDay) || 1)))}`)
  }
  if (freq === 'YEARLY') {
    parts.push(`BYMONTH=${Math.max(1, Math.min(12, Math.round(Number(byMonth) || 12)))}`)
    parts.push(`BYMONTHDAY=${Math.max(1, Math.min(31, Math.round(Number(byMonthDay) || 31)))}`)
  }
  parts.push(`BYHOUR=${Math.max(0, Math.min(23, Math.round(Number(byHour) || 0)))}`)
  parts.push(`BYMINUTE=${Math.max(0, Math.min(59, Math.round(Number(byMinute) || 0)))}`)
  return 'RRULE:' + parts.join(';')
}

export function validateRRule(raw) {
  const parsed = parseRRule(raw)
  if (!parsed) return '调度规则格式无效，请检查频率、间隔（分钟级至少 5 分钟）和时间设置。'
  return null
}

export function describeRRule(raw, { respectHolidays = false } = {}) {
  const p = parseRRule(raw)
  if (!p) return raw || '未配置调度'
  const holidaySuffix = respectHolidays ? '（跳过法定节假日）' : ''
  const clock = p.byHour !== null ? `${pad2(p.byHour)}:${pad2(p.byMinute ?? 0)}` : ''
  if (p.freq === 'MINUTELY') return `每隔 ${p.interval} 分钟${holidaySuffix}`
  if (p.freq === 'HOURLY')
    return (p.interval === 1 ? `每小时第 ${pad2(p.byMinute)} 分` : `每隔 ${p.interval} 小时（第 ${pad2(p.byMinute)} 分）`) + holidaySuffix
  if (p.freq === 'DAILY') {
    const base = p.interval === 1 ? `每天 ${clock}` : `每隔 ${p.interval} 天 ${clock}`
    return base + holidaySuffix
  }
  if (p.freq === 'WEEKLY') {
    const days = p.byDay || []
    const key = days.join(',')
    const isWeekdaySet = key === 'MO,TU,WE,TH,FR' && p.interval === 1
    const dayLabel = isWeekdaySet
      ? respectHolidays
        ? '每个法定工作日'
        : '每个工作日'
      : key === 'SA,SU'
        ? '每周末'
        : days.length === 0
          ? '每周同一天'
          : days.length === 7
          ? '每天'
          : `每${days.map((d) => WEEKDAY_NAMES[d]).join('、')}`
    const suffix = isWeekdaySet ? '' : holidaySuffix
    return (p.interval > 1 ? `每 ${p.interval} 周 ` : '') + `${dayLabel} ${clock}${suffix}`
  }
  if (p.freq === 'MONTHLY')
    return (p.interval > 1 ? `每 ${p.interval} 个月 ` : '每月 ') + `${p.byMonthDay} 日 ${clock}${holidaySuffix}`
  if (p.freq === 'YEARLY')
    return (p.interval > 1 ? `每 ${p.interval} 年 ` : '每年 ') + `${p.byMonth} 月 ${p.byMonthDay} 日 ${clock}${holidaySuffix}`
  return raw
}

/**
 * Compute the next trigger timestamp strictly after `after` in the given timezone.
 * When `respectHolidays` is true:
 * - WEEKLY MO-FR (interval=1) triggers on Chinese statutory workdays (skips holidays, includes makeup days).
 * - All other frequencies skip holiday slots without shifting their interval.
 */
export function nextOccurrence(raw, after = new Date(), tz = 'Asia/Shanghai', options = {}) {
  const p = parseRRule(raw)
  if (!p) return null
  const respectHolidays = Boolean(options?.respectHolidays)
  const holidayCfg = calendarForLookup(options?.holidayConfig || DEFAULT_HOLIDAY_CONFIG)
  const useHolidays = respectHolidays && (holidayCfg.enabled !== false || holidayCfg.overrides?.size > 0)
  const base = (
    after instanceof Date ? DateTime.fromJSDate(after, { zone: tz }) : DateTime.fromISO(String(after), { zone: tz })
  ).set({ second: 0, millisecond: 0 })
  if (!base.isValid) return null
  const scheduled = options?.anchor
  const anchor = scheduled instanceof Date
    ? DateTime.fromJSDate(scheduled, { zone: tz })
    : DateTime.fromISO(String(scheduled || ''), { zone: tz })
  const anchored = anchor.isValid && (anchor <= base || options.recalculate === true)
  // Advance by complete cycles even across midnight. Jump to the first slot
  // after each excluded day rather than iterating every 5 minutes.
  function intervalSlot(first, stepMs) {
    let time = +first + (Math.floor((+base - +first) / stepMs) + 1) * stepMs
    if (useHolidays) {
      let dt = DateTime.fromMillis(time, { zone: tz })
      while (isStatutoryHoliday(dt.toISODate(), holidayCfg)) {
        const midnight = dt.startOf('day').plus({ days: 1 })
        time += Math.ceil((+midnight - time) / stepMs) * stepMs
        dt = DateTime.fromMillis(time, { zone: tz })
      }
    }
    return new Date(time)
  }

  function offsetToCycle(unit) {
    if (!anchored || p.interval === 1) return 0
    const distance = Math.round(base.startOf(unit).diff(anchor.startOf(unit), unit).get(unit))
    return (p.interval - (distance % p.interval)) % p.interval
  }

  if (p.freq === 'MINUTELY')
    return intervalSlot(anchored ? anchor : base.startOf('day'), p.interval * 60_000)

  if (p.freq === 'HOURLY')
    return intervalSlot(anchored ? anchor : base.set({ minute: p.byMinute }), p.interval * 3_600_000)

  if (p.freq === 'DAILY') {
    let cand = base.plus({ days: offsetToCycle('days') }).set({ hour: p.byHour, minute: p.byMinute })
    if (cand <= base) cand = cand.plus({ days: p.interval })
    if (useHolidays) {
      for (let i = 0; i < 366; i++) {
        if (!isStatutoryHoliday(cand.toISODate(), holidayCfg)) return cand.toJSDate()
        cand = cand.plus({ days: p.interval })
      }
      return null
    }
    return cand.toJSDate()
  }

  if (p.freq === 'WEEKLY') {
    const targetDays = p.byDay?.length ? p.byDay : [ISO_TO_DAY[anchored ? anchor.weekday : base.weekday]]
    const isCnWorkdayRule =
      useHolidays && p.interval === 1 && targetDays.length === 5 && targetDays.join(',') === 'MO,TU,WE,TH,FR'
    if (isCnWorkdayRule) {
      for (let offset = 0; offset <= 366; offset++) {
        const dayDt = base.plus({ days: offset }).set({ hour: p.byHour, minute: p.byMinute })
        if (dayDt <= base) continue
        if (isChineseWorkday(dayDt.toISODate(), holidayCfg)) return dayDt.toJSDate()
      }
      return null
    }
    const cycle = offsetToCycle('weeks')
    const maxOffset = useHolidays ? Math.max(366, 14 * p.interval) : 14 * p.interval
    for (let offset = 0; offset <= maxOffset; offset++) {
      const dayDt = base.plus({ days: offset }).set({ hour: p.byHour, minute: p.byMinute })
      if (dayDt <= base) continue
      if (targetDays.includes(ISO_TO_DAY[dayDt.weekday])) {
        if (p.interval > 1) {
          const weeksDiff = Math.floor(dayDt.startOf('week').diff(base.startOf('week'), 'weeks').weeks)
          if (weeksDiff % p.interval !== cycle) continue
        }
        if (useHolidays && isStatutoryHoliday(dayDt.toISODate(), holidayCfg)) continue
        return dayDt.toJSDate()
      }
    }
    return null
  }

  if (p.freq === 'MONTHLY') {
    for (let m = offsetToCycle('months'); m <= 24 * p.interval; m += p.interval) {
      const monthBase = base.startOf('month').plus({ months: m })
      const clampedDay = Math.min(p.byMonthDay, monthBase.daysInMonth)
      const cand = monthBase.set({ day: clampedDay, hour: p.byHour, minute: p.byMinute })
      if (cand > base && (!useHolidays || !isStatutoryHoliday(cand.toISODate(),holidayCfg))) return cand.toJSDate()
    }
    return null
  }

  if (p.freq === 'YEARLY') {
    for (let y = offsetToCycle('years'); y <= 10; y += p.interval) {
      const monthBase = DateTime.fromObject({ year: base.year + y, month: p.byMonth, day: 1 }, { zone: tz })
      const clampedDay = Math.min(p.byMonthDay, monthBase.daysInMonth)
      const cand = monthBase.set({ day: clampedDay, hour: p.byHour, minute: p.byMinute })
      if (cand > base && (!useHolidays || !isStatutoryHoliday(cand.toISODate(),holidayCfg))) return cand.toJSDate()
    }
    return null
  }

  return null
}
