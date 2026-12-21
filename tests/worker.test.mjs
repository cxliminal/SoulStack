import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { local, one, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { tick } from '../server/worker.mjs'

const planned = local().plus({ days: 1 }).set({ hour: 20 }).startOf('hour')
const time = (offset) => planned.plus(offset).toJSDate()

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const save = async (task, op, changes = {}) =>
    (await tx(pool, (db) => mutate(db, { kind: 'task', ...task, op, changes }))).record
  const create = (title = '领取月湾明信片') =>
    save({}, 'create', { title, remindAt: planned.toFormat("yyyy-MM-dd'T'HH:mm") })
  const read = (task) => one(pool, 'SELECT * FROM reminders WHERE id=$1', [task.reminder.id])
  return { pool, save, create, read }
}

test('不依赖网页，两个调度器同时到期也只投递一次，先持久化再发', async (t) => {
  const { pool, save, create, read } = await setup(t)
  const task = await create()
  const messages = []
  const send = async (message) => {
    messages.push(message)
    assert.equal((await read(task)).status, 'sending')
    await assert.rejects(save(task, 'cancel'), /正在投递/)
  }
  assert.equal(await tick(pool, send, time({ seconds: -1 })), null)
  await Promise.all([tick(pool, send, time({})), tick(pool, send, time({}))])
  const result = await read(task)
  assert.equal(result.status, 'sent', result.error)
  assert.equal(result.delayed, false)
  assert.ok(result.sentAt)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].id, task.reminder.id)
  assert.equal(messages[0].title, task.title)
  assert.match(messages[0].body, /待办提醒.*20:00/)
  assert.equal(messages[0].url, 'http://127.0.0.1:4761/#task/' + task.id)
  assert.equal(await tick(pool, send, time({ days: 2 })), null)
  assert.equal(messages.length, 1)
})

test('改到九点后不再投递八点的提醒，已取消、完成或删除的待办也不投递', async (t) => {
  const { pool, save, create } = await setup(t)
  const changed = await save(await create(), 'update', {
    remindAt: planned.plus({ hours: 1 }).toFormat("yyyy-MM-dd'T'HH:mm"),
  })
  for (const op of ['cancel', 'complete', 'delete']) await save(await create(op), op)
  const messages = []
  const send = async (message) => messages.push(message)
  assert.equal(await tick(pool, send, time({})), null)
  assert.equal(messages.length, 0)
  assert.equal((await tick(pool, send, time({ hours: 1 }))).status, 'sent')
  assert.deepEqual(
    messages.map((m) => m.id),
    [changed.reminder.id],
  )
})

test('模拟服务停机及设备睡眠，超一分钟补发，超过一天标记错过', async (t) => {
  const { pool, create, read } = await setup(t)
  const messages = []
  const send = async (message) => messages.push(message)
  for (const [offset, delayed] of [
    [{ minutes: 1 }, false],
    [{ hours: 2 }, true],
    [{ hours: 24 }, true],
  ]) {
    const task = await create()
    const result = await tick(pool, send, time(offset))
    assert.equal(result.status, 'sent')
    assert.equal((await read(task)).delayed, delayed)
    assert.equal(messages.at(-1).body.includes('延迟补发'), delayed)
    assert.match(messages.at(-1).body, /20:00/)
    assert.equal(await tick(pool, send, time(offset)), null)
  }
  const expired = await create()
  await tick(pool, send, time({ hours: 24, seconds: 1 }))
  assert.equal((await read(expired)).status, 'missed')
  assert.equal((await read(expired)).sentAt, null)
  assert.equal(messages.length, 3)
})

test('权限拒绝和未确认送达的回执不同，均不自动重发', async (t) => {
  const { pool, create, read } = await setup(t)
  let attempts = 0
  for (const [status, message] of [
    ['failed', '通知未授权'],
    ['unknown', '未核实送达'],
  ]) {
    const task = await create()
    const send = async () => {
      attempts++
      throw Object.assign(new Error(message), { deliveryUnknown: status === 'unknown' })
    }
    await tick(pool, send, time({}))
    const row = await read(task)
    assert.equal(row.status, status)
    assert.equal(row.error, message)
    assert.equal(row.sentAt, null)
    assert.equal(await tick(pool, send, time({ minutes: 5 })), null)
  }
  assert.equal(attempts, 2)
})

test('模拟投递时中断，超过一分钟的 sending 转为 unknown，不重复出队', async (t) => {
  const { pool, create, read } = await setup(t)
  const task = await create()
  await pool.query(`UPDATE reminders SET status='sending', "claimedAt"=$1 WHERE id=$2`, [
    time({}),
    task.reminder.id,
  ])
  let attempts = 0
  const send = async () => {
    attempts++
  }
  await tick(pool, send, time({ seconds: 60 }))
  assert.equal((await read(task)).status, 'sending')
  await tick(pool, send, time({ seconds: 61 }))
  assert.equal((await read(task)).status, 'unknown')
  await tick(pool, send, time({ days: 1 }))
  assert.equal(attempts, 0)
})

test('恢复软删除的任务会重新安排未来提醒，取消后的提醒不会复活', async (t) => {
  const { pool, save, create } = await setup(t)
  const original = await create()
  const restored = await save(await save(original, 'delete'), 'restore')
  assert.notEqual(original.reminder.id, restored.reminder.id)
  assert.equal(restored.remindAt, original.remindAt)
  const cancelled = await save(await create(), 'cancel')
  assert.equal((await save(await save(cancelled, 'delete'), 'restore')).reminder, null)
  const calls = []
  await tick(pool, async (msg) => calls.push(msg.id), time({}))
  assert.equal(await tick(pool, async (msg) => calls.push(msg.id), time({})), null)
  assert.deepEqual(calls, [restored.reminder.id])
})

test('场景静音、无可用通道和免打扰均标为已跳过，不伪造发出时间或在醒来后重发', async (t) => {
  const { pool, create, read } = await setup(t)
  const { createNotificationDispatcher, updateNotificationRoutes, updateNotificationSettings } =
    await import('../server/notification-channels.mjs')
  let calls = 0
  const dispatch = createNotificationDispatcher(pool, { macosSend: async () => { calls++ } })
  for (const [enabled, channelIds, reason] of [
    [false, ['macos-native'], /静音/],
    [true, [], /通道/],
    [true, ['macos-native'], /免打扰/],
  ]) {
    await tx(pool, (db) => updateNotificationRoutes(db, { scenario: 'task', enabled, channelIds }))
    await tx(pool, (db) => updateNotificationSettings(db, {
      quietHoursEnabled: true, quietStart: '19:00', quietEnd: '23:00',
    }))
    const task = await create()
    const result = await tick(pool, dispatch, time({}))
    assert.equal(result.status, 'skipped')
    assert.match(result.error, reason)
    assert.equal((await read(task)).sentAt, null)
    assert.equal(await tick(pool, dispatch, time({ hours: 4 })), null)
  }
  assert.equal(calls, 0)
})
