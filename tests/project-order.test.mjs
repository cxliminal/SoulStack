import assert from 'node:assert/strict'
import test from 'node:test'
import { orderProjects, moveProject, sortChange, DEFAULT_PROJECT_SORT } from '../shared/project-order.mjs'

const rows = [
  { id: 'a', title: '项目 10', createdAt: '2025-02-01', dueDate: '2025-03-02', status: 'completed' },
  { id: 'b', title: '项目 2', createdAt: '2025-03-01', dueDate: null, status: 'active' },
  { id: 'c', title: '项目 3', createdAt: '2025-01-01', dueDate: '2025-02-01', status: 'cancelled' },
  { id: 'd', title: '项目 4', createdAt: '2025-01-01', dueDate: null, status: 'active' },
]
const ids = (records) => records.map((p) => p.id).join('')
const view = (key, dir = 'asc', pinned = []) => orderProjects(rows, [], { sort: { key, dir }, pinned })

test('默认沿用创建时间倒序，置顶始终优先，名称含数字按自然顺序', () => {
  assert.equal(ids(orderProjects(rows, [])), 'bacd')
  assert.equal(ids(view('title')), 'bcda')
  assert.equal(ids(view('title', 'desc', ['d', 'b'])), 'dbac')
  assert.equal(ids(view('status')), 'bdac')
  assert.equal(rows[0].pinned, undefined)
})
test('未设置日期的项目始终排在有日期的项目之后', () => {
  assert.equal(ids(view('dueDate')), 'cabd')
  assert.equal(ids(view('dueDate', 'desc')), 'acbd')
})
test('按进度与未结束待办数排序，尚无待办的项目没有虚构进度', () => {
  const tasks = [
    { projectId: 'a', status: 'completed' },
    { projectId: 'b', status: 'active' },
    { projectId: 'c', status: 'completed' },
    { projectId: 'c', status: 'cancelled' },
  ]
  const sorted = (key, dir) => ids(orderProjects(rows, tasks, { sort: { key, dir } }))
  assert.equal(sorted('progress', 'asc'), 'bcad')
  assert.equal(sorted('progress', 'desc'), 'acbd')
  assert.equal(sorted('remaining', 'desc'), 'bacd')
})
test('筛选后移动只重排可见位置，隐藏项目、置顶和普通顺序相互独立', () => {
  const prefs = { sort: { key: 'manual', dir: 'asc' }, order: ['a', 'b', 'c', 'd'], pinned: [] }
  const list = orderProjects(rows, [], prefs)
  assert.deepEqual(moveProject(list, prefs, ['a', 'c', 'd'], 'd', 'a'), { order: ['d', 'b', 'a', 'c'] })
  const settings = { ...prefs, pinned: ['b', 'a'] }
  const pinned = orderProjects(rows, [], settings)
  assert.deepEqual(moveProject(pinned, settings, ['b', 'a', 'c', 'd'], 'b', 'a'), { pinned: ['a', 'b'] })
  assert.deepEqual(moveProject(pinned, settings, ['b', 'a', 'c', 'd'], 'c', 'd'), {
    order: ['a', 'b', 'd', 'c'],
  })
  assert.equal(moveProject(pinned, settings, ['b', 'a', 'c', 'd'], 'a', 'c'), null)
  assert.equal(ids(orderProjects(rows, [], { ...settings, pinned: [] })), 'abcd')
})
test('首次手动排序以当前顺序为起点，切到自动排序不清空已保存的顺序', () => {
  const sort = { key: 'manual', dir: 'asc' }
  const conf = { sort: { key: 'title', dir: 'asc' }, pinned: ['d'], order: [] }
  const change = sortChange(rows, [], conf, sort)
  assert.deepEqual(change, { sort, order: ['b', 'c', 'd', 'a'] })
  assert.equal(ids(orderProjects(rows, [], { ...conf, ...change })), 'dbca')
  assert.deepEqual(sortChange(rows, [], { ...conf, ...change }, DEFAULT_PROJECT_SORT), {
    sort: DEFAULT_PROJECT_SORT,
  })
  assert.deepEqual(sortChange(rows, [], { ...conf, ...change }, sort), { sort })
  assert.equal(ids(orderProjects([...rows, { id: 'e' }], [], { sort, order: ['d', 'a', 'c', 'b'] })), 'dacbe')
})
