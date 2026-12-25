export const PROJECT_SORT_KEYS = [
  'manual',
  'createdAt',
  'updatedAt',
  'title',
  'startDate',
  'dueDate',
  'progress',
  'remaining',
  'category',
  'status',
]
export const DEFAULT_PROJECT_SORT = { key: 'createdAt', dir: 'desc' }

export function defaultProjectDirection(key) {
  return ['createdAt', 'updatedAt', 'progress', 'remaining'].includes(key) ? 'desc' : 'asc'
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const statusRank = { active: 0, completed: 1, cancelled: 2 }
const indexOfIds = (ids = []) => new Map(ids.map((id, i) => [id, i]))

// Keep pins separate from the normal order so unpinning restores the previous slot.
export function orderProjects(
  projects,
  tasks,
  { sort = DEFAULT_PROJECT_SORT, pinned = [], order = [] } = {},
) {
  const pins = indexOfIds(pinned)
  const manual = indexOfIds(order)
  const counts = new Map()
  if (sort.key === 'progress' || sort.key === 'remaining') {
    for (const t of tasks) {
      if (!t.projectId) continue
      const count = counts.get(t.projectId) || { total: 0, done: 0, remaining: 0 }
      count.total++
      if (t.status === 'completed') count.done++
      else if (t.status !== 'cancelled') count.remaining++
      counts.set(t.projectId, count)
    }
  }
  function value(p) {
    switch (sort.key) {
      case 'category':
        return p.categoryPath || p.categoryName || null
      case 'status':
        return statusRank[p.status]
      case 'manual':
        return manual.get(p.id)
      case 'remaining':
        return counts.get(p.id)?.remaining || 0
      case 'progress': {
        const count = counts.get(p.id)
        return count ? count.done / count.total : null
      }
      default:
        return p[sort.key]
    }
  }
  function compare(a, b) {
    const x = value(a),
      y = value(b)
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    const diff =
      sort.key === 'title' || sort.key === 'category' ? collator.compare(x, y) : x < y ? -1 : x > y ? 1 : 0
    return sort.dir === 'desc' && sort.key !== 'manual' ? -diff : diff
  }
  return projects
    .map((p) => ({ ...p, pinned: pins.has(p.id) }))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      if (a.pinned) return pins.get(a.id) - pins.get(b.id)
      return compare(a, b) || (b.createdAt || '').localeCompare(a.createdAt || '') || a.id.localeCompare(b.id)
    })
}

export function sortChange(projects, tasks, settings, sort) {
  if (sort.key !== 'manual' || settings.order.length) return { sort }
  return { sort, order: orderProjects(projects, tasks, { ...settings, pinned: [] }).map((p) => p.id) }
}

// Move in the visible group, then write back to exactly its slots. Hidden rows
// and the independent positions of pinned projects remain untouched.
export function moveProject(projects, settings, visibleIds, from, to) {
  if (from === to || settings.sort.key !== 'manual') return null
  const pins = new Set(settings.pinned)
  const pinned = pins.has(from)
  const visible = new Set(visibleIds)
  const all = pinned
    ? projects.filter((p) => p.pinned)
    : orderProjects(projects, [], { ...settings, pinned: [] })
  const slots = all.map((p) => p.id)
  const matches = (id) => pins.has(id) === pinned && visible.has(id)
  const ids = slots.filter(matches)
  const i = ids.indexOf(from),
    j = ids.indexOf(to)
  if (i < 0 || j < 0) return null
  ids.splice(i, 1)
  ids.splice(j, 0, from)
  let pos = 0
  return { [pinned ? 'pinned' : 'order']: slots.map((id) => (matches(id) ? ids[pos++] : id)) }
}
