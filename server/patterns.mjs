import { DateTime } from 'luxon'
import { mentionedDay } from './reminder-time.mjs'
import { isChineseWorkday } from '../shared/holidays.mjs'

const zone = 'Asia/Shanghai'
export const observationSource = '行为观察 · 本人确认'

// These aliases identify recurring actions only. A different repeated title is
// itself a valid topic, without requiring a predefined category.
const activities = [
  {
    topic: '英语学习',
    tags: ['英语', '学习'],
    action:
      /^(?:学|练|学习|练习|复习|温习|预习|听|读|说|背|记|做|上|跟读|朗读|听写)?(?:英语|英文|english)(?:学习|练习|听力|口语|阅读|写作|单词|词汇|语法|跟读|朗读|听写|复习|课|课程|对话|发音|背单词|训练|理解|听说|精读|泛读|作文|短文|文章|原著|打卡){0,3}$/i,
    mentions: /英语|英文|\benglish\b/i,
  },
  {
    topic: '读书',
    tags: ['阅读'],
    action:
      /^(?:读书|看书|阅读|读小说|看小说|读绘本|睡前阅读|睡前读书|读一会儿?书|看一会儿?书|(?:阅读|读|看)《[^》]+》)$/,
    mentions: /读书|看书|阅读|读小说|看小说|读绘本/,
  },
  {
    topic: '运动',
    tags: ['锻炼'],
    action:
      /^(?:去|做|练|户外|室内)?(?:运动|健身|锻炼|锻炼身体|跑步|慢跑|晨跑|夜跑|晨练|游泳|骑行|瑜伽|跳绳|力量训练|有氧运动|打球|打篮球|打羽毛球|快走|散步)$/,
    mentions:
      /运动|健身|锻炼|跑步|慢跑|晨跑|夜跑|晨练|游泳|骑行|瑜伽|跳绳|力量训练|打球|篮球|羽毛球|快走|散步/,
  },
  {
    topic: '复盘',
    tags: [],
    action:
      /^(?:做|写)?(?:每周|日常|工作|项目|本周|周|日|当日|一天|每日工作)?复盘(?:当天|工作|本周|一天|总结|笔记|记录)?$/,
    mentions: /复盘/,
  },
]

function baseTitle(title) {
  return title
    .normalize('NFKC')
    .trim()
    .replace(
      /^(?:(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?|(?:星期|周)[一二三四五六日天]|今天|明天|后天|今日|每日|每天|\d+[.)、])\s*[-_:、]?\s*/,
      '',
    )
    .replace(
      /\s*[-_#(\[]?\s*(?:(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?|第[零一二三四五六七八九十百两\d]+(?:课|章|节|次|天|期|轮|遍)|(?:day\s*|编号\s*|(?<![\da-z]))\d{1,3})[)\]]?$/i,
      '',
    )
    .trim()
}

function activityFor(title) {
  const base = baseTitle(title) || title.trim()
  const action = base
    .replace(/\s/g, '')
    .replace(/(?:半|[一二三四五六七八九十两\d]+)(?:分钟|小时|公里|页|个单词)$/, '')
  const known = activities.find((a) => a.action.test(action))
  if (known) return { topic: known.topic, tags: [known.topic, ...known.tags] }
  // Keep the newest observed spelling for the suggestion, but changing case
  // alone must not produce a new decision key for a previously answered topic.
  return { topic: base.toLowerCase(), display: base, tags: [base.length <= 32 ? base : '提醒时间'] }
}

function localMinute(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null
  const date = DateTime.fromISO(value, { zone })
  return date.isValid && date.toFormat("yyyy-MM-dd'T'HH:mm") === value ? date : null
}

function describe(time) {
  const hour = Number(time.slice(0, 2))
  if (!time.endsWith(':00') || !hour) return time
  const periods = [
    [5, '凌晨'],
    [9, '早上'],
    [12, '上午'],
    [13, '中午'],
    [18, '下午'],
    [24, '晚上'],
  ]
  const period = periods.find(([end]) => hour < end)[1]
  const number = hour % 12 || 12
  return period + (number <= 10 ? '零一两三四五六七八九十'[number] : number === 11 ? '十一' : '十二') + '点'
}

function isWorkdayFor(dt, holidayCfg) {
  if (holidayCfg) return isChineseWorkday(dt.toISODate(), holidayCfg)
  return dt.weekday <= 5
}

export function findPatterns(events, now, holidayCfg = null) {
  const cutoff = now.minus({ days: 60 })
  const latest = new Map()
  for (const { id, targetId, createdAt, before, after } of events) {
    if (!id || !targetId || typeof createdAt !== 'string') continue
    const edited = DateTime.fromISO(createdAt, { zone })
    if (!edited.isValid || edited < cutoff || edited > now) continue
    const from = before?.remindAt,
      to = after?.remindAt
    if (from === to) continue
    const previous = latest.get(targetId)
    if (previous && previous.edited >= edited) continue
    latest.set(targetId, {
      edited,
      evidence: { id, targetId, title: after?.title, from, to, createdAt },
    })
  }

  // Clearing a reminder or changing only its date supersedes earlier time edits.
  const groups = new Map()
  for (const { evidence } of [...latest.values()].sort((a, b) => b.edited - a.edited)) {
    const { title, from, to } = evidence
    if (typeof title !== 'string' || !title.trim()) continue
    const planned = localMinute(to)
    if (!planned || !localMinute(from) || from.slice(-5) === to.slice(-5)) continue
    const { topic, tags, display = topic } = activityFor(title)
    const time = to.slice(-5)
    const key = JSON.stringify([topic, time])
    const scope = isWorkdayFor(planned, holidayCfg) ? '工作日' : '周末'
    if (!groups.has(key)) groups.set(key, { topic, display, time, tags, scope, evidence: [] })
    const group = groups.get(key)
    if (group.scope !== scope) group.scope = ''
    if (scope === '周末' && planned.weekday <= 5) group.includesWeekdayOff = true
    group.evidence.push(evidence)
  }

  return [...groups.values()]
    .filter((g) => g.evidence.length >= 3)
    .map(({ display, includesWeekdayOff, ...group }) => {
      const scope = group.scope === '周末' && includesWeekdayOff ? '休息日' : group.scope
      return { ...group, scope, title: scope + '安排' + display + '时，优先建议' + describe(group.time) + '。' }
    })
    .filter((group) => group.title.length <= 500)
}

export function matchesActivity(topic, text) {
  if (typeof topic !== 'string' || !topic.trim() || typeof text !== 'string') return false
  const name = topic.normalize('NFKC').trim()
  const content = text.normalize('NFKC')
  const activity = activities.find((a) => a.topic === name)
  return activity ? activity.mentions.test(content) : content.toLowerCase().includes(name.toLowerCase())
}

// Generic phrases like “工作日” and “优先建议” must not retrieve unrelated habits.
// Once the user rewrites the preference, fall back to normal title and tag search.
export function observationMatch(record, text, now, holidayCfg = null) {
  if (record.kind !== 'memory' || record.source !== observationSource) return null
  const topic = record.title.match(/^(?:工作日|周末|休息日)?安排(.+)时，优先建议/s)?.[1]
  const study = /^我习惯在(?:工作日|周末|休息日)集中(?:进行深度学习|推进学习计划)/.test(record.title)
  if (!topic && !study) return null
  if (topic && !matchesActivity(topic, text)) return false
  if (study && !/学习|复习|自学|备考|读书|学英语|英语学习|上课/.test(text)) return false
  if (!['工作日', '周末', '休息日'].includes(record.scope)) return true

  const workday = record.scope === '工作日'
  const genericWeek = /每个?(?:周|星期|礼拜)/.test(text)
  const day = genericWeek ? null : mentionedDay(text,now,holidayCfg)
  if (day) return isWorkdayFor(day, holidayCfg) === workday
  const weekdays = /(?<!非)工作日|(?:周|星期|礼拜)[一二三四五1-5]/.test(text)
  const weekends = /非工作日|周末|休息日|节假日|双休日|(?:周|星期|礼拜)[六日天67]/.test(text)
  return !(weekdays || weekends) || (workday ? weekdays : weekends)
}

export function relatedPreferences(pattern, memories) {
  return memories.filter((m) => {
    if (m.deletedAt || (m.status && m.status !== 'confirmed')) return false
    const text = [m.title, ...(m.tags || []), m.scope].filter(Boolean).join(' ')
    if (!matchesActivity(pattern.topic, text)) return false
    const weekdays = /(?<!非)工作日|周一至周五|周一到周五/.test(text)
    const weekends = /非工作日|休息日|周末|双休日|周六|周日/.test(text)
    if (weekdays === weekends || !pattern.scope) return true
    return (pattern.scope === '工作日') === weekdays
  })
}
