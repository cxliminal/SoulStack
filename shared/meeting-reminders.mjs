// Offer a recording only for scheduled conversations. Never infer a meeting
// from a due date, a programme running on the Mac, or the user's location.
export function upcomingMeetings({ records = [], timeBlocks = [], meetings = [] }, now = Date.now()) {
  const reserved = new Map(timeBlocks.filter((b) => b.taskId && !b.deletedAt).map((b) => [b.taskId, b]))
  const linked = new Set(
    meetings.filter((m) => !m.deletedAt && m.taskId && m.status !== 'cancelled').map((m) => m.taskId),
  )
  return records
    .flatMap((task) => {
      if (
        task.kind !== 'task' ||
        task.deletedAt ||
        task.status !== 'active' ||
        task.autoRemind === false ||
        linked.has(task.id)
      )
        return []
      if (
        !task.tags?.some((t) => ['会议', '面试', '访谈'].includes(t)) &&
        !/例会|周会|晨会|开会|评审会|视频会|会议|面试|访谈|\bmeeting\b/i.test(task.title)
      )
        return []
      const block = reserved.get(task.id)
      const clock = block?.start || task.planTime
      const date = block?.date || task.planDate
      if (!clock || !date) return []
      const at = Date.parse(date + 'T' + clock + '+08:00')
      const end = block?.end ? Date.parse(date + 'T' + block.end + '+08:00') : at + 15 * 60000
      if (!Number.isFinite(at) || now < at - 5 * 60000 || now >= Math.min(at + 15 * 60000, end)) return []
      return [{ key: task.id + '-' + at, task, clock: clock.slice(0, 5), at, started: at <= now }]
    })
    .sort((a, b) => a.at - b.at)
}
