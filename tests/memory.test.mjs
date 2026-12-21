import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { chat, decide } from '../server/chat.mjs'
import { one, tx, zone } from '../server/db.mjs'
import { get, list, mutate } from '../server/store.mjs'
import { fixture } from './fixture.mjs'

const wed = DateTime.fromISO('2030-01-02T16:00', { zone })
const sun = wed.endOf('week')
const mon = sun.plus({ milliseconds: 1 })
const ids = (rows) => new Set(rows.map((r) => r.id))

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const manual = async (record, op, changes = {}) =>
    (await tx(pool, (db) => mutate(db, { kind: 'memory', ...record, op, changes }))).record
  const save = (changes) => manual({}, 'create', changes)
  const propose = async (text, changes, targetId = null) => {
    const turn = await chat(
      pool,
      { text },
      async () => ({
        summary: '请确认偏好',
        actions: [
          {
            kind: 'memory',
            op: targetId ? 'update' : 'create',
            targetId,
            changes,
            evidence: text,
            dependsOn: null,
          },
        ],
      }),
      wed,
    )
    const proposal = await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
    return { turn, proposal }
  }
  const approve = async ({ turn, proposal }) => {
    assert.equal(turn.status, 'ready', turn.error)
    const approved = await decide(pool, { id: proposal.id, decision: 'approve' })
    assert.equal(approved.status, 'executed', approved.error)
    return get(pool, 'memory', approved.receipt.targetId)
  }
  const query = async (text, now = wed) => {
    let input
    const turn = await chat(
      pool,
      { text },
      async (context) => {
        input = context
        return { summary: '仅查询', actions: [] }
      },
      now,
    )
    assert.equal(turn.status, 'ready', turn.error)
    assert.ok(input)
    return input
  }
  return { pool, manual, save, propose, approve, query }
}

test('标签由模拟模型提议，批准前不生效，旅行同义词只建一个标签，多标签回到同一条原记录', async (t) => {
  const { pool, propose, approve, query } = await setup(t)
  const text = '以后旅行优先找地铁站附近的酒店'
  const first = await propose(text, {
    title: '住宿优先选地铁站附近',
    tags: ['出游', '旅游', '旅行', '交通', '住宿'],
  })
  const second = await propose('旅行预算优先留给吃饭', {
    title: '多给当地餐饮留预算',
    tags: ['旅行', '预算', '餐饮'],
  })
  assert.equal((await list(pool, 'memory')).length, 0)
  assert.deepEqual((await query('旅行住哪里？')).memories, [])
  const a = await approve(first)
  const b = await approve(second)
  assert.equal(a.source, text)
  assert.equal(a.status, 'confirmed')
  assert.ok(a.confirmedAt)
  assert.deepEqual(new Set(a.tags), new Set(['旅游', '交通', '住宿']))
  assert.deepEqual(new Set(b.tags), new Set(['旅游', '预算', '餐饮']))
  const all = await list(pool, 'memory')
  assert.equal(all.length, 2)
  assert.deepEqual(ids(all.filter((m) => m.tags.includes('旅游'))), ids([a, b]))
  assert.deepEqual(ids(all.filter((m) => m.tags.includes('住宿'))), ids([a]))
  assert.deepEqual(ids(all.filter((m) => m.tags.includes('预算'))), ids([b]))
  assert.equal((await pool.query("SELECT * FROM tags WHERE name IN ('旅行','出游','旅游')")).rowCount, 1)
  const context = await query('出游有什么偏好？')
  assert.deepEqual(ids(context.memories), ids([a, b]))
  assert.equal(context.tags.filter((tag) => tag === '旅游').length, 1)
})

test('改掉错误标签后立即生效，删除同时排除正文和独有标签，原始对话与业务记录保留', async (t) => {
  const { pool, manual, save, propose, approve, query } = await setup(t)
  const first = await propose('去旅行更喜欢住在地铁站附近', {
    title: '酒店靠近地铁',
    tags: ['旅行', '错误标签'],
  })
  const original = await approve(first)
  const other = await save({ title: '旅行时喜欢坐火车', tags: ['出游', '铁路'] })
  const task = await manual({ kind: 'task' }, 'create', { title: '预订酒店' })
  const edited = await manual(original, 'update', { title: '旅馆靠近地铁口', tags: ['旅游', '住宿'] })
  assert.deepEqual((await query('错误标签')).memories, [])
  assert.deepEqual(ids((await query('酒店怎么选')).memories), ids([edited]))
  const deleted = await manual(edited, 'delete')
  const live = (await list(pool, 'memory')).filter((m) => !m.deletedAt && m.tags.includes('旅游'))
  assert.deepEqual(ids(live), ids([other]))
  const context = await query('旅行时怎么选酒店')
  assert.deepEqual(ids(context.memories), ids([other]))
  assert.equal(context.tags.includes('住宿'), false)
  assert.equal(JSON.stringify(context).includes(edited.title), false)
  assert.equal(
    (await one(pool, 'SELECT text FROM conversations WHERE id=$1', [first.turn.id])).text,
    first.turn.text,
  )
  assert.deepEqual(await get(pool, 'task', task.id), task)
  const restored = await manual(deleted, 'restore')
  assert.equal(restored.id, original.id)
  assert.deepEqual(restored.tags, edited.tags)
  assert.deepEqual(ids((await query('旅行')).memories), ids([restored, other]))
})

test('这周早上学单独提案，不能覆盖长期偏好，周日晚仍有效，周一零点失效', async (t) => {
  const { pool, save, propose, approve, query } = await setup(t)
  const usual = await save({ title: '晚上学习英语', tags: ['英语', '学习'] })
  const text = '这周早上学英语'
  const change = { title: '早上学习英语', tags: ['英语', '学习'], scope: '本周' }
  const overwrite = await propose(text, change, usual.id)
  assert.equal(overwrite.turn.status, 'failed')
  assert.match(overwrite.turn.error, /长期/)
  assert.equal(overwrite.proposal, undefined)
  const separate = await propose(text, change)
  assert.deepEqual(
    separate.proposal.guards.related.map((r) => r.id),
    [usual.id],
  )
  const temp = await approve(separate)
  assert.equal(temp.validFrom, wed.toISODate())
  assert.equal(temp.validUntil, sun.toISODate())
  const ask = async (date) => ids((await query('英语怎么练？', date)).memories)
  assert.deepEqual(await ask(wed.minus({ days: 1 })), ids([usual]))
  assert.deepEqual(await ask(wed), ids([usual, temp]))
  assert.deepEqual(await ask(sun), ids([usual, temp]))
  assert.deepEqual(await ask(mon), ids([usual]))
  assert.deepEqual(await get(pool, 'memory', usual.id), usual)
  assert.equal((await list(pool, 'memory')).length, 2)
})

test('观察候选不影响建议，明确纠正要审批，下一轮只取更新后的偏好，回执可追溯', async (t) => {
  const { pool, save, manual, propose, approve, query } = await setup(t)
  const candidate = await save({ title: '晚上八点练英语', tags: ['英语', '学习'], status: 'candidate' })
  await save({ title: '住宿优先安静', tags: ['住宿', '旅行'] })
  const ask = async () => (await query('今晚英语怎么练？')).memories
  assert.equal(candidate.confirmedAt, null)
  assert.deepEqual(await ask(), [])
  const confirmed = await manual(candidate, 'update', { status: 'confirmed' })
  assert.ok(confirmed.confirmedAt)
  assert.deepEqual(await ask(), [confirmed])
  const correction = await propose('以后改成早上学英语', { title: '早上练英语' }, candidate.id)
  assert.equal(correction.proposal.before.title, candidate.title)
  assert.deepEqual(await ask(), [confirmed])
  const updated = await approve(correction)
  assert.equal(updated.id, confirmed.id)
  assert.equal(updated.validUntil, null)
  assert.deepEqual(await ask(), [updated])
  const receipt = await one(pool, 'SELECT * FROM receipts WHERE "proposalId"=$1', [correction.proposal.id])
  assert.equal(receipt.before.title, candidate.title)
  assert.equal(receipt.after.title, '早上练英语')
  assert.equal(receipt.actor, 'ai')
})

test('限制上下文数量，排除未来、已过期、无关和无效日期范围的记忆', async (t) => {
  const { save, query } = await setup(t)
  await assert.rejects(
    save({ title: '不合法时间范围', validFrom: mon.toISODate(), validUntil: sun.toISODate() }),
    /结束日期/,
  )
  await save({ title: '将来学习', tags: ['英语'], validFrom: mon.toISODate() })
  await save({ title: '过去学习', tags: ['英语'], validUntil: wed.minus({ days: 1 }).toISODate() })
  await save({ title: '偏爱晴天出行', tags: ['旅游'] })
  const active = []
  for (let i = 0; i < 6; i++) active.push(await save({ title: '练习材料' + i, tags: ['英语'] }))
  const input = await query('明天英语怎么练')
  assert.equal(input.memories.length, 4)
  assert.ok(input.memories.every((m) => ids(active).has(m.id)))
  assert.deepEqual(input.tags, ['英语'])
})

test('不因「以后」等一般表达召回无关的英语偏好', async (t) => {
  const { save, query } = await setup(t)
  await save({ title: '以后学习英语在晚上八点', tags: ['英语', '学习'] })
  assert.deepEqual((await query('以后旅行住什么酒店？')).memories, [])
})

test('询问旅行偏好时不会因为「有哪些」一词附带其它任务', async (t) => {
  const { manual, query } = await setup(t)
  await manual({ kind: 'task' }, 'create', { title: '制作月湾展路标' })
  assert.equal((await query('我有哪些旅行偏好？')).records.length, 0)
  assert.equal((await query('有哪些待办？')).records.length, 1)
})
