import test from 'node:test'
import assert from 'node:assert/strict'
import { moveTask, normalizeTaskSort, SORT_FIELDS, SORT_PRESETS, sortTasks } from '../shared/task-sort.mjs'
import { filterTasks } from '../shared/task-filters.mjs'

const today = '2026-12-31'
const tomorrow = '2027-01-01'
const yesterday = '2026-12-30'
const rule = (key, dir = 'asc') => ({ key, dir })
const preset = (id) => SORT_PRESETS.find((s) => s.id === id)
const ids = (tasks, sort, options) =>
  sortTasks(tasks, Array.isArray(sort) ? { rules: sort } : sort, { today, ...options }).map((t) => t.id)

test('清理损坏或过期的排序配置，保留首条同名规则，手动排序只能单独使用', () => {
  const empty = { rules: [], finishedLast: false }
  for (const value of [null, {}, false, { rules: 'title' }, { rules: [null, 5], finishedLast: 'false' }])
    assert.deepEqual(normalizeTaskSort(value), empty)
  const rules = [
    rule('manual'),
    rule('toString'),
    rule('__proto__'),
    rule(['priority']),
    rule('priority', 'desc'),
    rule('priority'),
    rule('updatedAt', 'broken'),
    { key: 'planDate' },
    { key: 'title', dir: 'asc', invalid: 1 },
  ]
  assert.deepEqual(normalizeTaskSort({ rules, finishedLast: true }), {
    rules: [rule('priority', 'desc'), rule('updatedAt', 'desc'), rule('planDate'), rule('title')],
    finishedLast: true,
  })
  assert.deepEqual(normalizeTaskSort({ rules: [rule('manual', 'desc')], finishedLast: true }), {
    rules: [rule('manual')],
    finishedLast: false,
  })
  assert.ok(!Object.hasOwn(SORT_FIELDS, 'manual'))
  for (const { rules, finishedLast } of SORT_PRESETS)
    assert.deepEqual(normalizeTaskSort({ rules, finishedLast }), { rules, finishedLast })
})

test('按顺序比较多项条件，空值始终后置，同值维持原顺序，不改输入或记录', () => {
  const tasks = Object.freeze([
    Object.freeze({ id: 'a', title: '回访', priority: 'medium', dueDate: today }),
    Object.freeze({ id: 'b', title: '回访', priority: 'high', dueDate: today }),
    Object.freeze({ id: 'c', title: '回访', priority: 'high', dueDate: tomorrow }),
    Object.freeze({ id: 'd', title: '回访', priority: 'medium', dueDate: today }),
    Object.freeze({ id: 'e', title: '回访', priority: 'low' }),
    Object.freeze({ id: 'f', title: '回访', priority: 'high' }),
    Object.freeze({ id: 'g', title: '回访', dueDate: today }),
  ])
  assert.deepEqual(ids(tasks, preset('due')), ['b', 'a', 'd', 'g', 'c', 'f', 'e'])
  assert.deepEqual(ids(tasks, preset('priority')), ['b', 'c', 'f', 'a', 'd', 'e', 'g'])
  assert.deepEqual(ids(tasks, [rule('dueDate', 'desc'), rule('priority', 'desc')]), [
    'c',
    'a',
    'd',
    'b',
    'g',
    'e',
    'f',
  ])
  assert.equal(sortTasks(tasks, preset('due'), { today })[0], tasks[1])
  assert.deepEqual(ids(tasks, preset('default')), ['a', 'b', 'c', 'd', 'e', 'f', 'g'])
})

test('智能排序先看延误，再看三个日期中的最早一天，同日按优先级，完成和取消沉底', () => {
  const tasks = [
    { id: 1, status: 'completed', delayAtCompletion: 28 },
    { id: 2, priority: 'high' },
    { id: 3, priority: 'low', dueDate: today },
    { id: 4, priority: 'high', planDate: tomorrow, remindAt: today + 'T17:00' },
    { id: 5, priority: 'low', dueDate: yesterday },
    { id: 6, dueDate: '2026-11-28' },
    { id: 7, status: 'cancelled', dueDate: '2025-01-01' },
    { id: 8, planDate: '2026-09-01', dueDate: tomorrow },
    { id: 9, dueDate: tomorrow },
  ]
  assert.deepEqual(ids(tasks, preset('smart')), [8, 6, 5, 4, 3, 9, 2, 1, 7])
  assert.deepEqual(ids(tasks, [rule('delayDays')]), [5, 1, 6, 8, 2, 3, 4, 7, 9])
  assert.deepEqual(ids(tasks, { finishedLast: true }), [2, 3, 4, 5, 6, 8, 9, 1, 7])
  assert.deepEqual(ids(tasks, [rule('nextDate', 'desc')]), [9, 3, 4, 5, 6, 8, 7, 1, 2])
})

test('五状态依据当天计划日和截止日动态计算，延误排序保持稳定', () => {
  const tasks = [
    { id: 1, status: 'completed', dueDate: yesterday },
    { id: 2, status: 'cancelled' },
    { id: 3, status: 'active', inProgress: true, dueDate: yesterday },
    { id: 4, status: 'active', inProgress: true, dueDate: today },
    { id: 5, status: 'active', planDate: yesterday },
    { id: 6, status: 'active' },
  ]
  assert.deepEqual(ids(tasks, [rule('status')]), [6, 4, 3, 5, 1, 2])
  assert.deepEqual(ids(tasks, [rule('status')], { today: tomorrow }), [6, 3, 4, 5, 1, 2])
  assert.deepEqual(ids(tasks, [rule('status', 'desc')]), [2, 1, 3, 5, 4, 6])
})

test('标题和项目按中文名称、数字自然顺序比较；未关联与失效项目不参与反向排名', () => {
  const projects = [
    { id: 'b', title: '相册2' },
    { id: 'a', title: '相册10' },
  ]
  const tasks = [
    { id: 1, title: '阿明10', projectId: 'a' },
    { id: 2, title: '阿明2', projectId: 'b' },
    { id: 3, title: '小林', projectId: 'b' },
    { id: 4, title: 'Z1', projectId: 'missing' },
    { id: 5, title: 'z1' },
  ]
  assert.deepEqual(ids(tasks.slice(0, 3), [rule('title')]), [2, 1, 3])
  assert.deepEqual(ids(tasks.slice(3), [rule('title', 'desc')]), [4, 5])
  assert.deepEqual(ids(tasks, [rule('projectId'), rule('title', 'desc')], { projects }), [3, 2, 1, 4, 5])
  assert.deepEqual(ids(tasks, [rule('projectId', 'desc')], { projects }), [1, 2, 3, 4, 5])
})

test('计划与提醒可组合，时间戳比较按实际时刻，不同偏移量和跨年不影响先后', () => {
  const tasks = [
    { id: 1, planDate: today, remindAt: today + 'T17:30', createdAt: '2026-12-31T18:00:00Z' },
    { id: 2, planDate: today, remindAt: today + 'T07:00', createdAt: '2027-01-01T00:30:00+08:00' },
    { id: 3, planDate: tomorrow, remindAt: today + 'T06:00', updatedAt: '2026-12-31T20:00:00Z' },
    { id: 4, planDate: today, createdAt: '无效', updatedAt: '2027-01-01T01:00:00+08:00' },
    { id: 5, completedAt: new Date('2027-01-01T00:00:00Z') },
  ]
  assert.deepEqual(ids(tasks, preset('plan')), [2, 1, 4, 3, 5])
  assert.deepEqual(ids(tasks, [rule('createdAt')]), [2, 1, 3, 4, 5])
  assert.deepEqual(ids(tasks, preset('recent')), [3, 4, 1, 2, 5])
  assert.deepEqual(ids(tasks, [rule('completedAt', 'desc')]), [5, 1, 2, 3, 4])
})

test('子步骤按完成比例，零进度可排序；缺少子步骤或预估时长时后置', () => {
  const tasks = [
    { id: 1, subtaskTotal: 0, subtaskDone: 0 },
    { id: 2, subtaskTotal: 3, subtaskDone: 1, estimateMinutes: 120 },
    { id: 3, subtaskTotal: 10, subtaskDone: 2, estimateMinutes: 45 },
    { id: 4, subtaskTotal: 4, subtaskDone: 0, estimateMinutes: 5 },
    { id: 5, subtaskTotal: 5, subtaskDone: 5 },
  ]
  assert.deepEqual(ids(tasks, [rule('progress')]), [4, 3, 2, 5, 1])
  assert.deepEqual(ids(tasks, [rule('progress', 'desc')]), [5, 2, 3, 4, 1])
  assert.deepEqual(ids(tasks, [rule('estimateMinutes')]), [4, 3, 2, 1, 5])
  assert.deepEqual(ids(tasks, [rule('estimateMinutes', 'desc')]), [2, 3, 4, 1, 5])
})

test('手动上下移动及筛选子集按原目标位置插入，新条目稳定追加，不受已删除条目影响', () => {
  const order = Object.freeze(['a', 'deleted', 'c', 'b'])
  const tasks = [
    { id: 'd', planDate: tomorrow },
    { id: 'b', planDate: today },
    { id: 'a', planDate: tomorrow },
    { id: 'c', planDate: tomorrow, status: 'completed' },
    { id: 'e', planDate: tomorrow },
  ]
  const down = moveTask(order, 'a', 'c')
  assert.deepEqual(down, ['deleted', 'c', 'a', 'b'])
  assert.deepEqual(moveTask(down, 'a', 'deleted'), order)
  for (const [from, to] of [
    ['a', 'a'],
    ['a', 'missing'],
    ['missing', 'a'],
  ]) {
    assert.deepEqual(moveTask(order, from, to), order)
  }
  const visible = filterTasks(tasks, { tab: 'tomorrow' }, today).items
  const rules = [rule('manual')]
  assert.deepEqual(ids(visible, rules, { manualOrder: down }), ['c', 'a', 'd', 'e'])
  assert.deepEqual(ids(tasks, { rules, finishedLast: true }, { manualOrder: down }), [
    'c',
    'a',
    'b',
    'd',
    'e',
  ])
  assert.deepEqual(ids(tasks, rules, { manualOrder: null }), ['d', 'b', 'a', 'c', 'e'])
})
