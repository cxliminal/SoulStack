import { completedFocus, focusDay } from '../shared/focus-summary.mjs'
import { computePlanSummary } from '../shared/learning.mjs'
import { isCardDue } from '../shared/review-due.mjs'
import { normalizeSearch } from '../shared/search-query.mjs'

function planRecords() {
  return { stages: [], tasks: [], entries: [], cards: [], blockers: [], resources: [], sessions: [] }
}

function summarize(plan, records, today) {
  const { stages, tasks, entries, sessions, cards, blockers } = records
  return computePlanSummary(plan, stages, tasks, entries, sessions, today, { cards, blockers })
}

// The shell has already removed hidden and deleted records. A task belongs to a
// learning plan via learningPlanId, independently of its project or task list.
function collect(groups, live, sessions) {
  for (const item of live) {
    const group = groups.get(item.kind === 'task' ? item.learningPlanId : item.planId)
    if (!group) continue
    switch (item.kind) {
      case 'learningStage':
        group.stages.push(item)
        break
      case 'task':
        group.tasks.push(item)
        break
      case 'learningEntry':
        group.entries.push(item)
        break
      case 'learningCard':
        group.cards.push(item)
        break
      case 'learningBlocker':
        group.blockers.push(item)
        break
      case 'learningResource':
        group.resources.push(item)
        break
    }
  }
  for (const session of sessions) groups.get(session.planId)?.sessions.push(session)
}

export function learningOverview(live, focus, today) {
  const plans = live.filter((r) => r.kind === 'learningPlan')
  const groups = new Map(plans.map((plan) => [plan.id, planRecords()]))
  const sessions = completedFocus(focus)
  collect(groups, live, sessions)

  const loggedIds = new Set()
  const rows = plans.map((plan) => {
    const records = groups.get(plan.id)
    for (const entry of records.entries) {
      if (entry.focusSessionId) loggedIds.add(entry.focusSessionId)
    }
    return {
      plan,
      summary: summarize(plan, records, today),
      text: normalizeSearch([plan.title, plan.goal, plan.description].join(' ')),
      stages: records.stages.map((stage) => ({
        stage,
        text: normalizeSearch([stage.title, stage.goal].join(' ')),
      })),
    }
  })
  // Some entries refer to a timer that originally ran without a plan. Start
  // from sessions rather than entries so each timer only contributes once.
  const todayFocus = sessions.filter(
    (s) => (groups.has(s.planId) || loggedIds.has(s.id)) && focusDay(s) === today,
  )
  const cards = live.filter((r) => r.kind === 'learningCard')
  return {
    rows,
    todayFocus,
    cardCount: cards.length,
    dueCount: cards.filter((card) => isCardDue(card, today)).length,
    entryCount: live.filter((r) => r.kind === 'learningEntry').length,
    activeCount: plans.filter((plan) => plan.status === 'active').length,
  }
}

export function matchingPlans(rows, status, query) {
  const terms = normalizeSearch(query).split(' ').filter(Boolean)
  const results = []
  for (const row of rows) {
    if (status !== 'all' && row.plan.status !== status) continue
    const remaining = terms.filter((term) => !row.text.includes(term))
    if (!remaining.length) {
      results.push(row)
      continue
    }
    // All remaining words must describe the same stage we will open.
    const match = row.stages.find(({ text }) => remaining.every((term) => text.includes(term)))
    if (match) results.push({ ...row, stage: match.stage })
  }
  return results
}

export function planDetail(plan, live, focus, today) {
  const records = planRecords()
  const sessions = completedFocus(focus)
  collect(new Map([[plan.id, records]]), live, sessions)
  const { stages, entries, tasks, cards, resources, blockers } = records
  stages.sort((a, b) => a.ordinal - b.ordinal || String(a.createdAt).localeCompare(String(b.createdAt)))
  entries.sort(
    (a, b) =>
      String(b.studiedOn).localeCompare(String(a.studiedOn)) ||
      String(b.createdAt).localeCompare(String(a.createdAt)),
  )
  const byStage = new Map(stages.map((s) => [s.id, { tasks: [], entries: [] }]))
  const unstagedTasks = []
  for (const task of tasks) (byStage.get(task.learningStageId)?.tasks ?? unstagedTasks).push(task)
  for (const entry of entries) byStage.get(entry.stageId)?.entries.push(entry)
  const logged = new Set(entries.map((entry) => entry.focusSessionId).filter(Boolean))
  return {
    summary: summarize(plan, records, today),
    stages,
    byStage,
    unstagedTasks,
    planTasks: tasks,
    planEntries: entries,
    planCards: cards,
    planResources: resources,
    planBlockers: blockers,
    focusById: new Map(sessions.map((session) => [session.id, session])),
    unloggedFocus: records.sessions.filter((session) => !logged.has(session.id)),
  }
}
