import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { chat, decide } from '../server/chat.mjs'
import { local } from '../server/db.mjs'
import { get, list } from '../server/store.mjs'
const { pool, close } = await fixture()
async function ask(text) {
  const before = await list(pool, 'task')
  const turn = await chat(pool, { text, selection: { model: null, effort: 'low' } })
  assert.equal(turn.status, 'ready', turn.error)
  const { rows } = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [
    turn.id,
  ])
  console.log(
    turn.summary,
    rows.map((r) => [r.kind, r.op, r.changes]),
  )
  assert.deepEqual(await list(pool, 'task'), before)
  return rows
}
async function approve(proposal) {
  const result = await decide(pool, { id: proposal.id, decision: 'approve' })
  assert.equal(result.status, 'executed', result.error)
  const replay = await decide(pool, { id: proposal.id, decision: 'approve' })
  assert.equal(replay.receipt.id, result.receipt.id)
  return get(pool, 'task', result.receipt.targetId)
}
try {
  const tomorrow = local().plus({ days: 1 }).toISODate()
  const initial = await ask(
    '请新建三个独立的重复待办。第一，从明天起每天早上九点提醒我检查展台。第二，每周一提交清单，不用提醒。第三，明天首次给盆栽浇水，此后每次完成3天后再浇水，不用提醒。',
  )
  assert.equal(initial.length, 3)
  const pick = (rule) => initial.find((p) => p.changes.repeatRule === rule)
  const daily = await approve(pick('daily'))
  assert.equal(daily.planDate, tomorrow)
  assert.equal(daily.remindAt, tomorrow + 'T09:00')
  const weekly = await approve(pick('weekly'))
  assert.equal(weekly.remindAt, null)
  assert.equal(new Date(weekly.planDate).getUTCDay(), 1)
  const after = await approve(pick('after:3'))
  assert.equal(after.remindAt, null)
  assert.equal(after.planDate, tomorrow)
  const change = await ask('只修改「' + daily.title + '」这次的提醒时间，改到明天上午十点。')
  assert.equal(change.length, 1)
  assert.equal(change[0].changes.repeatScope, 'once')
  const once = await approve(change[0])
  assert.equal(once.remindAt, tomorrow + 'T10:00')
  const cancel = await ask('取消「' + daily.title + '」整个系列，包含本次及以后所有期次。')
  assert.equal(cancel.length, 1)
  assert.equal(cancel[0].changes.repeatScope, 'series')
  const stopped = await approve(cancel[0])
  assert.equal(stopped.status, 'cancelled')
  assert.equal(stopped.seriesActive, false)
  assert.equal((await list(pool, 'task')).length, 3)
  console.log('实际 Codex 验收通过，审批前无变化，三种重复、仅本次修改、取消系列与重复审批均已核对。')
} finally {
  await close()
}
