import assert from 'node:assert/strict'
import test from 'node:test'
import { indexProjectProgress } from '../client/project-progress.mjs'
import { addDaysIso, daysBetween } from '../shared/iso-days.mjs'

test('项目视图共享进度和日期范围，跨年、无排期和未归入项目的待办互不影响', () => {
  const tasks = Object.freeze([
    Object.freeze({ projectId: 'a', status: 'open', planDate: '2027-01-01', dueDate: '2027-01-09' }),
    Object.freeze({ projectId: 'b', status: 'completed' }),
    Object.freeze({ projectId: 'a', status: 'completed', dueDate: '2026-12-31' }),
    Object.freeze({ projectId: 'a', status: 'cancelled', planDate: '2027-01-02' }),
    Object.freeze({ projectId: null, status: 'completed', dueDate: '2026-11-01' }),
  ])
  const stats = indexProjectProgress(tasks, [{ projectId: 'a' }, { projectId: 'a' }, { projectId: 'c' }, {}])
  const empty = { total: 0, done: 0, milestones: 0, firstDate: null, lastDate: null }
  assert.deepEqual(stats.get('a'), {
    total: 3,
    done: 1,
    milestones: 2,
    firstDate: '2026-12-31',
    lastDate: '2027-01-09',
  })
  assert.deepEqual(stats.get('b'), { ...empty, total: 1, done: 1 })
  assert.deepEqual(stats.get('c'), { ...empty, milestones: 1 })
  assert.equal(stats.size, 3)
  assert.equal(indexProjectProgress([], []).size, 0)
})

test('甘特图与复习排期按自然日计算，闰日、跨年和夏令时切换没有偏移', () => {
  for (const [start, delta, end] of [
    ['2024-02-28', 1, '2024-02-29'],
    ['2024-03-01', -2, '2024-02-28'],
    ['2026-12-31', 1, '2027-01-01'],
    ['2026-03-07', 2, '2026-03-09'],
    ['2026-10-31', 2, '2026-11-02'],
  ]) {
    assert.equal(addDaysIso(start, delta), end)
    assert.equal(daysBetween(start, end), delta)
    assert.equal(daysBetween(end, start), -delta)
  }
})
