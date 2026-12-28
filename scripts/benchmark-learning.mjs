import assert from 'node:assert/strict'
import { learningOverview, matchingPlans } from '../client/learning-overview.mjs'
import { computePlanSummary } from '../shared/learning.mjs'
// Run with node scripts/benchmark-learning.mjs. Measure data preparation
// separately from rendering. All inputs are synthetic, with no DB or browser.
const today = '2026-12-22'
const live = []
for (let i = 0; i < 200; i++) {
  const id = 'plan' + i
  const shard = i % 4
  live.push({
    kind: 'learningPlan',
    id,
    status: 'active',
    title: ['工程实践', '工程设计', '阅读计划', '复习进阶'][shard] + ' ' + i,
    goal: '完成作品 ' + i,
  })
  for (let j = 0; j < 3; j++) {
    live.push({
      kind: 'learningStage',
      planId: id,
      id: id + '-s' + j,
      status: j ? 'active' : 'completed',
      ordinal: j,
      title: '阶段 ' + j,
    })
    live.push({
      kind: 'learningEntry',
      planId: id,
      stageId: id + '-s' + j,
      id: id + '-e' + j,
      studiedOn: '2026-12-20',
      durationMinutes: 10,
    })
  }
  for (let j = 0; j < 20; j++)
    live.push({
      kind: 'task',
      id: id + '-t' + j,
      learningPlanId: id,
      learningStageId: id + '-s' + (j % 3),
      title: '练习 ' + j,
      status: j % 4 ? 'active' : 'completed',
    })
  live.push({
    kind: 'learningCard',
    id: id + '-card',
    planId: id,
    nextReviewDate: '2026-12-21',
    title: '概念',
  })
}
const queries = [
  '',
  '工',
  '工程',
  '工程实',
  '工程实践',
  '工程实',
  '工程',
  '工',
  '',
  '复',
  '复习',
  '复习进',
  '复习进阶',
  '复习',
  '复',
  '',
]
// Reference implementation: scan the workspace and summarize matching plans
// on each keystroke. These queries have identical results under both matchers.
function before() {
  return queries.map((query) => {
    const plans = live.filter((r) => r.kind === 'learningPlan')
    const stages = live.filter((r) => r.kind === 'learningStage')
    const tasks = live.filter((r) => r.kind === 'task')
    const entries = live.filter((r) => r.kind === 'learningEntry')
    const cards = live.filter((r) => r.kind === 'learningCard')
    const blockers = live.filter((r) => r.kind === 'learningBlocker')
    const q = query.toLowerCase().trim()
    const filtered = plans.filter(
      (p) =>
        p.status === 'active' &&
        (!q || [p.title, p.goal, p.description].some((s) => s?.toLowerCase().includes(q))),
    )
    return filtered.map((p) => [
      p.id,
      computePlanSummary(p, stages, tasks, entries, [], today, { cards, blockers }),
    ])
  })
}
function after() {
  const { rows } = learningOverview(live, null, today)
  return queries.map((q) => matchingPlans(rows, 'active', q).map((row) => [row.plan.id, row.summary]))
}
const variants = { before, after }
const base = before()
assert.deepEqual(after(), base)
for (let i = 0; i < 4; i++) {
  after()
  before()
}
const samples = { before: [], after: [] }
for (let round = 0; round < 11; round++) {
  const order = round % 2 ? ['after', 'before'] : ['before', 'after']
  for (const v of order) {
    const at = performance.now()
    const value = variants[v]()
    const elapsed = performance.now() - at
    samples[v].push(+elapsed.toFixed(2))
    assert.deepEqual(value, base)
  }
}
const median = Object.fromEntries(
  Object.entries(samples).map(([k, values]) => [
    k,
    values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)],
  ]),
)
const count = (kind) => live.filter((record) => record.kind === kind).length
console.log(
  JSON.stringify(
    {
      engine: process.version,
      unit: 'ms',
      plans: count('learningPlan'),
      tasks: count('task'),
      stages: count('learningStage'),
      entries: count('learningEntry'),
      cards: count('learningCard'),
      queries,
      count: base.flat().length,
      samples,
      median,
    },
    null,
    2,
  ),
)
