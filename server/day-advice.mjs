import { zone } from './db.mjs'
import { earliestScheduleTime, planningSnapshot, reserveFixedStarts } from './planning.mjs'
import { analyzeDay, scheduleTasks } from '../shared/planning.mjs'
import { daySchedule, prioritizeDay } from '../shared/day-agenda.mjs'
import { delayDays } from '../shared/task-status.mjs'

function titleOf(task) {
  const text = Array.from(task.title.replace(/\s+/gu, ' ').trim())
  return text.length > 60 ? text.slice(0, 59).join('') + '…' : text.join('')
}

function planDay(time, offset) {
  const local = time.setZone(zone)
  const today = local.toISODate()
  const date = local.plus({ days: offset }).toISODate()
  return { local, today, date, label: date === today ? '今天' : '明天' }
}

function explain(task, { today, date, label }, booked) {
  const reasons = []
  if (task.dueDate && task.dueDate < today) reasons.push(task.dueDate + ' 已过截止日')
  else if (task.dueDate === today) reasons.push('今天截止')
  else if (task.dueDate === date) reasons.push(label + '截止')
  if (task.planDate && task.planDate < today && !(task.dueDate && task.dueDate < today))
    reasons.push('比计划晚 ' + delayDays(task, today) + ' 天')
  if (task.priority === 'high') reasons.push('高优先级')
  if (task.planDate === date && task.planTime) reasons.push(task.planTime + ' 计划开始')
  else if (task.remindAt?.startsWith(date)) reasons.push(task.remindAt.slice(11, 16) + ' 提醒')
  if (task.estimateMinutes) reasons.push('预计 ' + task.estimateMinutes + ' 分钟')
  if (task.estimateMinutes && task.planDate && task.planDate !== date && !booked.has(task.id)) {
    if (task.planDate < today) reasons.push('原计划已过，调整计划日后才能排入' + label)
    else if (task.planDate === today) reasons.push('今天已安排，明天不重复排程')
    else reasons.push('已计划在 ' + task.planDate + '，' + label + '不重复安排')
  }
  return reasons.join('，')
}

// Store the original order and reasons. A later rename or a new day must not
// turn a historical answer into a fresh recommendation.
function buildDayPlan(tasks, calendar, day) {
  const { local, today, date, label } = day
  // Only the actual current day carries overdue tasks. Looking ahead must
  // not assume today's work will still be unfinished tomorrow.
  const items = daySchedule(tasks, today).byDate.get(date) || []
  const top = prioritizeDay(items, date, today).slice(0, 3)
  const { blocks, booked, assumedMinutes } = reserveFixedStarts(
    { hours: calendar.hours, blocks: calendar.blocks?.filter((b) => b.date === date) },
    items.filter((task) => task.planDate === date),
  )
  const context = { ...calendar, blocks, now: local.toISO() }
  const plan = analyzeDay({ ...context, date })
  const when = date === today ? label : label + '（' + date + '）'
  const headline = top.length
    ? when +
      (date === today ? '还有 ' : '有 ') +
      items.length +
      ' 项待办' +
      (items.length > top.length ? '，建议先处理这 ' + top.length + ' 项。' : '。')
    : when + '没有未完成的计划、到期或提醒事项。'
  const priorities = top.map((task) => ({
    id: task.id,
    title: titleOf(task),
    reason: explain(task, day, booked),
  }))
  let suggestion
  const lines = []
  const overlaps = plan.conflicts.filter((pair) => date !== today || pair.end > local.toFormat('HH:mm'))
  if (overlaps.length) {
    const first = overlaps[0]
    lines.push(
      '有 ' + overlaps.length + ' 处日程重叠，请先核对 ' + first.start + '–' + first.end + ' 的安排。',
    )
  }
  if (!plan.working) lines.push('按你的工作日设置，' + label + '是休息日。')
  else if (!plan.freeMinutes) lines.push(label + '的工作时段已经没有空档。')
  else {
    const slots = plan.free.slice(0, 2).map(({ start, end }) => start + '–' + end)
    lines.push('工作时段还剩 ' + plan.freeMinutes + ' 分钟空档，最近可用 ' + slots.join('、') + '。')
    const longest = Math.max(...plan.free.map((slot) => slot.minutes))
    const candidates = top.filter(
      (task) =>
        !booked.has(task.id) && task.estimateMinutes > 0 && (!task.planDate || task.planDate === date),
    )
    if (candidates.length) {
      const {
        scheduled: [slot],
      } = scheduleTasks({
        ...context,
        from: date,
        today,
        now: earliestScheduleTime(local),
        tasks: candidates,
        suggestions: candidates.map(({ id }) => ({ taskId: id })),
      })
      if (slot) {
        lines.push('建议在 ' + slot.start + '–' + slot.end + ' 处理「' + titleOf(slot) + '」。')
        suggestion = {
          taskId: slot.taskId,
          taskVersion: candidates.find((task) => task.id === slot.taskId).version,
          preferencesVersion: calendar.preferencesVersion,
          start: slot.start,
          end: slot.end,
        }
      }
    }
    const tooLong = candidates.find((task) => task.estimateMinutes > longest)
    if (tooLong) lines.push('「' + titleOf(tooLong) + '」需要的时间超过最长空档，建议拆成几步。')
  }
  if (assumedMinutes) lines.push('未估时的定点待办按每项 ' + assumedMinutes + ' 分钟预留。')
  return {
    date,
    generatedOn: today,
    time: local.toFormat('HH:mm'),
    headline,
    priorities,
    details: lines,
    ...(suggestion && { slot: suggestion }),
    footer: suggestion
      ? '按本地待办、日历时间块和会议计算，确认后才写入。'
      : '按本地待办、日历时间块和会议计算，未修改日程。',
  }
}

function asText({ headline, priorities, details, footer }) {
  return [
    headline,
    ...priorities.map(({ title, reason }, i) => i + 1 + '. ' + title + (reason ? '（' + reason + '）' : '')),
    ...details,
    footer,
  ].join('\n')
}

export function summarizeDay(tasks, calendar, time, offset = 0) {
  return asText(buildDayPlan(tasks, calendar, planDay(time, offset)))
}

export async function dayAdvice(db, now, offset = 0) {
  const day = planDay(now, offset)
  const { date, today } = day
  // Fetch only the task fields needed for this answer. No model, workspace
  // files, note contents, descriptions or attachments are needed.
  const { rows } = await db.query(
    `SELECT t.id, t.version, t.title, t.status, t.priority, t."planDate", t."planTime", t."dueDate", t."estimateMinutes",
            to_char(r."scheduledAt" AT TIME ZONE $2, 'YYYY-MM-DD"T"HH24:MI') AS "remindAt"
     FROM tasks t LEFT JOIN reminders r ON r."taskId" = t.id AND r.status <> 'void'
     WHERE t."deletedAt" IS NULL AND t.status = 'active'
       AND (t."planDate" = $1 OR t."dueDate" = $1 OR (r."scheduledAt" AT TIME ZONE $2)::date = $1
            OR ($3::boolean AND (t."planDate" < $1 OR t."dueDate" < $1)))
     ORDER BY t."createdAt" DESC, t.id`,
    [date, zone, date === today],
  )
  const dayPlan = buildDayPlan(rows, await planningSnapshot(db, date), day)
  return { dayPlan, summary: asText(dayPlan) }
}
