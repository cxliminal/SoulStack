import { taskDelayDate } from './task-lifecycle.mjs'
import { clockMinute } from './clock-minute.mjs'

export const dayQuestion = '今天有哪些待办要优先处理？请结合本地日历，找出冲突和可用时段。'
export const tomorrowQuestion = dayQuestion.replace('今天', '明天')

// Both the composer and the server must recognize exactly the same stand-alone
// questions. Adding another instruction returns to normal chat routing.
function requestedDay(text) {
  if (text === dayQuestion) return 0
  if (text === tomorrowQuestion) return 1
  const day = /^(?:我)?(今天|今日|明天|明日)(?:应该|可以)?(?:先|优先)做什么[？?。]?$/u.exec(text)?.[1]
  return day ? (day.startsWith('明') ? 1 : 0) : null
}

export const asksForDayAdvice = (text) => requestedDay(text) !== null
export const isLocalDayRequest = (input) => localDayOffset(input) !== null

export function localDayOffset({
  text,
  agentMode = 'readonly',
  channel = 'text',
  focusId,
  noteId,
  attachments,
  reuseFrom,
}) {
  if (
    channel !== 'text' ||
    agentMode !== 'readonly' ||
    focusId ||
    noteId ||
    attachments?.length ||
    reuseFrom ||
    typeof text !== 'string'
  )
    return null
  return requestedDay(text.trim())
}

// A missed plan stays visible today. A past reminder alone is not a deadline.
// Keep calendar dots, the Today list and the search suggestions in sync.
export function daySchedule(tasks, today) {
  const byDate = new Map()
  const counts = new Map()
  for (const task of tasks) {
    if (task.status !== 'active' || task.deletedAt || task.hidden) continue
    const dates = new Set([task.planDate, task.dueDate, task.remindAt?.slice(0, 10)])
    const first = taskDelayDate(task)
    if (first && first < today) dates.add(today)
    for (const day of dates) {
      if (!day) continue
      if (!byDate.has(day)) byDate.set(day, [])
      const length = byDate.get(day).push(task)
      counts.set(day, length)
    }
  }
  return { byDate, counts }
}

export function delayed(task, today) {
  const date = taskDelayDate(task)
  return task.status === 'active' && !!date && date < today
}

function appointment(task, date) {
  const plan = task.planDate === date && task.planTime
  const reminder = task.remindAt?.slice(0, 10) === date && task.remindAt.slice(11, 16)
  return plan && reminder ? (plan < reminder ? plan : reminder) : plan || reminder || '24:00'
}

// Only order the selected day, never rewrite the user's manual project order.
// Equal ranks retain their input order. Future days use their own schedule.
export function prioritizeDay(items, date, today) {
  return [...items].sort((a, b) => {
    if (date === today) {
      const overdue = Number(delayed(b, today)) - Number(delayed(a, today))
      if (overdue) return overdue
    }
    const priority = Number(b.priority === 'high') - Number(a.priority === 'high')
    if (priority) return priority
    const due = Number(!!b.dueDate && b.dueDate <= date) - Number(!!a.dueDate && a.dueDate <= date)
    if (due) return due
    const timeA = appointment(a, date)
    const timeB = appointment(b, date)
    return timeA < timeB ? -1 : timeA > timeB ? 1 : 0
  })
}

export function dayBudget(blocks, items, today) {
  let count = 0
  let minutes = 0
  for (const block of blocks) {
    if (block.date !== today) continue
    const duration = clockMinute(block.end) - clockMinute(block.start)
    if (duration > 0) {
      count++
      minutes += duration
    }
  }
  const estimate = items.reduce((sum, task) => sum + (Number(task.estimateMinutes) || 0), 0)
  return { count, minutes, estimate }
}

export function projectHealth(projects, tasks, today) {
  const stats = new Map()
  for (const project of projects) {
    if (project.deletedAt || project.archived || project.status !== 'active') continue
    stats.set(project.id, { project, total: 0, done: 0, overdue: 0, progress: 0 })
  }
  for (const task of tasks) {
    const row = stats.get(task.projectId)
    if (!row || task.deletedAt || task.hidden || task.status === 'cancelled') continue
    row.total++
    if (task.status === 'completed') row.done++
    if (task.status === 'active' && task.dueDate && task.dueDate < today) row.overdue++
  }
  for (const row of stats.values()) {
    if (row.total) row.progress = Math.round((row.done / row.total) * 100)
  }
  return Array.from(stats.values()).sort((left, right) => {
    const leftDate = left.project.dueDate || '9999-12-31'
    const rightDate = right.project.dueDate || '9999-12-31'
    return leftDate.localeCompare(rightDate) || right.total - left.total
  })
}
