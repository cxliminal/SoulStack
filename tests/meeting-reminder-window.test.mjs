import assert from 'node:assert/strict'
import test from 'node:test'
import { meetingWindow } from '../shared/meeting-reminders.mjs'

const day = '2026-12-23'
const time = (clock) => Date.parse(day + 'T' + clock + ':00+08:00')
const task = { id: 'a', kind: 'task', status: 'active', title: '设计周会', planDate: day, planTime: '09:30' }

test('会议入口在提前五分钟、开会、结束三个时刻变化，空闲时无需轮询', () => {
  const state = { records: [task] }
  const starts = time('09:30')
  assert.deepEqual(meetingWindow(state, time('09:24')), { invites: [], nextAt: time('09:25') })
  const before = meetingWindow(state, time('09:25'))
  assert.equal(before.invites[0].started, false)
  assert.equal(before.nextAt, starts)
  const during = meetingWindow(state, starts)
  assert.equal(during.invites[0].started, true)
  assert.equal(during.nextAt, time('09:45'))
  assert.deepEqual(meetingWindow(state, time('09:45')), { invites: [], nextAt: null })
  assert.deepEqual(meetingWindow(state, starts, [before.invites[0].key]), { invites: [], nextAt: null })
  assert.deepEqual(meetingWindow({}, starts), { invites: [], nextAt: null })
})

test('短会提前结束，重叠会议和调整时间后的提醒分别生效', () => {
  const records = [task, { ...task, id: 'b', planTime: '09:31' }]
  const state = { records, timeBlocks: [{ taskId: 'a', start: '09:28', end: '09:29' }] }
  const first = meetingWindow(state, time('09:25'))
  assert.equal(first.nextAt, time('09:26'))
  const second = meetingWindow(state, time('09:28'))
  assert.deepEqual(
    second.invites.map((m) => [m.task.id, m.started]),
    [
      ['a', true],
      ['b', false],
    ],
  )
  assert.equal(second.nextAt, time('09:29'))
  const third = meetingWindow(state, time('09:29'))
  assert.deepEqual(
    third.invites.map((m) => m.task.id),
    ['b'],
  )
  assert.equal(third.nextAt, time('09:31'))
  const changed = meetingWindow({ records: [task] }, time('09:28'), [first.invites[0].key])
  assert.equal(changed.invites[0].task.id, 'a')
})

test('隐藏、取消、无有效时间和已有录音关联的事项都不唤醒页面', () => {
  for (const change of [
    { hidden: true },
    { deletedAt: day },
    { status: 'cancelled' },
    { autoRemind: false },
    { planTime: 'bogus' },
  ]) {
    assert.deepEqual(meetingWindow({ records: [{ ...task, ...change }] }, time('09:20')), {
      invites: [],
      nextAt: null,
    })
  }
  const linked = meetingWindow(
    { records: [task], meetings: [{ taskId: 'a', status: 'ready' }] },
    time('09:20'),
  )
  assert.deepEqual(linked, { invites: [], nextAt: null })
})
