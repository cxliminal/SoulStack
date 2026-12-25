// One confirmation covers the exact selection. Keep independent directory
// writes short so other actions can acquire the workspace lock between calls.
const requestSize = 200

export async function submitApprovals(ids, decision, proposals, submit, onProgress) {
  if (ids.length <= requestSize) return submit({ ids, decision })
  const independent = new Set()
  for (const p of proposals) {
    if (p.kind === 'note' && p.op === 'create' && !p.dependsOn && p.guards?.noteSource?.directory === true)
      independent.add(p.id)
  }
  // Never split a dependency group, or let duplicate IDs bypass server validation.
  for (const p of proposals) if (p.dependsOn) independent.delete(p.dependsOn)
  const regular = []
  const notes = []
  for (const id of ids) (independent.has(id) ? notes : regular).push(id)
  if (!notes.length || new Set(ids.map((id) => id.toLowerCase())).size !== ids.length)
    return submit({ ids, decision })

  const queue = regular.concat(notes)
  const outcomes = new Map()
  const affected = []
  let warning
  for (let start = 0; start < queue.length;) {
    const size = start === 0 && regular.length ? regular.length : requestSize
    const group = queue.slice(start, start + size)
    try {
      const reply = await submit({ ids: group, decision })
      if (reply.results.length !== group.length || reply.results.some((row, i) => row.id !== group[i]))
        throw new Error('审批回执不完整。')
      for (const row of reply.results) outcomes.set(row.id, row)
      for (const row of reply.affected || []) affected.push(row)
    } catch (error) {
      // The interrupted call might have committed. Never replay a decision.
      if (!start) throw new Error('审批结果未确认，请刷新后核对。' + (error?.status ? error.message : ''))
      warning = '审批中断，已收到 ' + start + ' 项回执。请刷新核对剩余项。'
      for (let i = start; i < queue.length; i++) {
        const id = queue[i]
        const error = i < start + group.length ? '审批结果未确认，请刷新核对。' : '审批中断，此项未提交。'
        outcomes.set(id, { id, skipped: true, error })
      }
      break
    }
    start += group.length
    onProgress?.(start)
  }
  return { results: ids.map((id) => outcomes.get(id)), affected, ...(warning && { warning }) }
}
