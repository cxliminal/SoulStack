// Offer a recording only for scheduled conversations. Never infer a meeting
// from a due date, a programme running on the Mac, or the user's location.
const minute = 60_000
const titles = /例会|周会|晨会|开会|评审会|视频会|会议|面试|访谈|\bmeeting\b/i
const tags = new Set(['会议', '面试', '访谈'])

export function meetingWindow({ records = [], timeBlocks = [], meetings = [] }, now, dismissed = []) {
  const reserved = new Map(timeBlocks.filter((b) => b.taskId && !b.deletedAt).map((b) => [b.taskId, b]))
  const linked = new Set(
    meetings.filter((m) => !m.deletedAt && m.taskId && m.status !== 'cancelled').map((m) => m.taskId),
  )
  const invites = []
  let next = Infinity
  for (const task of records) {
    if (
      task.kind !== 'task' ||
      task.hidden ||
      task.deletedAt ||
      task.status !== 'active' ||
      task.autoRemind === false ||
      linked.has(task.id)
    )
      continue
    const block = reserved.get(task.id)
    const clock = block?.start || task.planTime
    const date = block?.date || task.planDate
    if (!clock || !date || (!titles.test(task.title) && !task.tags?.some((tag) => tags.has(tag)))) continue
    const at = Date.parse(date + 'T' + clock + '+08:00')
    const end = block?.end ? Date.parse(date + 'T' + block.end + '+08:00') : Infinity
    const until = Math.min(at + 15 * minute, end)
    if (!Number.isFinite(until) || until <= at || now >= until) continue
    const key = task.id + '-' + at
    if (dismissed.includes(key)) continue
    const opens = at - 5 * minute
    if (now < opens) {
      next = Math.min(next, opens)
      continue
    }
    const started = at <= now
    invites.push({ key, task, clock: clock.slice(0, 5), at, started })
    next = Math.min(next, started ? until : at)
  }
  invites.sort((a, b) => a.at - b.at)
  return { invites, nextAt: Number.isFinite(next) ? next : null }
}

export function upcomingMeetings(data, now = Date.now()) {
  return meetingWindow(data, now).invites
}
