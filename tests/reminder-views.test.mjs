import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCalendarIndex } from '../shared/calendar.mjs'
import {
  displayReminder,
  nextReminder,
  recordReminders,
  workspaceReminders,
} from '../shared/reminder-views.mjs'
import { filterTasks, matchesCalendarEvent } from '../shared/task-filters.mjs'
import { sortTasks } from '../shared/task-sort.mjs'
import { dueToday, indexWorkspace, searchWorkspace } from '../shared/search.mjs'

const today = '2027-05-02'
const tomorrow = '2027-05-03'
const ahead = { id: 'ahead', time: today + 'T14:00', label: '提前 24 小时', status: 'pending' }
const soon = { id: 'soon', time: tomorrow + 'T13:45', label: '提前 15 分钟', status: 'pending' }
const task = {
  id: 't',
  kind: 'task',
  title: '交稿',
  status: 'active',
  planDate: tomorrow,
  planTime: '14:00',
  autoReminders: [soon, ahead],
}

test('提前提醒进入时间线，按最近待发时间筛选和排序，不改变原定日期', () => {
  const second = { ...task, id: 'u', planTime: '11:00', autoReminders: [], remindAt: tomorrow + 'T11:00' }
  const records = [second, task]
  const { items, counts } = filterTasks(records, { tab: 'reminders' }, today)
  assert.equal(counts.reminders, 2)
  assert.equal(counts.today, 0)
  assert.equal(counts.tomorrow, 2)
  assert.deepEqual(items, [task, second])
  assert.equal(dueToday(task, today), false)
  assert.deepEqual(
    searchWorkspace(indexWorkspace({ records }), '13:45', { attr: 'reminder', today }).map((r) => r.id),
    ['t'],
  )
  const by = (key) => sortTasks([task, second], { rules: [{ key, dir: 'asc' }] })
  assert.deepEqual(by('planDate'), [second, task])
  assert.deepEqual(by('remindAt'), [task, second])
  assert.equal(task.autoReminders[0], soon)
})

test('已发提醒不再抢占下一次提醒，手动与自动同一时刻只显示一次', () => {
  const pending = {
    ...task,
    autoReminders: [{ ...ahead, status: 'sent' }, soon],
    remindAt: soon.time,
    reminder: { id: 'manual', status: 'pending' },
  }
  assert.equal(nextReminder(pending).id, 'manual')
  assert.equal(recordReminders(pending).length, 2)
  const history = { ...pending, reminder: { ...pending.reminder, status: 'sent' } }
  assert.equal(nextReminder(history), undefined)
  assert.equal(displayReminder(history).status, 'sent')
})

test('日历仅在提醒视图列出每个自动提醒，计划日不因提前提醒而改变', () => {
  const records = [{ ...task, remindAt: tomorrow + 'T12:00' }]
  const index = buildCalendarIndex({ records, today })
  assert.equal(index.has(today), false)
  assert.deepEqual(
    index.get(tomorrow).map((e) => e.time),
    ['12:00', '14:00'],
  )
  const alarms = buildCalendarIndex({ records, today, remindersOnly: true })
  assert.equal(alarms.get(today)[0].subType, 'autoReminder')
  for (const [date, events] of alarms) {
    assert.ok(events.every((e) => matchesCalendarEvent(e, { tab: 'reminders' }, today, date)))
  }
  assert.deepEqual(
    alarms.get(tomorrow).map((e) => e.time),
    ['12:00', '13:45'],
  )
})

test('通知中心覆盖完整时间线，关联时间块不重复入列，生日每个时刻保留单独的键', () => {
  const rows = workspaceReminders({
    records: [
      { ...task, notifyChannelIds: ['mac'] },
      { ...task, id: 'c', status: 'completed' },
      { ...task, id: 'd', deletedAt: today },
      { ...task, id: 'p', kind: 'project' },
      { ...task, id: 'm', kind: 'milestone' },
      { kind: 'person', id: 'per', title: '小蓝' },
    ],
    timeBlocks: [
      { id: 'b', title: '午休', date: tomorrow, autoReminders: [ahead] },
      { id: 'b2', taskId: 't', autoReminders: [ahead] },
    ],
    birthdays: [
      {
        personId: 'per',
        fieldId: 'f',
        nextAlert: ahead.time,
        upcoming: [
          { days: 7, time: ahead.time },
          { days: 1, time: soon.time },
        ],
      },
    ],
  })
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['task', 'project', 'milestone', 'block', 'birthday', 'task', 'project', 'milestone', 'birthday'],
  )
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length)
  assert.deepEqual(rows[0].channelIds, ['mac'])
  assert.equal(rows[3].date, tomorrow)
  assert.equal(rows[4].title, '小蓝 · 生日提醒')
})
