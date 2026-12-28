import { DateTime } from 'luxon'
import { taskDelayDate, taskStatus, taskStatusLabels } from './task-lifecycle.mjs'

export * from './task-lifecycle.mjs'

export function delayDays(task, today) {
  if (!task || task.status === 'cancelled') return 0
  let end = today
  if (task.status === 'completed') {
    if (task.delayAtCompletion != null) return task.delayAtCompletion
    if (!task.completedAt) return 0
    const options = { zone: 'Asia/Shanghai' }
    end = (
      task.completedAt instanceof Date
        ? DateTime.fromJSDate(task.completedAt, options)
        : DateTime.fromISO(task.completedAt, options)
    ).toISODate()
  }
  // ISO dates represent calendar days, independent of the browser's time zone.
  const start = taskDelayDate(task)
  if (!end || !start || end <= start) return 0
  return (Date.parse(end) - Date.parse(start)) / 86400000
}

export function taskStatusInfo(task, today) {
  const state = taskStatus(task, today)
  return { taskStatus: state, taskStatusLabel: taskStatusLabels[state], delayDays: delayDays(task, today) }
}

export function taskStatusText(task, today) {
  const key = taskStatus(task, today)
  const days = delayDays(task, today)
  if (key === 'delayed') return `已延误 ${days} 天 · ${taskStatusLabels[taskStatus(task)]}`
  if (key === 'completed' && days > 0) return `已完成 · 延误 ${days} 天`
  return taskStatusLabels[key]
}
