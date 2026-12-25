import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TASK_STATE_ORDER,
  TASK_VISUAL_STATES,
  delayDays,
  taskStatus,
  taskStatusLabels,
  taskStateMeta,
  taskVisualState,
} from '../shared/task-status.mjs'

const TODAY = '2026-05-10'

test('taskVisualState covers all 5 canonical visual states and precedence', () => {
  assert.deepEqual(TASK_STATE_ORDER, ['notStarted', 'inProgress', 'delayed', 'completed', 'cancelled'])
  assert.deepEqual(
    TASK_STATE_ORDER.map((key) => taskStatusLabels[key]),
    ['未开始', '进行中', '已延误', '已完成', '已取消'],
  )
  for (const key of TASK_STATE_ORDER) {
    const meta = TASK_VISUAL_STATES[key]
    assert.ok(meta && meta.label && meta.accent && meta.bg && meta.border && meta.badgeBg && meta.ink)
  }

  // Completed & cancelled always take precedence even when dueDate is in the past
  assert.equal(taskVisualState({ status: 'completed', dueDate: '2026-05-01' }, TODAY), 'completed')
  assert.equal(taskVisualState({ status: 'cancelled', dueDate: '2026-05-01' }, TODAY), 'cancelled')

  // A missed deadline still applies after rescheduling the plan.
  assert.equal(
    taskVisualState({ status: 'active', planDate: TODAY, dueDate: '2026-05-09' }, TODAY),
    'delayed',
  )

  for (const dates of [
    { planDate: TODAY },
    { dueDate: TODAY },
    { remindAt: `${TODAY}T15:00` },
    { remindAt: '2026-05-01T15:00' },
    { planDate: '2026-05-15' },
    {},
  ]) {
    assert.equal(taskVisualState({ status: 'active', ...dates }, TODAY), 'notStarted')
    assert.equal(taskVisualState({ status: 'active', ...dates, inProgress: true }, TODAY), 'inProgress')
  }
  const late = { status: 'active', dueDate: '2026-05-09', inProgress: true }
  assert.equal(taskStatus(late, TODAY), 'delayed')
  assert.equal(taskStatus(late), 'inProgress')
  assert.equal(taskStatus({ ...late, dueDate: null }, TODAY), 'inProgress')

  // Meta helper resolves full palette object
  assert.equal(taskStateMeta({ status: 'active', dueDate: '2026-05-01' }, TODAY).label, '已延误')
  assert.equal(taskStateMeta({ status: 'completed' }, TODAY).label, '已完成')
})

test('计划或截止任一跨日即延误，按较早日期计算，保留实际进度', () => {
  const plan = { status: 'active', planDate: '2026-05-09', inProgress: true }
  assert.equal(taskStatus(plan, plan.planDate), 'inProgress')
  assert.equal(taskStatus(plan, TODAY), 'delayed')
  assert.equal(taskStatus(plan), 'inProgress')
  assert.equal(delayDays(plan, TODAY), 1)
  for (const dueDate of ['2026-05-09', TODAY, '2026-05-15']) {
    assert.equal(taskStatus({ ...plan, dueDate }, TODAY), 'delayed')
    assert.equal(delayDays({ ...plan, dueDate }, TODAY), 1)
  }
  assert.equal(delayDays({ ...plan, dueDate: '2026-05-06' }, TODAY), 4)
  assert.equal(taskStatus({ ...plan, planDate: null }, TODAY), 'inProgress')
  assert.equal(taskStatus({ ...plan, status: 'completed' }, TODAY), 'completed')
  assert.equal(delayDays({ ...plan, status: 'cancelled' }, TODAY), 0)
})

test('按北京时间跨日计算延误，完成后以当时记录为准，取消不累计延误', () => {
  const task = { status: 'active', dueDate: '2024-02-28' }
  assert.equal(delayDays(task, '2024-03-01'), 2)
  assert.equal(delayDays({ ...task, status: 'cancelled' }, TODAY), 0)
  const done = { ...task, status: 'completed', completedAt: '2024-02-28T16:00:00Z' }
  assert.equal(delayDays(done, TODAY), 1)
  assert.equal(delayDays({ ...done, completedAt: '2024-02-28T15:59:59Z' }, TODAY), 0)
  assert.equal(delayDays({ ...done, delayAtCompletion: 0 }, TODAY), 0)
  assert.equal(delayDays({ ...done, dueDate: null, delayAtCompletion: 5 }, TODAY), 5)
})
