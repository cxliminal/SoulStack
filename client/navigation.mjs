// Only opaque entry IDs survive a reload. Forms and chosen records stay in
// memory. An external site earlier in browser history is never a Back target.
export function createNavigation(path, go) {
  const entries = new Map()
  const keyName = 'soulstack.route-order.v1'
  let order = []
  try {
    const saved = JSON.parse(sessionStorage.getItem(keyName))
    if (Array.isArray(saved) && saved.includes(history.state?.soulEntry)) order = saved
  } catch {}
  let current, pending
  function visit(replace = false) {
    const route = path()
    const previous = current
    const saved = history.state?.soulEntry
    const position = order.indexOf(saved)
    const restored = entries.get(saved)
    if (!replace && position >= 0 && (!restored || restored.route === route)) {
      current = restored || { key: saved, route, parent: order[position - 1], meta: null, memory: {} }
    } else {
      const key = crypto.randomUUID()
      const index = order.indexOf(previous?.key)
      if (replace && index >= 0) order[index] = key
      else order = [...order.slice(0, index + 1), key].slice(-500)
      current = {
        key,
        route,
        parent: order[order.indexOf(key) - 1],
        meta: pending?.route === route ? pending.meta : null,
        memory: {},
      }
      try {
        history.replaceState({ ...history.state, soulEntry: key }, '')
        sessionStorage.setItem(keyName, JSON.stringify(order))
      } catch {
        // Private browsing and rapid navigation may restrict storage.
      }
    }
    entries.set(current.key, current)
    if (entries.size > 100) entries.delete(entries.keys().next().value)
    pending = null
    return current
  }
  // A view switch updates the deep link without adding a history stop
  // or losing this visit's filters, selection and scroll positions.
  function replaceRoute(entry, route) {
    if (entry !== current || entry.route === route || path() !== entry.route) return current
    history.replaceState(history.state, '', '#' + route)
    current = { ...current, route }
    entries.set(current.key, current)
    return current
  }
  function open(route, meta) {
    if (route === path() && route === current.route) {
      current = { ...current, meta }
      entries.set(current.key, current)
      return current
    }
    pending = { route, meta }
    go(route)
    return null
  }
  function back(entry, fallback = 'today') {
    queueMicrotask(() => {
      if (entry !== current || path() !== entry.route) return
      if (entries.has(entry.parent) && history.state?.soulEntry === entry.key) history.back()
      else go(fallback)
    })
  }
  function canMove(step) {
    const i = order.indexOf(current?.key)
    return i !== -1 && !!order[i + step] && history.state?.soulEntry === current.key
  }
  function move(step) {
    if (!canMove(step) || document.querySelector('dialog[open],.focus-overlay,[data-page-surface="true"]'))
      return
    history.go(step)
  }
  const parent = (entry) => entries.get(entry.parent)
  const hasQuickDrafts = () => [...entries.values()].some((entry) => entry.memory.quickDrafts?.hasDrafts())
  return { visit, open, back, parent, canMove, move, replaceRoute, hasQuickDrafts }
}
