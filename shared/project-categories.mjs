export function buildCategoryTree(categories = []) {
  const byId = new Map()
  for (const raw of categories) {
    byId.set(raw.id, {
      ...raw,
      parentId: raw.parentId || null,
      children: [],
      depth: 0,
      path: raw.name,
      ancestorIds: [],
      descendantIds: [],
    })
  }

  const roots = []
  for (const node of byId.values()) {
    if (node.parentId && byId.has(node.parentId) && node.parentId !== node.id) {
      byId.get(node.parentId).children.push(node)
    } else {
      node.parentId = null
      roots.push(node)
    }
  }

  const sortNodes = (list) => {
    list.sort((a, b) => {
      if (Boolean(a.archived) !== Boolean(b.archived)) return a.archived ? 1 : -1
      const oa = a.ordinal ?? 0
      const ob = b.ordinal ?? 0
      if (oa !== ob) return oa - ob
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
    })
    for (const item of list) sortNodes(item.children)
  }
  sortNodes(roots)

  const flat = []
  const visited = new Set()

  function walk(node, ancestors, names) {
    if (visited.has(node.id)) return []
    visited.add(node.id)
    node.depth = ancestors.length
    node.ancestorIds = ancestors
    node.path = [...names, node.name].join(' / ')
    flat.push(node)
    const desc = []
    for (const child of node.children) {
      desc.push(child.id, ...walk(child, [...ancestors, node.id], [...names, node.name]))
    }
    node.descendantIds = desc
    return desc
  }

  for (const root of roots) walk(root, [], [])
  // Safety net if corrupted cycles ever existed in legacy data
  for (const node of byId.values()) {
    if (!visited.has(node.id)) {
      node.parentId = null
      walk(node, [], [])
      roots.push(node)
    }
  }

  return { tree: roots, flat, byId }
}

export function isDescendant(byId, candidateId, ancestorId) {
  if (!candidateId || !ancestorId) return false
  if (candidateId === ancestorId) return true
  const node = byId.get(ancestorId)
  return Boolean(node?.descendantIds?.includes(candidateId))
}

export function categoryScopeIds(byId, id) {
  const node = byId.get(id)
  if (!node) return new Set([id])
  return new Set([node.id, ...node.descendantIds])
}

export function levelBadge(depth = 0) {
  const labels = ['一级', '二级', '三级', '四级', '五级']
  return labels[depth] || `${depth + 1}级`
}

export function indentedLabel(node) {
  if (!node || !node.depth) return node?.name || ''
  return `${'　'.repeat(node.depth)}└ ${node.name}`
}
