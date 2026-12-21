import { useEffect, useMemo, useState } from 'react'
import { SORT_FIELDS, normalizeTaskSort, sortTasks, moveTask } from '../shared/task-sort.mjs'
import { useStack } from './common'

// Sort preferences belong to a view, never to the underlying task or its AI history.
// All views of the main collection share one preference. Each project has its own.
const planOrder = [{ key: 'planDate', dir: 'asc' }]
export const isManual = (sort) => sort.rules[0]?.key === 'manual'

function readPreference(key) {
  let value
  try {
    value = JSON.parse(localStorage.getItem(key))
  } catch {}
  const saved = []
  if (Array.isArray(value?.saved)) {
    for (const entry of value.saved) {
      if (!entry || typeof entry.name !== 'string' || !entry.name.trim()) continue
      const sort = normalizeTaskSort(entry)
      if (!isManual(sort) && !saved.some((s) => s.name === entry.name))
        saved.push({ ...sort, name: entry.name })
    }
  }
  const ids = Array.isArray(value?.order) ? value.order.filter((id) => typeof id === 'string') : []
  return { settings: normalizeTaskSort(value?.settings), order: [...new Set(ids)], saved }
}

export function sortColumn(settings, key, additive) {
  const current = isManual(settings) ? [] : settings.rules.length ? settings.rules : planOrder
  const index = current.findIndex((r) => r.key === key)
  const rule = { key, dir: SORT_FIELDS[key].defaultDir }
  if (index === 0 || (additive && index > 0)) {
    const rules = current.map((r, i) => (i === index ? { key, dir: r.dir === 'asc' ? 'desc' : 'asc' } : r))
    return { ...settings, rules }
  }
  return { ...settings, rules: additive ? [...current, rule] : [rule] }
}

// Replace only the visible positions. Reordering a search result must not
// send the other projects' tasks to the bottom when the search is cleared.
export function mergeVisibleOrder(order, visible) {
  const slots = new Set(visible)
  let i = 0
  return order.map((id) => (slots.has(id) ? visible[i++] : id))
}

export function useTaskSort(items, view, projectId) {
  const { data, projects, tasks, toast } = useStack()
  const { today } = data
  const key = 'soulstack_task_sort_v1:' + (projectId || 'all')
  const [preference, setPreference] = useState(() => readPreference(key))
  const { settings, order, saved } = preference
  useEffect(() => {
    function refresh(event) {
      if (event.key == null || event.key === key) setPreference(readPreference(key))
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [key])

  function save(partial) {
    const next = { ...preference, ...partial }
    setPreference(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      toast('本机存储不可用，排序仅在当前页面生效')
    }
  }

  const options = { today, projects, manualOrder: order }
  const sorted = useMemo(() => {
    // Preserve the original table's default header and the date tabs' own
    // order until the user opts in to a shared sort.
    const sort = view === 'table' && !settings.rules.length ? { ...settings, rules: planOrder } : settings
    return sortTasks(items, sort, { today, projects, manualOrder: order })
  }, [items, view, settings, today, projects, order])

  function allIds(sort) {
    const all = projectId ? tasks.filter((task) => task.projectId === projectId) : tasks
    return sortTasks(all, sort, options).map((task) => task.id)
  }
  function change(value) {
    const next = normalizeTaskSort(value)
    if (isManual(next) && !order.length) {
      const initial = mergeVisibleOrder(
        allIds(settings),
        sorted.map((t) => t.id),
      )
      save({ settings: next, order: initial })
    } else save({ settings: next })
  }
  function move(fromId, toId) {
    if (!isManual(settings) || fromId === toId) return
    const visible = sorted.map((task) => task.id)
    if (!visible.includes(fromId) || !visible.includes(toId)) return
    const next = mergeVisibleOrder(allIds(settings), moveTask(visible, fromId, toId))
    save({ order: next })
  }

  return {
    sorted,
    settings,
    change,
    move,
    saved,
    manual: isManual(settings),
    onSortColumn: (field, additive) => change(sortColumn(settings, field, additive)),
    saveAs: (name) => save({ saved: [...saved, { name, ...settings }] }),
    removeSaved: (name) => save({ saved: saved.filter((s) => s.name !== name) }),
  }
}
