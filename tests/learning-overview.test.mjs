import { test } from 'node:test'
import assert from 'node:assert/strict'
import { learningOverview, matchingPlans, planDetail } from '../client/learning-overview.mjs'
import { computePlanSummary } from '../shared/learning.mjs'
import { completedFocus } from '../shared/focus-summary.mjs'

const today = '2026-08-10'
const rust = { kind: 'learningPlan', id: 'a', title: 'Rust 编程', status: 'active', goal: '发布 CLI' }
const other = { kind: 'learningPlan', id: 'b', title: '英语', status: 'paused', description: '跟读 FM' }
const stages = [
  { kind: 'learningStage', id: 's2', planId: 'a', title: '并发', ordinal: 2, status: 'active' },
  {
    kind: 'learningStage',
    id: 's1',
    planId: 'a',
    title: '所有权',
    goal: '理解生命周期',
    ordinal: 1,
    status: 'completed',
  },
  { kind: 'learningStage', id: 's3', planId: 'b', title: '口语', ordinal: 1, status: 'active' },
]
const tasks = [
  {
    kind: 'task',
    id: 't1',
    learningPlanId: 'a',
    learningStageId: 's2',
    title: '练习',
    status: 'active',
    planDate: '2026-08-09',
  },
  { kind: 'task', id: 't2', learningPlanId: 'a', learningStageId: 'missing', status: 'completed' },
  { kind: 'task', id: 't3', learningPlanId: 'a', status: 'cancelled' },
  { kind: 'task', id: 't4', learningPlanId: 'b', status: 'active' },
  { kind: 'task', id: 't5', status: 'completed' },
]
const entries = [
  {
    kind: 'learningEntry',
    id: 'e1',
    planId: 'a',
    stageId: 's1',
    studiedOn: today,
    durationMinutes: 7,
    focusSessionId: 's',
  },
  {
    kind: 'learningEntry',
    id: 'e2',
    planId: 'a',
    studiedOn: '2026-08-09',
    durationMinutes: 8,
    focusSessionId: 'external',
  },
  { kind: 'learningEntry', id: 'e3', planId: 'missing', studiedOn: today, focusSessionId: 'orphan' },
]
const cards = [
  { kind: 'learningCard', planId: 'a', id: 'c1' },
  { kind: 'learningCard', planId: 'a', id: 'c2', suspended: true },
  { kind: 'learningCard', planId: 'b', id: 'c3', nextReviewDate: '2026-08-12' },
  { kind: 'learningCard', id: 'c4' },
]
const blockers = [{ kind: 'learningBlocker', id: 'b1', planId: 'a', status: 'open' }]
const live = [...tasks, other, ...entries, ...stages, ...cards, ...blockers, rust]
const session = { status: 'completed', endedAt: '2026-08-09T18:00:00Z', elapsedSeconds: 420 }
const focus = {
  recent: [
    { ...session, id: 's', planId: 'a' },
    { ...session, id: 'incomplete', planId: 'b', status: 'running' },
    { ...session, id: 'external' },
    { ...session, id: 'orphan' },
  ],
  older: [
    { ...session, id: 'another', planId: 'a' },
    { ...session, id: 'yesterday', planId: 'b', endedAt: '2026-08-09T03:00:00Z' },
  ],
}

test('overview groups unsorted rows without changing the summary or double counting linked focus history', () => {
  const view = learningOverview(live, focus, today)
  assert.deepEqual(
    view.rows.map(({ plan }) => plan),
    [other, rust],
  )
  for (const { plan, summary } of view.rows) {
    const expected = computePlanSummary(plan, stages, tasks, entries, completedFocus(focus), today, {
      cards,
      blockers,
    })
    assert.deepEqual(summary, expected)
    assert.deepEqual(planDetail(plan, live, focus, today).summary, expected)
  }
  assert.equal(view.rows[1].summary.totalMinutes, 22)
  assert.equal(view.activeCount, 1)
  assert.equal(view.cardCount, 4)
  assert.equal(view.dueCount, 2)
  assert.equal(view.entryCount, 3)
  assert.deepEqual(
    view.todayFocus.map((s) => s.id),
    ['s', 'external', 'another'],
  )
})

test('normalized search includes goals, descriptions and a matching stage in the same plan', () => {
  const { rows } = learningOverview(live, null, today)
  const match = (q, tab = 'active') =>
    matchingPlans(rows, tab, q).map(({ plan, stage }) => [plan.id, stage?.id])
  assert.deepEqual(match('　ＲｕＳＴ   ｃｌｉ   '), [['a', undefined]])
  assert.deepEqual(match('Rust 生命'), [['a', 's1']])
  assert.deepEqual(match('所有权'), [['a', 's1']])
  assert.deepEqual(match('跟读 fm', 'paused'), [['b', undefined]])
  assert.deepEqual(match('口语'), [])
  assert.deepEqual(match('口语', 'all'), [['b', 's3']])
  assert.deepEqual(match('并发 所有权'), [])
  assert.deepEqual(match('英语 CLI', 'all'), [])
  assert.deepEqual(match('  ', 'all'), [
    ['b', undefined],
    ['a', undefined],
  ])
})

test('plan details order stages, keep unassigned tasks, and include only unlogged sessions in the timeline', () => {
  const info = planDetail(rust, live, focus, today)
  assert.deepEqual(
    info.stages.map((stage) => stage.id),
    ['s1', 's2'],
  )
  assert.deepEqual(info.byStage.get('s1').entries, [entries[0]])
  assert.deepEqual(info.byStage.get('s2').tasks, [tasks[0]])
  assert.deepEqual(info.unstagedTasks, [tasks[1], tasks[2]])
  assert.equal(info.focusById.get('external').elapsedSeconds, 420)
  assert.deepEqual(
    info.unloggedFocus.map((s) => s.id),
    ['another'],
  )
  assert.deepEqual(planDetail(other, [other], null, today).stages, [])
})

test('indexing scales with the task count and filtering never rescans tasks', () => {
  let reads = 0
  const plans = Array.from({ length: 80 }, (_, i) => ({ ...rust, id: 'plan-' + i }))
  const work = plans.map((plan, i) => ({
    kind: 'task',
    status: 'active',
    id: 'task-' + i,
    get learningPlanId() {
      reads++
      return plan.id
    },
  }))
  const { rows } = learningOverview([...plans, ...work], null, today)
  const indexed = reads
  assert.ok(indexed > 0 && indexed <= work.length * 4, 'tasks must not be scanned once per plan')
  for (const query of ['R', 'Ru', 'Rus', 'Rust']) {
    assert.equal(matchingPlans(rows, 'active', query).length, plans.length)
  }
  assert.equal(reads, indexed)
})
