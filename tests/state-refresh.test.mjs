import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { tx, migrate } from '../server/db.mjs'
import { appFor } from '../server/app.mjs'
import { mutate } from '../server/store.mjs'
import { tick } from '../server/worker.mjs'

test('空闲轮询无正文，事务提交、跨日与后台投递使快照过期，回滚或空调度不触发刷新', async (t) => {
  const { pool, close } = await fixture()
  await migrate(pool)
  let now = DateTime.now().setZone('Asia/Shanghai').plus({ days: 2 }).startOf('day')
  const server = appFor(pool, { clock: () => now }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await close()
  })
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/state'
  let tag
  const get = async (expected) => {
    const response = await fetch(endpoint, { headers: tag ? { 'If-None-Match': tag } : {} })
    assert.equal(response.status, expected)
    if (expected === 304) return assert.equal(await response.text(), '')
    assert.notEqual(response.headers.get('etag'), tag)
    tag = response.headers.get('etag')
    assert.ok(tag)
    return response.json()
  }
  const poll = () => tick(pool, async () => {}, now.toJSDate())
  await poll()
  await get(200)
  let checkouts = 0
  const count = () => checkouts++
  pool.on('acquire', count)
  await get(304)
  pool.off('acquire', count)
  assert.equal(checkouts, 1, '空闲轮询只借用一次连接')
  await poll()
  await get(304)
  await assert.rejects(
    tx(pool, async (db) => {
      await mutate(db, { kind: 'task', op: 'create', changes: { title: '回滚' } })
      throw new Error('撤销')
    }),
    /撤销/,
  )
  await get(304)
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'task',
      op: 'create',
      changes: { title: '跨端更新', remindAt: now.toISODate() + 'T10:00' },
    }),
  )
  assert.equal((await get(200)).records[0].title, '跨端更新')
  await get(304)
  now = now.plus({ days: 1 })
  assert.equal((await get(200)).today, now.toISODate())
  await poll()
  assert.equal((await get(200)).records[0].reminder.status, 'sent')
  await get(304)
  await pool.query("UPDATE tasks SET title='从另一个进程修改'")
  assert.equal((await get(200)).records[0].title, '从另一个进程修改')
})

test('网页本地走秒时复用专注快照，阶段到点立即失效，其他客户端仍可读取实时秒数', async (t) => {
  const { pool, close } = await fixture()
  let now = DateTime.fromISO('2026-12-30T08:12:30', { zone: 'Asia/Shanghai' })
  const { startFocus } = await import('../server/focus.mjs')
  await tx(pool, (db) => startFocus(db, { mode: 'pomodoro', focusMinutes: 25 }, now))
  const server = appFor(pool, { clock: () => now }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await close()
  })
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/state'
  const read = (tag = null, local = true) =>
    fetch(endpoint, {
      headers: {
        ...(tag && { 'If-None-Match': tag }),
        ...(local && { 'X-SoulStack-Clock': 'local' }),
      },
    })
  now = now.plus({ minutes: 24, seconds: 35 })
  const web = await read()
  const tag = web.headers.get('etag')
  assert.equal((await web.json()).focus.active.phaseTargetSeconds, 1500)
  now = now.plus({ seconds: 5 })
  assert.equal((await read(tag)).status, 304)
  const first = await read(tag, false)
  assert.equal(first.status, 200)
  assert.equal((await first.json()).focus.active.remainingSeconds, 20)
  now = now.plus({ seconds: 5 })
  const second = await read(first.headers.get('etag'), false)
  assert.equal(second.status, 200)
  assert.equal((await second.json()).focus.active.remainingSeconds, 15)
  assert.equal((await read(tag)).status, 304)
  now = now.plus({ seconds: 15 })
  const ended = await read(tag)
  assert.equal(ended.status, 200)
  assert.equal((await ended.json()).focus.active.status, 'awaiting_next')
  assert.equal((await read(ended.headers.get('etag'))).status, 304)
})
