import { TASK_STATE_ORDER, delayDays, taskStatus } from './task-status.mjs'
import { nextReminder } from './reminder-views.mjs'

const byDate = (label, defaultDir = 'asc') => ({ label, asc: '早到晚', desc: '晚到早', defaultDir })
const byName = (label) => ({ label, asc: 'A → Z', desc: 'Z → A', defaultDir: 'asc' })

export const SORT_FIELDS = {
  dueDate: byDate('截止日期'),
  priority: { label: '优先级', asc: '高到低', desc: '低到高', defaultDir: 'asc' },
  planDate: byDate('计划日期'),
  remindAt: byDate('提醒时间'),
  nextDate: byDate('最早日期'),
  status: { label: '状态', asc: '正序', desc: '逆序', defaultDir: 'asc' },
  title: byName('待办标题'),
  projectId: byName('所属项目'),
  estimateMinutes: { label: '预估耗时', asc: '短到长', desc: '长到短', defaultDir: 'asc' },
  delayDays: { label: '延误天数', asc: '少到多', desc: '多到少', defaultDir: 'desc' },
  progress: { label: '子步骤进度', asc: '低到高', desc: '高到低', defaultDir: 'desc' },
  createdAt: byDate('创建时间', 'desc'),
  updatedAt: byDate('更新时间', 'desc'),
  completedAt: byDate('完成时间', 'desc'),
}

function preset(id, label, fields, finishedLast = true) {
  const rules = fields.map((key) => ({ key, dir: SORT_FIELDS[key].defaultDir }))
  return { id, label, rules, finishedLast }
}

export const SORT_PRESETS = [
  preset('default', '默认顺序', [], false),
  preset('smart', '智能排序', ['delayDays', 'nextDate', 'priority']),
  preset('due', '截止优先', ['dueDate', 'priority']),
  preset('priority', '高优先级在前', ['priority', 'dueDate']),
  preset('plan', '计划优先', ['planDate', 'remindAt', 'priority']),
  preset('recent', '最近更新', ['updatedAt'], false),
]

// Preferences may come from another window or an older client. Never use
// a stored field name to access arbitrary properties on a task.
export function normalizeTaskSort(input) {
  const rules = []
  const seen = new Set()
  const source = Array.isArray(input?.rules) ? input.rules : []
  for (const rule of source) {
    const key = rule?.key
    if (key === 'manual' && source.length === 1) return { rules: [{ key, dir: 'asc' }], finishedLast: false }
    if (typeof key !== 'string' || !Object.hasOwn(SORT_FIELDS, key) || seen.has(key)) continue
    const dir = rule.dir === 'asc' || rule.dir === 'desc' ? rule.dir : SORT_FIELDS[key].defaultDir
    rules.push({ key, dir })
    seen.add(key)
  }
  return { rules, finishedLast: input?.finishedLast === true }
}

const names = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const priority = ['high', 'medium', 'low']

// Plans and deadlines are calendar days. Reminders are already expressed
// in the workspace's local time. Keep their order independent of browser DST.
function timestamp(value) {
  if (value instanceof Date) return value.getTime()
  if (typeof value !== 'string') return null
  return Date.parse(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) ? value + '+08:00' : value)
}

function accessor(key, { today, projects, manualOrder }) {
  switch (key) {
    case 'manual': {
      const positions = new Map()
      if (Array.isArray(manualOrder)) {
        manualOrder.forEach((id, i) => {
          if (!positions.has(id)) positions.set(id, i)
        })
      }
      return (task) => positions.get(task.id)
    }
    case 'priority':
      return (task) => (priority.includes(task.priority) ? priority.indexOf(task.priority) : null)
    case 'status':
      return (task) => TASK_STATE_ORDER.indexOf(taskStatus(task, today))
    case 'projectId': {
      const titles = new Map(projects.map((project) => [project.id, project.title?.trim()]))
      return (task) => titles.get(task.projectId)
    }
    case 'title':
      return (task) => task.title?.trim()
    case 'progress':
      return (task) => (task.subtaskTotal > 0 ? task.subtaskDone / task.subtaskTotal : null)
    case 'estimateMinutes':
      return (task) => task.estimateMinutes
    case 'planDate':
      return (task) => task.planDate && timestamp(task.planDate + 'T' + (task.planTime || '00:00'))
    case 'remindAt':
      return (task) => timestamp(nextReminder(task)?.time)
    case 'delayDays':
      return (task) => delayDays(task, today) || null
    case 'nextDate':
      return (task) => {
        const dates = [task.planDate, task.dueDate, nextReminder(task)?.time.slice(0, 10)]
        return Math.min(...dates.map(timestamp).filter(Number.isFinite))
      }
    default:
      return (task) => timestamp(task[key])
  }
}

function compare(a, b) {
  return typeof a === 'string' ? names.compare(a, b) : a - b
}

export function sortTasks(items, settings, { today, projects = [], manualOrder = [] } = {}) {
  const { rules, finishedLast } = normalizeTaskSort(settings)
  if (!rules.length && !finishedLast) return items.slice()
  const getters = rules.map(({ key }) => accessor(key, { today, projects, manualOrder }))
  // Derive each value just once. Stable ties preserve the incoming order of
  // time filters and place new tasks after manually positioned tasks.
  const rows = items.map((task) => ({
    task,
    finished: finishedLast && (task.status === 'completed' || task.status === 'cancelled'),
    values: getters.map((get) => {
      const value = get(task)
      return Number.isFinite(value) || (typeof value === 'string' && value) ? value : null
    }),
  }))
  rows.sort((a, b) => {
    if (a.finished !== b.finished) return a.finished ? 1 : -1
    for (let i = 0; i < rules.length; i++) {
      const left = a.values[i]
      const right = b.values[i]
      if (left === right) continue
      if (left === null) return 1
      if (right === null) return -1
      const difference = compare(left, right)
      if (difference) return rules[i].dir === 'asc' ? difference : -difference
    }
    return 0
  })
  return rows.map(({ task }) => task)
}

// Move to the destination's original index, for both dragging and step buttons.
export function moveTask(order, fromId, toId) {
  const from = order.indexOf(fromId)
  const to = order.indexOf(toId)
  if (from === to || from < 0 || to < 0) return order
  const next = order.slice()
  next.splice(from, 1)
  next.splice(to, 0, fromId)
  return next
}
