// Build this once for the visible workspace. Searching, changing views and
// dragging a card can then read each project's progress in constant time.
export function indexProjectProgress(tasks, milestones) {
  const result = new Map()
  function entry(id) {
    let value = result.get(id)
    if (!value) {
      value = { total: 0, done: 0, milestones: 0, firstDate: null, lastDate: null }
      result.set(id, value)
    }
    return value
  }
  for (const task of tasks) {
    if (!task.projectId) continue
    const stats = entry(task.projectId)
    stats.total++
    if (task.status === 'completed') stats.done++
    for (const date of [task.planDate, task.dueDate]) {
      if (!date) continue
      if (!stats.firstDate || date < stats.firstDate) stats.firstDate = date
      if (!stats.lastDate || date > stats.lastDate) stats.lastDate = date
    }
  }
  for (const milestone of milestones) {
    if (milestone.projectId) entry(milestone.projectId).milestones++
  }
  return result
}
