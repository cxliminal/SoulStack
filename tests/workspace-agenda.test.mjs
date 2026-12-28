import test from 'node:test'
import assert from 'node:assert/strict'
import { dayBudget, daySchedule, prioritizeDay, projectHealth } from '../shared/day-agenda.mjs'
import { appendDraft } from '../client/chat-state.mjs'
import { highlightedParts, searchWords } from '../client/search-text.mjs'

const today = '2026-12-27'
const yesterday = '2026-12-26'
const tomorrow = '2026-12-28'
const task = (id, attrs = {}) => ({ id, kind: 'task', status: 'active', ...attrs })

test('日程按任务去重，只将错过计划或截止日期的未完成项带入今天', () => {
  const { byDate, counts } = daySchedule(
    [
      task(1, { planDate: yesterday, dueDate: yesterday, remindAt: yesterday + 'T08:00' }),
      task(2, { dueDate: today, planDate: today, remindAt: today + 'T10:30' }),
      task(3, { remindAt: yesterday + 'T10:30' }),
      task(4, { status: 'cancelled', planDate: today }),
      task(5, { status: 'completed', dueDate: yesterday }),
      task(6, { dueDate: today, deletedAt: today }),
      task(7, { planDate: today, hidden: true }),
      task(8, { planDate: tomorrow, remindAt: today + 'T11:00' }),
      task(9),
    ],
    today,
  )
  assert.equal(counts.get(yesterday), 2)
  assert.equal(counts.get(today), 3)
  assert.equal(counts.get(tomorrow), 1)
  assert.deepEqual(
    byDate.get(today).map((t) => t.id),
    [1, 2, 8],
  )
  assert.deepEqual(
    byDate.get(tomorrow).map((t) => t.id),
    [8],
  )
})

test('优先处理保留同级顺序、计划时刻和原始列表', () => {
  const items = Object.freeze([
    task(1),
    task(2, { planDate: today, planTime: '13:00' }),
    task(3, { dueDate: today }),
    task(4, { priority: 'high' }),
    task(5, { planDate: yesterday }),
    task(6, { remindAt: today + 'T08:00' }),
    task(7),
  ])
  assert.deepEqual(
    prioritizeDay(items, today, today).map((r) => r.id),
    [5, 4, 3, 6, 2, 1, 7],
  )
  assert.deepEqual(
    items.map((r) => r.id),
    [1, 2, 3, 4, 5, 6, 7],
  )
})

test('按本地日期和实际 HH:mm 字段统计时间块，预估与排期分开', () => {
  const blocks = [
    { date: today, start: '09:05', end: '10:20' },
    { date: today, start: '00:00', end: '00:15' },
    { date: yesterday, start: '09:00', end: '10:30' },
    { date: today, start: '10:00', end: '09:00' },
    { date: today, start: 'x', end: '09:00' },
  ]
  assert.deepEqual(dayBudget(blocks, [task(1, { estimateMinutes: 30 }), task(2)], today), {
    minutes: 90,
    count: 2,
    estimate: 30,
  })
})

test('项目健康只累计有效关联，取消、删除和归档不影响完成率', () => {
  const projects = [
    { id: 'a', status: 'active' },
    { id: 'b', status: 'active', archived: true },
  ]
  const tasks = [
    task(1, { projectId: 'a', status: 'completed' }),
    task(2, { projectId: 'a', dueDate: yesterday }),
    task(3, { projectId: 'a', status: 'cancelled' }),
    task(4, { projectId: 'a', deletedAt: today }),
    task(5, { projectId: 'b' }),
  ]
  assert.deepEqual(projectHealth(projects, tasks, today), [
    { project: projects[0], done: 1, overdue: 1, progress: 50, total: 2 },
  ])
})

test('搜索高亮保留原文、全角字符、组合字符、引号短语与多次命中', () => {
  const str = '  ＡｂＣ  展览   策划  e\u0301，标签 ABC '
  const parts = highlightedParts(str, searchWords('ABC “展览 策划” #标签 é'))
  assert.equal(parts.map((part) => part.text).join(''), str)
  assert.deepEqual(
    parts.filter((part) => part.mark).map((part) => part.text),
    ['ＡｂＣ', '展览   策划', 'e\u0301', '标签', 'ABC'],
  )
  assert.deepEqual(highlightedParts('abc', []), [{ text: 'abc' }])
  assert.deepEqual(highlightedParts('🍃', ['🍃']), [{ text: '🍃', mark: true }])
})

test('从搜索和快捷操作起草问题不会覆盖已有对话草稿或重复追加', () => {
  assert.equal(appendDraft('', '提案'), '提案')
  assert.equal(appendDraft('未发的内容', '提案'), '未发的内容\n\n提案')
  assert.equal(appendDraft('未发的内容\n\n提案', '提案'), '未发的内容\n\n提案')
})
