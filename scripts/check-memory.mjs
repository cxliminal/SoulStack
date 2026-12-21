// Uses the live Codex CLI twice. All database writes go to a disposable fixture.
import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { tx } from '../server/db.mjs'
import { chat, decide } from '../server/chat.mjs'
import { get, list, mutate } from '../server/store.mjs'
import { contextFor } from '../server/context.mjs'

const { pool, close } = await fixture()
async function remember(text) {
  const before = await list(pool, 'memory')
  const turn = await chat(pool, { text })
  console.log(text, turn.summary || turn.error)
  assert.equal(turn.status, 'ready')
  const { rows } = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
  assert.equal(rows.length, 1)
  const [proposal] = rows
  assert.equal(proposal.status, 'pending')
  assert.equal(proposal.kind, 'memory')
  assert.equal(proposal.op, 'create')
  assert.deepEqual(await list(pool, 'memory'), before)

  const result = await decide(pool, { id: proposal.id, decision: 'approve' })
  assert.equal(result.status, 'executed', result.error)
  assert.equal(result.receipt.actor, 'ai')
  assert.equal(result.receipt.proposalId, proposal.id)
  const saved = await get(pool, 'memory', result.receipt.targetId)
  console.log('审批后回读', saved.title, saved.tags)
  assert.equal(saved.status, 'confirmed')
  assert.ok(saved.confirmedAt)
  assert.equal(saved.source, proposal.evidence)
  assert.ok(text.includes(saved.source))
  assert.ok(saved.tags.includes('旅游'))
  assert.ok(saved.tags.length > 1)
  return saved
}

try {
  const hotel = await remember('以后旅行优先找地铁站附近的酒店，帮我记住这个偏好。')
  const meals = await remember('另外，出游时我会优先把预算留给吃饭，也帮我记下来。')
  assert.match(hotel.title, /地铁/)
  assert.match(meals.title, /餐饮|吃饭|用餐|美食|吃的/)
  assert.notDeepEqual(hotel.tags, meals.tags)
  const { rows: aliases } = await pool.query('SELECT name FROM tags WHERE name = ANY($1::text[])', [
    ['旅行', '出游', '旅游'],
  ])
  assert.deepEqual(aliases, [{ name: '旅游' }])
  const all = await list(pool, 'memory')
  const travel = (rows) =>
    rows
      .filter((r) => !r.deletedAt && r.tags.includes('旅游'))
      .map((r) => r.id)
      .sort()
  assert.deepEqual(travel(all), [hotel.id, meals.id].sort())
  const query = '下次旅行，酒店和吃饭有什么偏好？'
  assert.deepEqual(
    contextFor(all, query)
      .memories.map((r) => r.id)
      .sort(),
    travel(all),
  )
  assert.deepEqual(contextFor(all, '今晚怎么学英语？').memories, [])

  const deleted = await tx(pool, (db) =>
    mutate(db, {
      kind: 'memory',
      op: 'delete',
      id: hotel.id,
      version: hotel.version,
    }),
  )
  assert.equal(deleted.receipt.actor, 'manual')
  assert.ok((await get(pool, 'memory', hotel.id)).deletedAt)
  const remaining = await list(pool, 'memory')
  assert.equal(remaining.length, 2)
  assert.deepEqual(travel(remaining), [meals.id])
  const next = contextFor(remaining, query)
  assert.deepEqual(
    next.memories.map((m) => m.id),
    [meals.id],
  )
  assert.deepEqual(next.tags, meals.tags)
  console.log('旅游标签对应两条记忆。软删除住宿偏好后，标签筛选和对话都只返回餐饮偏好。')
} finally {
  await close()
}
