import React from 'react'
import { TASK_STATE_ORDER, taskStatus, taskStatusLabels, taskStatusText } from '../shared/task-status.mjs'

export { taskStatusText }

// A missed plan or deadline changes how a task is displayed, never its editable progress.
export const editableTaskStates = TASK_STATE_ORDER.filter((key) => key !== 'delayed')

export function TaskDelayHint({ task, today }) {
  if (taskStatus(task, today) !== 'delayed') return null
  const plan = task.planDate && task.planDate < today
  const due = task.dueDate && task.dueDate < today
  const reason = plan && due ? '计划日和截止日均已过' : plan ? '计划日已过' : '截止日已过'
  return <small className="meta">{reason}，系统自动标记为「已延误」，保留所选进度。</small>
}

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

export function TaskStatusBadge({ task, today, detailed = false }) {
  const key = taskStatus(task, today)
  const description = taskStatusText(task, today)
  return (
    <span className={'badge ' + key} title={description}>
      {detailed ? description : taskStatusLabels[key]}
    </span>
  )
}
