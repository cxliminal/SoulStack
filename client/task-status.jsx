import React from 'react'
import { TASK_STATE_ORDER, delayDays, taskStatus, taskStatusLabels } from '../shared/task-status.mjs'

// Missing the deadline changes how a task is displayed, never its editable progress.
export const editableTaskStates = TASK_STATE_ORDER.filter((key) => key !== 'delayed')

export function taskStatusFields(key) {
  if (key === 'notStarted' || key === 'inProgress')
    return { status: 'active', inProgress: key === 'inProgress' }
  if (key === 'completed' || key === 'cancelled') return { status: key }
  return {}
}

export function changeTaskStatus(act, task, key) {
  if (!editableTaskStates.includes(key) || taskStatus(task) === key) return
  if (key === 'completed') return act(task, 'complete')
  if (key === 'cancelled') return act(task, 'cancel')
  const fields = taskStatusFields(key)
  return act(task, 'update', task.status === 'active' ? { inProgress: fields.inProgress } : fields)
}

export function taskStatusText(task, today) {
  const key = taskStatus(task, today)
  const days = delayDays(task, today)
  if (key === 'delayed') return `已延误 ${days} 天 · ${taskStatusLabels[taskStatus(task)]}`
  if (key === 'completed' && days > 0) return `已完成 · 延误 ${days} 天`
  return taskStatusLabels[key]
}

export function TaskStatusBadge({ task, today, detailed = false }) {
  const key = taskStatus(task, today)
  const description = taskStatusText(task, today)
  return (
    <span className={'badge ' + key} title={description}>
      {detailed ? description : taskStatusLabels[key]}
    </span>
  )
}
