// Live CLI test against a disposable PostgreSQL database. Sends no desktop alerts by default.
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { local } from '../server/db.mjs'
import { tick } from '../server/worker.mjs'

const { pool, close } = await fixture()
const time = local()
  .set({ hour: 15, minute: 0 })
  .plus({ days: local().hour >= 19 ? 1 : 0 })
const server = appFor(pool, { clock: () => time }).listen(0, '127.0.0.1')
await once(server, 'listening')
const api = async (path, body) => {
  const r = await fetch(
    'http://127.0.0.1:' + server.address().port + '/api/' + path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
          body: JSON.stringify(body),
        }
      : {},
  )
  const result = await r.json()
  assert.ok(r.ok, result.error)
  return result
}
async function propose(text) {
  const turn = await api('chat', { text })
  console.log(text, turn.summary || turn.error)
  assert.equal(turn.status, 'ready')
  return (await api('state')).proposals.filter((p) => p.conversationId === turn.id)
}
const approve = (p) => api('decide', { id: p.id, decision: 'approve' })
try {
  const [meal] = await propose('今晚八点提醒我去吃麦当劳')
  assert.equal(meal.changes.remindAt, time.toISODate() + 'T20:00')
  assert.equal((await api('state')).records.length, 0)
  const [r1, r2] = await Promise.all([approve(meal), approve(meal)])
  assert.equal(r1.status, 'executed')
  assert.deepEqual(r1.receipt, r2.receipt)
  assert.deepEqual(r2.receipt, (await approve(meal)).receipt)
  const state = await api('state')
  assert.equal(state.records.length, 1)
  const task = state.records[0]
  assert.equal(task.reminder.status, 'pending')
  assert.equal(task.remindAt, meal.changes.remindAt)
  console.log('回读', task.title, task.remindAt, task.reminder.zone, '重复审批返回相同回执')
  if (process.env.SOULSTACK_TEST_NOTIFY === '1') {
    const delivered = await tick(pool, undefined, time.set({ hour: 20, minute: 0, second: 0 }).toJSDate())
    console.log('模拟审批时钟，真实 macOS 回读', delivered.status, delivered.error)
    assert.equal(delivered.status, 'sent')
    assert.equal(await tick(pool, undefined, time.set({ hour: 20, minute: 1 }).toJSDate()), null)
  }
  const old = await api('records', { kind: 'project', op: 'create', changes: { title: '旧项目' } })
  const pair = await propose('取消旧项目并创建新项目')
  assert.equal(pair.length, 2)
  const add = pair.find((p) => p.op === 'create'),
    cancel = pair.find((p) => p.op === 'cancel')
  assert.equal(cancel.dependsOn, add.id)
  assert.equal(cancel.targetId, old.record.id)
  assert.equal((await approve(cancel)).status, 'waiting')
  assert.equal((await approve(add)).status, 'executed')
  const projects = (await api('state')).records.filter((r) => r.kind === 'project')
  console.log(projects.map((r) => [r.title, r.status]))
  assert.equal(projects.find((r) => r.id === old.record.id).status, 'cancelled')
  assert.equal(projects.find((r) => r.id !== old.record.id).status, 'active')
  console.log('真实 Codex 与 PostgreSQL 验收通过')
} finally {
  server.close()
  await close()
}
