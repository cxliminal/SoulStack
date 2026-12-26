import { DateTime } from 'luxon'
import { local, zone } from './db.mjs'
import { records } from './store.mjs'
import { birthdayState } from './birthdays.mjs'
import { isCardDue } from '../shared/spaced-repetition.mjs'
import { TIME_WINDOW_LABELS } from '../shared/automations.mjs'
import { taskDelayDate, taskStatus, taskStatusInfo } from '../shared/task-status.mjs'

function isoInZone(ts) {
  if (!ts) return null
  return DateTime.fromJSDate(new Date(ts), { zone }).toISODate()
}

export function resolveWindow(timeWindow = 'today', now = local()) {
  const dt = now instanceof Date ? DateTime.fromJSDate(now, { zone }) : now.setZone(zone)
  const today = dt.toISODate()
  let fromDate = today
  let toDate = today
  if (timeWindow === 'report_cycle') {
    if (dt.day === dt.daysInMonth) timeWindow = 'this_month'
    else if (dt.weekday === 7) timeWindow = 'this_week'
    else if (dt.weekday === 6) return { key: timeWindow, today, skip: true }
    else timeWindow = 'today'
  }

  switch (timeWindow) {
    case 'yesterday': {
      const d = dt.minus({ days: 1 }).toISODate()
      fromDate = d
      toDate = d
      break
    }
    case 'last_7_days':
      fromDate = dt.minus({ days: 6 }).toISODate()
      toDate = today
      break
    case 'this_week':
      fromDate = dt.startOf('week').toISODate()
      toDate = dt.endOf('week').toISODate()
      break
    case 'last_week': {
      const prev = dt.minus({ weeks: 1 })
      fromDate = prev.startOf('week').toISODate()
      toDate = prev.endOf('week').toISODate()
      break
    }
    case 'this_month':
      fromDate = dt.startOf('month').toISODate()
      toDate = dt.endOf('month').toISODate()
      break
    case 'last_month': {
      const prev = dt.minus({ months: 1 })
      fromDate = prev.startOf('month').toISODate()
      toDate = prev.endOf('month').toISODate()
      break
    }
    case 'this_year':
      fromDate = dt.startOf('year').toISODate()
      toDate = dt.endOf('year').toISODate()
      break
    case 'all_active':
      fromDate = '1970-01-01'
      toDate = '2999-12-31'
      break
    default:
      fromDate = today
      toDate = today
  }

  const label =
    timeWindow === 'all_active'
      ? '全部活跃记录'
      : `${TIME_WINDOW_LABELS[timeWindow] || '今天'}（${fromDate === toDate ? fromDate : `${fromDate} ~ ${toDate}`}）`

  return { key: timeWindow, fromDate, toDate, today, label }
}

// Give each category a slot before filling the remaining space. A large task backlog
// must not remove all sources from the other reports requested in the same rule.
function balancedSources(items, limit) {
  const groups = new Map()
  for (const item of items) {
    const key = item.kind === 'task' ? item.badge : item.kind
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  const selected = []
  for (let i = 0; selected.length < limit; i++) {
    const start = selected.length
    for (const group of groups.values()) {
      if (group[i]) selected.push(group[i])
      if (selected.length === limit) break
    }
    if (start === selected.length) break
  }
  return selected
}

const inRange = (iso, win) => Boolean(iso && iso >= win.fromDate && iso <= win.toDate)

export async function buildAutomationSnapshot(
  db,
  { dataScopes = ['tasks', 'projects', 'learning'], timeWindow = 'today' },
  now = local(),
) {
  const scopes = new Set(dataScopes)
  const win = resolveWindow(timeWindow, now)
  if (win.skip) return { window: win, metrics: {}, sourceLinks: [], records: [], memories: [], allLive: [] }
  const allLive = (await records(db)).filter((r) => !r.deletedAt && !r.hidden)
  const metrics = {}
  const sources = []
  const contextRecords = []
  const seenLink = new Set()
  const addLink = (r, badge = '', date = null) => {
    if (!r || seenLink.has(r.id)) return
    seenLink.add(r.id)
    sources.push({
      id: r.id,
      kind: r.kind,
      title: r.title,
      status: r.status || null,
      badge,
      date,
    })
  }

  if (scopes.has('tasks')) {
    const tasks = allLive.filter((r) => r.kind === 'task')
    // Strictly group completions by actual completedAt date in Beijing time
    const completedInWindow = tasks.filter(
      (t) => t.status === 'completed' && inRange(isoInZone(t.completedAt), win),
    )
    const plannedInWindow = tasks.filter(
      (t) =>
        t.status !== 'cancelled' &&
        (inRange(t.planDate, win) || inRange(t.dueDate, win) || inRange(t.remindAt?.slice(0, 10), win)),
    )
    const cancelledInWindow = tasks.filter(
      (t) => t.status === 'cancelled' && inRange(isoInZone(t.cancelledAt), win),
    )
    const overdue = tasks.filter((t) => taskStatus(t, win.today) === 'delayed')
    // The prior plan-only metric is now a subset of overdueOpen.
    const pastPlan = overdue.filter((t) => !t.dueDate || t.dueDate >= win.today)
    const activeToday = tasks.filter(
      (t) =>
        t.status === 'active' &&
        (t.planDate === win.today || t.dueDate === win.today || t.remindAt?.slice(0, 10) === win.today),
    )
    metrics.tasks = {
      completedInWindow: completedInWindow.length,
      plannedInWindow: plannedInWindow.length,
      cancelledInWindow: cancelledInWindow.length,
      overdueOpen: overdue.length,
      pastPlanOpen: pastPlan.length,
      notStarted: tasks.filter((t) => taskStatus(t, win.today) === 'notStarted').length,
      inProgress: tasks.filter((t) => taskStatus(t, win.today) === 'inProgress').length,
      activeToday: activeToday.length,
      totalOpen: tasks.filter((t) => t.status === 'active').length,
    }
    for (const t of overdue.slice(0, 8)) {
      addLink(t, '已延误', taskDelayDate(t))
      contextRecords.push(t)
    }
    for (const t of activeToday.filter((t) => taskStatus(t, win.today) !== 'delayed').slice(0, 8)) {
      addLink(t, '今日待办', win.today)
      contextRecords.push(t)
    }
    for (const t of completedInWindow.slice(0, 8)) {
      addLink(t, '已完成', isoInZone(t.completedAt))
      contextRecords.push(t)
    }
  }

  if (scopes.has('projects')) {
    const projects = allLive.filter((r) => r.kind === 'project')
    const milestones = allLive.filter((r) => r.kind === 'milestone')
    const activeProjects = projects.filter((p) => p.status === 'active')
    const completedProjects = projects.filter(
      (p) => p.status === 'completed' && inRange(isoInZone(p.completedAt), win),
    )
    const completedMilestones = milestones.filter(
      (m) => m.status === 'completed' && inRange(isoInZone(m.completedAt), win),
    )
    metrics.projects = {
      active: activeProjects.length,
      completedInWindow: completedProjects.length,
      milestonesCompletedInWindow: completedMilestones.length,
    }
    for (const milestone of completedMilestones.slice(0, 4)) {
      addLink(milestone, '已完成里程碑', isoInZone(milestone.completedAt))
      contextRecords.push(milestone)
    }
    for (const p of [...activeProjects.slice(0, 6), ...completedProjects.slice(0, 4)]) {
      addLink(p, p.status === 'completed' ? '已完成项目' : '进行中项目', p.dueDate)
      contextRecords.push(p)
    }
  }

  if (scopes.has('learning')) {
    const plans = allLive.filter((r) => r.kind === 'learningPlan')
    const stages = allLive.filter((r) => r.kind === 'learningStage')
    const entries = allLive.filter((r) => r.kind === 'learningEntry')
    const cards = allLive.filter((r) => r.kind === 'learningCard')
    const blockers = allLive.filter((r) => r.kind === 'learningBlocker')
    const resources = allLive.filter((r) => r.kind === 'learningResource')

    const entriesInWindow = entries.filter((e) => inRange(e.studiedOn, win))
    const loggedFocusIds = new Set(entries.map((e) => e.focusSessionId).filter(Boolean))
    const { rows: focusRows } = await db.query(
      `SELECT id, "planId", "elapsedSeconds", "endedAt", "startedAt"
       FROM focus_sessions WHERE status='completed'
         AND ("planId"=ANY($1::uuid[]) OR id=ANY($2::uuid[]))`,
      [plans.map((p) => p.id), [...loggedFocusIds]],
    )
    const focusInWindow = focusRows.filter((s) => inRange(isoInZone(s.endedAt || s.startedAt), win))
    const unloggedFocusInWindow = focusInWindow.filter(
      (s) => !loggedFocusIds.has(s.id) && s.elapsedSeconds >= 60,
    )
    const studyMinutes =
      entriesInWindow.reduce((sum, e) => sum + (e.durationMinutes || 0), 0) +
      unloggedFocusInWindow.reduce((sum, s) => sum + Math.max(1, Math.round(s.elapsedSeconds / 60)), 0)

    const { rows: reviewRows } = await db.query(
      `SELECT id, "planId", rating, "reviewedOn"
       FROM learning_card_reviews
       WHERE "reviewedOn" >= $1 AND "reviewedOn" <= $2`,
      [win.fromDate, win.toDate],
    )
    const recalled = reviewRows.filter((r) => r.rating !== 'again').length
    const recallRate = reviewRows.length ? Math.round((recalled / reviewRows.length) * 100) : null
    const dueCardsToday = cards.filter((c) => isCardDue(c, win.today))
    const openBlockers = blockers.filter((b) => b.status === 'open')
    const stagesCompletedInWindow = stages.filter(
      (s) => s.status === 'completed' && inRange(isoInZone(s.completedAt), win),
    )

    // Detect stalled active plans (>= 3 days since last entry/focus)
    const activePlans = plans.filter((p) => p.status === 'active')
    const lastStudy = new Map()
    const noteStudy = (planId, day) => {
      if (planId && day && day <= win.today && day > (lastStudy.get(planId) || '')) lastStudy.set(planId, day)
    }
    for (const entry of entries) noteStudy(entry.planId, entry.studiedOn)
    for (const focus of focusRows) {
      if (focus.elapsedSeconds >= 60) noteStudy(focus.planId, isoInZone(focus.endedAt || focus.startedAt))
    }
    const threshold = DateTime.fromISO(win.today, { zone }).minus({ days: 3 }).toISODate()
    const stalledPlans = activePlans.filter((plan) => {
      const since = lastStudy.get(plan.id) || isoInZone(plan.createdAt)
      return since && since <= threshold && (!plan.startDate || plan.startDate <= threshold)
    })

    metrics.learning = {
      activePlans: activePlans.length,
      stalledPlans: stalledPlans.length,
      stagesCompletedInWindow: stagesCompletedInWindow.length,
      entriesInWindow: entriesInWindow.length,
      studyMinutesInWindow: studyMinutes,
      focusSessionsInWindow: focusInWindow.length,
      dueCardsToday: dueCardsToday.length,
      reviewsInWindow: reviewRows.length,
      recallRateInWindow: recallRate,
      openBlockers: openBlockers.length,
      activeResources: resources.filter((r) => r.status === 'in_progress').length,
    }
    const stalledIds = new Set(stalledPlans.map((p) => p.id))
    const prioritizedPlans = [...stalledPlans, ...activePlans.filter((p) => !stalledIds.has(p.id))]
    for (const p of prioritizedPlans.slice(0, 6)) {
      const stalled = stalledIds.has(p.id)
      addLink(p, stalled ? '学习计划（停滞）' : '学习计划', p.targetDate)
      contextRecords.push({ ...p, stalled, lastStudiedOn: lastStudy.get(p.id) || null })
    }
    for (const b of openBlockers.slice(0, 5)) {
      addLink(b, '待解决卡点', null)
      contextRecords.push(b)
    }
    for (const e of entriesInWindow.slice(0, 5)) {
      addLink(e, '学习记录', e.studiedOn)
      contextRecords.push(e)
    }
  }

  if (scopes.has('people')) {
    const people = allLive.filter((r) => r.kind === 'person')
    const bState = await birthdayState(
      db,
      allLive,
      now instanceof Date ? DateTime.fromJSDate(now, { zone }) : now,
    )
    const today = DateTime.fromISO(win.today, { zone })
    const upcomingBirthdays = []
    const seenPeople = new Set()
    for (const birthday of bState.birthdays) {
      if (!birthday.nextBirthday || seenPeople.has(birthday.personId)) continue
      const daysUntil = DateTime.fromISO(birthday.nextBirthday, { zone }).diff(today, 'days').days
      if (daysUntil < 0 || daysUntil > 14) continue
      upcomingBirthdays.push({ personId: birthday.personId, nextDate: birthday.nextBirthday, daysUntil })
      seenPeople.add(birthday.personId)
    }
    metrics.people = {
      totalContacts: people.length,
      upcomingBirthdays14d: upcomingBirthdays.length,
    }
    for (const b of upcomingBirthdays.slice(0, 8)) {
      const person = people.find((p) => p.id === b.personId)
      if (person) {
        addLink(person, `生日（${b.daysUntil === 0 ? '今天' : `${b.daysUntil} 天后`}）`, b.nextDate)
        contextRecords.push({
          kind: 'person',
          id: person.id,
          title: person.title,
          organization: person.organization,
          upcomingBirthday: `${b.nextDate}（${b.daysUntil === 0 ? '今天' : `${b.daysUntil} 天后`}）`,
        })
      }
    }
  }

  let memories = []
  if (scopes.has('memory')) {
    memories = allLive
      .filter(
        (r) =>
          r.kind === 'memory' &&
          r.status === 'confirmed' &&
          (!r.validFrom || r.validFrom <= win.today) &&
          (!r.validUntil || r.validUntil >= win.today),
      )
      .slice(0, 6)
      .map((m) => ({ kind: 'memory', id: m.id, title: m.title, tags: m.tags, scope: m.scope }))
  }

  if (scopes.has('receipts')) {
    const { rows } = await db.query(
      `SELECT actor, count(*)::int AS count
       FROM receipts
       WHERE ("createdAt" AT TIME ZONE 'Asia/Shanghai')::date >= $1
         AND ("createdAt" AT TIME ZONE 'Asia/Shanghai')::date <= $2
       GROUP BY actor`,
      [win.fromDate, win.toDate],
    )
    const counts = { manual: 0, ai: 0, system: 0 }
    for (const row of rows) if (row.actor in counts) counts[row.actor] = row.count
    metrics.receipts = {
      totalInWindow: counts.manual + counts.ai + counts.system,
      ...counts,
    }
  }

  // Deduplicate & trim context records (max 24 records for model efficiency)
  const uniqueRecords = []
  const byId = new Map(contextRecords.map((r) => [r.id, r]))
  const sourceLinks = balancedSources(sources, 40)
  for (const link of sourceLinks) {
    const r = byId.get(link.id)
    if (!r) continue
    uniqueRecords.push({
      id: r.id,
      kind: r.kind,
      title: r.title,
      status: r.status,
      ...(r.kind === 'task' && { ...taskStatusInfo(r, win.today), inProgress: !!r.inProgress }),
      planDate: r.planDate,
      dueDate: r.dueDate,
      completedAt: r.completedAt ? isoInZone(r.completedAt) : undefined,
      remindAt: r.remindAt,
      targetDate: r.targetDate,
      goal: r.goal?.slice(0, 140),
      description: r.description?.slice(0, 180),
      detail: r.detail?.slice(0, 180),
      planId: r.planId,
      ...(scopes.has('learning') ? { learningPlanId: r.learningPlanId } : {}),
      stalled: r.stalled,
      lastStudiedOn: r.lastStudiedOn,
      studiedOn: r.studiedOn,
      durationMinutes: r.durationMinutes,
      priority: r.priority,
      repeatRule: r.repeatRule,
      seriesActive: r.seriesActive,
      upcomingBirthday: r.upcomingBirthday,
    })
    if (uniqueRecords.length >= 24) break
  }

  return {
    window: win,
    metrics,
    sourceLinks,
    records: uniqueRecords,
    memories,
    allLive,
  }
}
