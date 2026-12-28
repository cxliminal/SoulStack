// Preserve server order inside every conversation and approval dependency.
// Rebuild once per snapshot instead of scanning every proposal for every turn.
export function indexProposals(proposals) {
  const byId = new Map()
  const byTurn = new Map()
  const pendingByTurn = new Map()
  const waitingByParent = new Map()
  function append(groups, key, item) {
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  for (const item of proposals) {
    byId.set(item.id, item)
    append(byTurn, item.conversationId, item)
    if (item.status === 'pending' || item.status === 'waiting')
      append(pendingByTurn, item.conversationId, item)
    if (item.status === 'waiting' && item.dependsOn) append(waitingByParent, item.dependsOn, item)
  }
  return { byId, byTurn, pendingByTurn, waitingByParent }
}
