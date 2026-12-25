import { DateTime } from 'luxon'

export const TASK_STATE_ORDER = ['notStarted', 'inProgress', 'delayed', 'completed', 'cancelled']

export const TASK_VISUAL_STATES = {
  notStarted: {
    key: 'notStarted',
    label: '未开始',
    accent: '#8193A8',
    bg: '#F7F9FC',
    border: '#DCE4EE',
    badgeBg: '#EDF2F7',
    ink: '#52667A',
  },
  inProgress: {
    key: 'inProgress',
    label: '进行中',
    accent: '#5B9BD5',
    bg: '#F6FAFF',
    border: '#D7E7F8',
    badgeBg: '#E7F2FD',
    ink: '#2F699F',
  },
  today: {
    key: 'today',
    label: '今日',
    accent: '#D99B4E',
    bg: '#FFFBF2',
    border: '#F3DFBE',
    badgeBg: '#FDF2DC',
    ink: '#9A6320',
  },
  delayed: {
    key: 'delayed',
    label: '已延误',
    accent: '#E07A74',
    bg: '#FFF7F6',
    border: '#F5D4D1',
    badgeBg: '#FDECEB',
    ink: '#B54B45',
  },
  completed: {
    key: 'completed',
    label: '已完成',
    accent: '#52B397',
    bg: '#F4FBF8',
    border: '#CBEAD9',
    badgeBg: '#E3F6EE',
    ink: '#247A61',
  },
  cancelled: {
    key: 'cancelled',
    label: '已取消',
    accent: '#A8AEBD',
    bg: '#F7F8FA',
    border: '#E2E5EE',
    badgeBg: '#ECEEF3',
    ink: '#6D7385',
  },
}

// The project and date views also use these colors outside the task lifecycle.
TASK_VISUAL_STATES.active = { ...TASK_VISUAL_STATES.inProgress, key: 'active' }
TASK_VISUAL_STATES.overdue = { ...TASK_VISUAL_STATES.delayed, key: 'overdue' }

export const taskStatusLabels = Object.fromEntries(
  TASK_STATE_ORDER.map((key) => [key, TASK_VISUAL_STATES[key].label]),
)

// A missed plan and a missed deadline describe the same delay. Count it once
// from the first missed day, without making a planned date a hard deadline.
export function taskDelayDate(task) {
  const { planDate, dueDate } = task ?? {}
  if (!planDate || !dueDate) return planDate || dueDate || null
  return planDate < dueDate ? planDate : dueDate
}

// Omit today in manual controls to show the editable progress beneath a delay.
export function taskStatus(task, today) {
  if (task?.status === 'completed' || task?.status === 'cancelled') return task.status
  const start = taskDelayDate(task)
  if (today && start && start < today) return 'delayed'
  return task?.inProgress ? 'inProgress' : 'notStarted'
}

export const taskVisualState = taskStatus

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

export function taskStateMeta(task, today) {
  return TASK_VISUAL_STATES[taskVisualState(task, today)]
}
