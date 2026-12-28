import { taskStatus } from './task-status.mjs'
import { nextReminder } from './reminder-views.mjs'
import { collectionSearch, createCollectionSearch } from './search-query.mjs'

export const taskPeriods = {
  all: '全部',
  today: '今天',
  tomorrow: '明天',
  week: '最近 7 天',
  upcoming: '即将到来',
  unplanned: '无计划',
  reminders: '提醒',
}

export const taskSources = {
  all: '所有来源',
  tasks: '普通待办',
  projects: '项目',
  learning: '学习',
  birthdays: '人脉',
  meetings: '会议',
  automations: '定时任务',
  blocks: '独立时间块',
}

const layerSources = {
  project: 'projects',
  learning: 'learning',
  birthday: 'birthdays',
  meeting: 'meetings',
  automation: 'automations',
  block: 'blocks',
}

export function periodDates(today) {
  // Both endpoints are calendar dates in the workspace time zone.
  const start = Date.parse(today)
  const after = (n) => new Date(start + n * 86400000).toISOString().slice(0, 10)
  return { today, tomorrow: after(1), last: after(6) }
}

const any = (value) => !value || value === 'all'
const projectMatches = (id, project) => any(project) || (project === 'none' ? !id : id === project)
function inPeriod(date, tab, range) {
  switch (tab) {
    case 'today':
      return date === range.today
    case 'tomorrow':
      return date === range.tomorrow
    case 'week':
      return date >= range.today && date <= range.last
    case 'upcoming':
      return date > range.today
    default:
      return true
  }
}

// A task can belong to a project and also be associated with a meeting.
// The ordinary-task filter includes only tasks with no such association.
function fromSource(task, source) {
  if (any(source)) return true
  const associations = {
    projects: !!task.projectId,
    learning: !!task.learningPlanId,
    meetings: task.meetingCount > 0,
    birthdays: task.personCount > 0 || !!task.tags?.includes('生日祝福'),
  }
  return source === 'tasks' ? !Object.values(associations).some(Boolean) : !!associations[source]
}

const taskTags = (task) => task.tags || []
const taskFields = (task) => [task.title, task.description, ...taskTags(task)]
export const createTaskSearch = () => createCollectionSearch(taskFields, taskTags)

function taskMatcher(filters) {
  const match = filters.matchText ?? collectionSearch(filters.q)
  return match && ((task) => match(taskFields(task), taskTags(task)))
}

// A task can have three dates in the same period. Count it once and retain
// the earliest matching date for ordering, independent of field order.
function periodsFor(task, range) {
  const periods = {
    all: true,
    today: false,
    tomorrow: false,
    week: null,
    upcoming: null,
    unplanned: !task.planDate,
    reminders: !!(task.reminder || task.remindAt || task.autoReminders?.length),
  }
  for (const date of [task.planDate, task.dueDate, task.remindAt?.slice(0, 10)]) {
    if (!date || date < range.today) continue
    if (date === range.today) periods.today = true
    if (date === range.tomorrow) periods.tomorrow = true
    if (date <= range.last && (!periods.week || date < periods.week)) periods.week = date
    if (date > range.today && (!periods.upcoming || date < periods.upcoming)) periods.upcoming = date
  }
  return periods
}

export function filterTasks(tasks, filters, today, search) {
  const { tab = 'all', project, priority, source, state } = filters
  const match = search ? search(filters.q) : taskMatcher(filters)
  const range = periodDates(today)
  const counts = Object.fromEntries(Object.keys(taskPeriods).map((key) => [key, 0]))
  const items = []
  const order = new Map()
  for (const task of tasks) {
    if (!projectMatches(task.projectId, project) || !fromSource(task, source)) continue
    if (!any(state) && taskStatus(task, today) !== state) continue
    if (!any(priority) && (task.priority || 'none') !== priority) continue
    if (match && !match(task)) continue
    const matches = periodsFor(task, range)
    for (const key in counts) if (matches[key]) counts[key]++
    if (!matches[tab]) continue
    if (tab === 'reminders') order.set(task, nextReminder(task)?.time || 'z')
    if (tab === 'upcoming' || tab === 'week') order.set(task, matches[tab])
    items.push(task)
  }
  if (order.size) items.sort((a, b) => order.get(a).localeCompare(order.get(b)))
  return { items, counts }
}

export function matchesCalendarEvent(event, filters, today, isoDate) {
  const { tab, state, priority, source, project, q } = filters
  // Task records have already passed filterTasks. A task may have a plan,
  // deadline and reminder on three different days. Only show matching dates.
  if (event.layer === 'task') {
    if (event.subType === 'autoReminder') return tab === 'reminders'
    if (tab === 'reminders') {
      const at = event.record?.remindAt
      return isoDate === at?.slice(0, 10) && event.time === at?.slice(11, 16)
    }
    return any(tab) || tab === 'unplanned' || inPeriod(isoDate, tab, periodDates(today))
  }
  if (!any(state) || !any(priority) || tab === 'reminders' || tab === 'unplanned') return false
  if (!any(source) && source !== layerSources[event.layer]) return false
  const record = event.record || event.block
  const projectId = event.kind === 'project' ? event.recordId : record?.projectId
  if (!projectMatches(projectId, project)) return false
  if (!any(tab) && !inPeriod(isoDate, tab, periodDates(today))) return false
  const match = filters.matchText ?? collectionSearch(q)
  return !match || match([event.title, record?.description, record?.goal])
}
