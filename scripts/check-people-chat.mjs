import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { chat, decide } from '../server/chat.mjs'
import { list, get, records } from '../server/store.mjs'

const { pool, close } = await fixture()
const ask = async (text) => {
  const before = await records(pool)
  const turn = await chat(pool, { text, selection: { model: null, effort: 'low' } })
  assert.equal(turn.status, 'ready', turn.error)
  const { rows } = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [
    turn.id,
  ])
  console.log(
    turn.summary,
    rows.map((p) => p.op + ' ' + p.kind + ' ' + (p.changes.title || p.before.title)),
  )
  assert.deepEqual(await records(pool), before)
  return { rows, turn }
}
async function approve(p) {
  const result = await decide(pool, { id: p.id, decision: 'approve' })
  assert.equal(result.status, 'executed', result.error)
  const replay = await decide(pool, { id: p.id, decision: 'approve' })
  assert.equal(replay.receipt.id, result.receipt.id)
  return get(pool, p.kind, result.receipt.targetId)
}
try {
  const first = await ask('请录入人脉，林舟是我的大学同学，林舟在风铃画社担任插画师。')
  assert.equal(first.rows.length, 2)
  const contact = first.rows.find((p) => p.kind === 'person')
  const relation = first.rows.find((p) => p.kind === 'relation')
  assert.equal(relation.changes.title, '大学同学')
  await assert.rejects(decide(pool, { id: relation.id, decision: 'approve' }), { status: 409 })
  const lin = await approve(contact)
  assert.equal(lin.organization, '风铃画社')
  assert.equal(lin.jobTitle, '插画师')
  assert.deepEqual(await list(pool, 'relation'), [])
  const mine = await approve(relation)
  assert.equal(mine.toId, lin.id)
  assert.equal(mine.fromId, null)
  const second = await ask('请在人脉里记录林舟和闻冬是合作伙伴。')
  assert.equal(second.rows.length, 2)
  const wen = await approve(second.rows.find((p) => p.kind === 'person'))
  const pair = await approve(second.rows.find((p) => p.kind === 'relation'))
  assert.equal(pair.title, '合作伙伴')
  assert.deepEqual(new Set([pair.fromId, pair.toId]), new Set([lin.id, wen.id]))
  const query = await ask('查一下人脉，林舟和闻冬是什么关系？')
  assert.match(query.turn.summary, /合作伙伴/)
  assert.equal(query.rows.length, 0)
  const third = await ask('在人脉中新增两位联系人，周予和陶然。他们都参加了纸船展。')
  assert.equal(third.rows.length, 2)
  assert.ok(third.rows.every((p) => p.kind === 'person'))
  assert.equal((await list(pool, 'relation')).length, 2)
  console.log(
    '真实 Codex 对话通过。本人关系、两人关系、分项审批、审批重试和查询正确，同时出席不会自动建关系。',
  )
} finally {
  await close()
}
