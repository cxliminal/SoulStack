export const threadSorts = {
  activity: '最近活动',
  created: '创建时间',
  title: '标题顺序',
  manual: '手动排序',
}
export const activityFilters = {
  active: '全部动态',
  unread: '未读',
  running: '运行中',
  pending: '待审批',
  failed: '失败',
  scheduled: '定时任务',
}
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const activityTime = (t) => Date.parse(t.lastActivityAt || t.updatedAt || t.createdAt) || 0
const recent = (a, b) => activityTime(b) - activityTime(a)
export function sortThreads(threads, sort, order = []) {
  const ranks = sort === 'manual' ? new Map(order.map((id, i) => [id, i])) : null
  return [...threads].sort((a, b) => {
    if (sort === 'manual')
      return (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity) || recent(a, b)
    if (sort === 'title') return collator.compare(a.title, b.title) || recent(a, b)
    if (sort === 'created') return Date.parse(b.createdAt) - Date.parse(a.createdAt) || recent(a, b)
    return recent(a, b)
  })
}

// The state already contains all visible turns in chronological order. A match
// links to the newest matching turn, even when it is far above the last reply.
export function searchThreads(query, turns) {
  const term = query.trim().toLowerCase()
  const hits = new Map()
  if (!term) return hits
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (!turn.threadId || hits.has(turn.threadId)) continue
    for (const raw of [turn.text, turn.summary, ...(turn.attachments || []).map((a) => a.path)]) {
      if (!raw) continue
      const index = raw.toLowerCase().indexOf(term)
      if (index < 0) continue
      const snippet =
        (index > 12 ? '…' : '') + raw.slice(Math.max(0, index - 12), index + 64).replace(/\s+/g, ' ')
      hits.set(turn.threadId, { snippet, turnId: turn.id })
      break
    }
  }
  return hits
}

export function threadGroups({ threads, sidebar, projects, byId, view, sort, filter, query, hits }) {
  const term = query.trim().toLowerCase()
  const projectNames = new Map(projects.map((p) => [p.id, p.title]))
  const sectionNames = new Map(sidebar.sections.map((s) => [s.id, s.title]))
  const match = (t) =>
    !term ||
    hits.has(t.id) ||
    [t.title, projectNames.get(t.projectId), sectionNames.get(t.sectionId)].some((v) =>
      v?.toLowerCase().includes(term),
    )
  if (view === 'archive') return [{ key: 'archive', title: '已归档', rows: sidebar.archived.filter(match) }]
  const all = sortThreads(threads.filter(match), sort, sidebar.threadIds)
  if (term) return [{ key: 'results', title: '搜索结果', rows: all }]
  if (view === 'activity') {
    const items = all.filter((t) => byId.get(t.id)?.[filter])
    if (filter !== 'active') return [{ key: filter, title: activityFilters[filter], rows: items }]
    const groups = ['running', 'pending', 'failed', 'unread'].map((key) => ({
      key,
      title: activityFilters[key],
      rows: [],
    }))
    for (const t of items) groups.find((g) => byId.get(t.id)[g.key])?.rows.push(t)
    return groups.filter((g) => g.rows.length)
  }
  if (view === 'all')
    return [
      { key: 'pinned', title: '已置顶', rows: all.filter((t) => t.pinnedAt) },
      {
        key: 'other',
        title: sort === 'activity' ? '最近对话' : '对话',
        rows: all.filter((t) => !t.pinnedAt),
      },
    ].filter((g) => g.rows.length)
  const isProject = view === 'projects'
  const field = isProject ? 'projectId' : 'sectionId'
  const names = isProject ? projectNames : sectionNames
  const ids = isProject ? sidebar.projectIds : sidebar.sections.map((s) => s.id)
  const groups = new Map()
  function group(id) {
    if (!groups.has(id)) groups.set(id, { id, key: view + ':' + id, title: names.get(id), field, rows: [] })
    return groups.get(id)
  }
  for (const id of ids) if (names.has(id)) group(id)
  const rest = { id: null, key: view + ':none', title: isProject ? '无项目' : '未分区', field, rows: [] }
  for (const t of all) {
    const block = names.has(t[field]) ? group(t[field]) : rest
    block.rows.push(t)
  }
  return [...groups.values(), rest]
}

export function placeRelative(ids, source, target, after = false) {
  if (source === target || !ids.includes(source) || !ids.includes(target)) return ids
  const next = ids.filter((id) => id !== source)
  next.splice(next.indexOf(target) + Number(after), 0, source)
  return next
}
