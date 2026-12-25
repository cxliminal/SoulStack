import { DateTime } from 'luxon'
import { parseSearch, normalizeSearch } from '../shared/search.mjs'
import { delayDays, taskDelayDate, taskStatus } from '../shared/task-status.mjs'
import { zone } from './db.mjs'
import { queryDates, dayFilter } from './task-query-dates.mjs'

// Only the scheduled local minutes and delivery state belong in agent replies.
// The underlying queue also contains IDs and provider errors.
export function autoReminderSummary(record) {
  if (record.autoRemind === false) return []
  return (record.autoReminders || []).map(({ time, eventAt, label, minutes, status }) => ({
    time,
    eventAt,
    label,
    minutes,
    status,
  }))
}

export function remindersFor(record) {
  const entries = autoReminderSummary(record).map((r) => ({ ...r, source: 'auto' }))
  if (record.remindAt) {
    entries.push({
      time: record.remindAt,
      source: 'manual',
      label: '手动提醒',
      status: record.reminder?.status ?? 'pending',
    })
  }
  return entries.sort((a, b) => a.time.localeCompare(b.time))
}

// General reminder requests include project and milestone deadlines. A named
// project sets the scope, so “海松项目的待办提醒” still asks about tasks only.
function reminderKinds(text, namedProject) {
  const kinds = []
  if (/待办|任务/.test(text)) kinds.push('task')
  if (!namedProject && /项目/.test(text)) kinds.push('project')
  if (/里程碑/.test(text)) kinds.push('milestone')
  return kinds.length ? kinds : ['task', 'project', 'milestone']
}

// A plan date is already a calendar day, while completion and cancellation
// times are stored as UTC instants and must be converted to Beijing days.
function datesOf(task, field) {
  if (field === 'delayDate') return [taskDelayDate(task)]
  if (field === 'completedAt' || field === 'cancelledAt') {
    const stamp = task[field]
    return stamp ? [DateTime.fromISO(stamp, { zone }).toISODate()] : []
  }
  if (field) return [task[field]]
  return [task.planDate, task.dueDate, task.remindAt?.slice(0, 10)]
}

// Only handle explicit read requests. Edits and cross-domain questions must
// keep access to their original targets, including dates outside the new range.
export function queryTasks(candidates, raw, now, holidays, ranked) {
  // A separator adjacent to a tag ends the tag in natural language.
  // A quoted tag may itself contain spaces or punctuation.
  const tagTokens = /#(?:"[^"]+"|“[^”]+”|[^\s,;。!?、#]+)/g
  const normalized = raw.normalize('NFKC')
  const { tags } = parseSearch((normalized.match(tagTokens) || []).join(' '))
  const text = normalized.replace(tagTokens, '').replace(/\s+/g, '')
  if (
    !/待办|任务|提醒|日程|安排/.test(text) ||
    !/哪些|列出|列一下|查一下|查查|查询|查找|^(?:请|请帮我|帮我)?查(?!收|阅|看邮件)|看看|帮我看|多少|什么|几[项条个件次]|几点(?:钟)?(?:自动|手动)?提醒|有没有|有什么|有啥|做了啥|还有吗/.test(
      text,
    ) ||
    /学习|阶段|卡片|复习|人脉|联系人|生日|会议纪要|自动化|记忆|添加|新增|创建|帮我记|提醒我|删除|清空|标记|改成|改到|推迟|移到|顺延|恢复|重开|把.+(?:设|改|取消|完成)/.test(
      text,
    )
  )
    return null

  const name = (r) => r.title.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  const lower = text.toLowerCase()
  const projects = candidates.filter((r) => r.kind === 'project' && lower.includes(name(r)))
  if (projects.length > 1) return null
  const scope = projects.length ? lower.replaceAll(name(projects[0]), '') : lower
  const range = queryDates(scope, now, holidays)
  const whichDay = dayFilter(scope, holidays)
  if (!range) return null
  const today = now.toISODate()
  const pastDue = /过(?:了)?截止|截止(?:日期|日|时间)?(?:已过|逾期|过期)/.test(scope)
  const pastPlan = /过(?:了)?计划日|计划日(?:期)?已过/.test(scope)
  const overdue = pastDue || pastPlan || /延误|逾期|过期|超期|延期完成/.test(scope)
  const notStarted = /未开始|还没开始|没有开始|未启动/.test(scope)
  const inProgress = /进行中|正在做|正在进行/.test(scope)
  const progress = notStarted ? 'notStarted' : inProgress ? 'inProgress' : null
  if ((notStarted && inProgress) || (progress && overdue && /或|以及|和|、/.test(scope))) return null
  const undated = /无日期|没有日期|没设日期|未安排日期|没有安排日期/.test(text)
  const priority = text.match(/([高中低])优先级/)?.[1]
  const unfinished =
    progress ||
    /计划完成|打算完成|准备完成|预计完成|预期完成|希望完成|打算做|未完成|没完成|没做完|待完成|还没完成|未做完|进行中|未取消|需要完成|应该完成|应该做|需完成|要完成|该完成|待办要做/.test(
      text,
    )
  const completed = !unfinished && /已完成|完成了|做完了|完成的|办结|做了|(?:延误|逾期|延期)完成/.test(text)
  const cancelled = !unfinished && /取消的|已取消|取消了/.test(text)
  if (cancelled && completed) return null
  const status = completed
    ? 'completed'
    : cancelled
      ? 'cancelled'
      : !unfinished && !overdue && /全部|所有/.test(text)
        ? 'all'
        : 'active'
  let field = null
  if (completed) field = 'completedAt'
  else if (cancelled) field = 'cancelledAt'
  else if (/截止|到期/.test(scope)) field = 'dueDate'
  else if (!overdue && /提醒/.test(text)) field = 'remindAt'
  else if (/计划日|计划在|计划做/.test(scope)) field = 'planDate'
  else if (overdue) field = 'delayDate'
  const carry =
    status === 'active' &&
    range.from === today &&
    range.through === today &&
    (!field || field === 'delayDate' || pastDue || pastPlan)
  const byReminder = field === 'remindAt'
  if (!byReminder && (/里程碑/.test(text) || (!projects.length && /项目/.test(text)))) return null
  const kinds = byReminder ? reminderKinds(scope, projects.length > 0) : ['task']
  const automatic = /自动提醒|自动(?:和|与|及|、)手动提醒/.test(scope)
  const manual = /手动提醒|手动(?:和|与|及|、)自动提醒/.test(scope)
  const source = automatic === manual ? null : automatic ? 'auto' : 'manual'
  const reminderField =
    source === 'auto'
      ? 'autoReminders.time'
      : source === 'manual'
        ? 'remindAt'
        : 'remindAt|autoReminders.time'
  const inRange = (day) =>
    range.days ? range.days.includes(day) : !range.from || (day >= range.from && day <= range.through)
  const filter = {
    ...range,
    status,
    field: byReminder ? reminderField : field || 'planDate|dueDate|remindAt',
    ...(byReminder && { reminderCount: 0, reminderKinds: kinds }),
    ...(whichDay && { dayType: whichDay.type }),
    ...(carry && { includePastPlanOrDue: true }),
    ...(undated && { undated: true }),
    ...(overdue && { overdue: true }),
    ...(progress && { taskStatus: progress }),
    ...(tags.length && { tags }),
    ...(projects.length && { projectId: projects[0].id }),
    ...(priority && { priority: { 高: 'high', 中: 'medium', 低: 'low' }[priority] }),
  }
  const ranks = new Map(ranked.map((r, i) => [r, i]))
  const matches = []
  for (const task of candidates) {
    if (!kinds.includes(task.kind) || (status !== 'all' && task.status !== status)) continue
    if (filter.projectId && task.projectId !== filter.projectId && task.id !== filter.projectId) continue
    if (filter.priority && task.priority !== filter.priority) continue
    if (tags.length && !tags.every((tag) => task.tags?.some((value) => normalizeSearch(value) === tag)))
      continue
    if (undated && (task.planDate || task.dueDate || task.remindAt)) continue
    if (overdue && !delayDays(task, today)) continue
    if (pastDue && (!task.dueDate || task.dueDate >= today)) continue
    if (pastPlan && (!task.planDate || task.planDate >= today)) continue
    if (progress && taskStatus(task, overdue ? undefined : today) !== progress) continue
    // A reminder can occur on a different day from the task. Count individual
    // notifications while returning each matching task just once.
    if (byReminder) {
      const matchingReminders = remindersFor(task).filter((entry) => {
        const day = entry.time.slice(0, 10)
        return (!source || entry.source === source) && inRange(day) && (!whichDay || whichDay.test(day))
      })
      if (!matchingReminders.length) continue
      filter.reminderCount += matchingReminders.length
      matches.push({ task, date: matchingReminders[0].time, matchingReminders })
      continue
    }
    const dates = datesOf(task, field)
      .filter((d) => d && (!whichDay || whichDay.test(d)))
      .sort()
    if (!dates.length && (whichDay || (field && !completed && !cancelled))) continue
    const scheduled = dates.find(inRange)
    const carried =
      carry && [task.planDate, task.dueDate].some((d) => d && d < today && (!whichDay || whichDay.test(d)))
    if ((range.from || range.days) && !scheduled && !carried) continue
    matches.push({ task, date: scheduled || dates[0] || '9999-12-31' })
  }
  matches.sort(
    (a, b) =>
      (ranks.get(a.task) ?? Infinity) - (ranks.get(b.task) ?? Infinity) ||
      a.date.localeCompare(b.date) ||
      a.task.id.localeCompare(b.task.id),
  )
  return {
    filter: { ...filter, total: matches.filter(({ task }) => task.kind === 'task').length },
    records: [
      ...projects.filter((p) => !matches.some(({ task }) => task.id === p.id)),
      ...matches.map(({ task, matchingReminders }) =>
        matchingReminders ? { ...task, matchingReminders } : task,
      ),
    ],
  }
}
