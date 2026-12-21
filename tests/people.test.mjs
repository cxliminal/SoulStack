import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { migrate, one, tx } from '../server/db.mjs'
import { mutate, list, get, records } from '../server/store.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const write = async (r, op, changes = {}, extra = {}) =>
    (await tx(pool, (db) => mutate(db, { ...r, op, changes, ...extra }))).record
  const person = (title, details) => write({ kind: 'person' }, 'create', { title, ...details })
  const link = (title, fromId, toId, description = '') =>
    write({ kind: 'relation' }, 'create', { title, fromId, toId, description })
  const a = await person('林舟', {
    organization: '风铃画社',
    jobTitle: '插画师',
    phone: '010-00000000',
    email: 'lin@example.invalid',
    handle: 'test-lin',
    description: '在纸船展认识',
  })
  const b = await person('闻冬', { organization: '青鸟设计' })
  const relate = (id) => get(pool, 'relation', id)
  const active = async () => (await records(pool)).filter((r) => r.kind === 'relation' && !r.deletedAt)
  return { pool, write, person, link, a, b, relate, active }
}
test('档案与关系独立存储，同名不合并，支持本人和两人之间的多种关系', async (t) => {
  const { pool, person, link, write, a, b, active } = await setup(t)
  const c = await person('林舟', { organization: '青鸟设计' })
  assert.notEqual(c.id, a.id)
  assert.deepEqual(await active(), [])
  const mine = await link('大学同学', null, a.id, '大二同桌')
  const peers = await link('合作伙伴', a.id, b.id)
  await link('朋友', b.id, a.id)
  await link('合作伙伴', c.id, b.id)
  await migrate(pool)
  assert.equal(mine.fromName, '我')
  assert.equal(mine.toName, '林舟')
  assert.equal(peers.fromName, '林舟')
  assert.equal(peers.toName, '闻冬')
  assert.equal((await active()).length, 4)
  assert.deepEqual(await get(pool, 'person', a.id), a)
  const changed = await write(peers, 'update', { title: '同事', fromId: c.id, description: '共同策展' })
  assert.equal(changed.fromId, c.id)
  assert.equal(changed.toId, b.id)
  assert.equal(changed.title, '同事')
  assert.deepEqual(await get(pool, 'person', b.id), b)
  const receipt = await one(pool, `SELECT * FROM receipts WHERE "targetId"=$1 AND op='update'`, [peers.id])
  assert.equal(receipt.before.fromId, a.id)
  assert.equal(receipt.after.fromId, c.id)
  assert.equal(receipt.after.description, '共同策展')
  assert.equal(receipt.actor, 'manual')
})
test('拒绝自连、伪造对象与双向重复，两个并发保存只有一个成功', async (t) => {
  const { a, b, write, person, link, active } = await setup(t)
  await assert.rejects(person('   '), { status: 400 })
  await assert.rejects(person('甲', { status: 'active' }), { status: 400 })
  await assert.rejects(link('同事', a.id, a.id), /不同/)
  await assert.rejects(link('同事', randomUUID(), a.id), /联系人/)
  await assert.rejects(link('同事', a.id, null), { status: 400 })
  await assert.rejects(write({ kind: 'relation' }, 'create', { title: '一起出席' }), /联系人/)
  const result = await Promise.allSettled([link('合作伙伴', a.id, b.id), link(' 合作伙伴 ', b.id, a.id)])
  assert.equal(result.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(result.find((r) => r.status === 'rejected').reason.status, 409)
  await link('大学同学', null, b.id)
  await assert.rejects(link('大学同学', null, b.id), /相同关系/)
  assert.equal((await active()).length, 2)
  await assert.rejects(write(a, 'complete'), { status: 400 })
})
test('改名保留原连接并使旧编辑失效，历史回执保留当时双方的姓名', async (t) => {
  const { pool, a, b, write, link, relate } = await setup(t)
  const r = await link('同事', a.id, b.id)
  const newer = await write(a, 'update', { title: '林小舟' })
  const latest = await relate(r.id)
  assert.equal(latest.fromName, newer.title)
  assert.equal(latest.fromId, a.id)
  await assert.rejects(write(a, 'update', { description: '旧版本' }), { status: 409 })
  await assert.rejects(write(r, 'update', { title: '邻居' }), { status: 409 })
  assert.equal(
    (await one(pool, `SELECT after FROM receipts WHERE "targetId"=$1 AND op='create'`, [r.id])).after
      .fromName,
    '林舟',
  )
})
test('删除任一端即隐藏关系，双方恢复后自动可见，单独删除的关系不会被复活', async (t) => {
  const { pool, a, b, write, link, active, relate } = await setup(t)
  const pair = await link('朋友', a.id, b.id)
  const mine = await link('大学同学', null, a.id)
  await write(mine, 'delete')
  const goneA = await write(a, 'delete')
  assert.equal((await relate(pair.id)).hidden, true)
  assert.equal(
    (await records(pool)).some((r) => r.id === pair.id),
    false,
  )
  assert.equal((await records(pool, { includeHidden: true })).find((r) => r.id === pair.id).hidden, true)
  await assert.rejects(link('新同事', a.id, b.id), { status: 409 })
  await assert.rejects(write(await relate(mine.id), 'restore'), { status: 409 })
  const goneB = await write(b, 'delete')
  await write(goneA, 'restore')
  assert.deepEqual(await active(), [])
  await write(goneB, 'restore')
  assert.deepEqual(
    (await active()).map((r) => r.id),
    [pair.id],
  )
  await write(await relate(mine.id), 'restore')
  assert.equal((await active()).length, 2)
})
test('恢复历史关系不会覆盖新关系，永久删除需二次确认并保留另一方档案和清理回执', async (t) => {
  const { pool, a, b, write, link, active, relate } = await setup(t)
  const original = await link('校友', a.id, b.id)
  const removed = await write(original, 'delete')
  const replacement = await link('校友', b.id, a.id)
  await assert.rejects(write(removed, 'restore'), { status: 409 })
  const other = await link('同事', null, b.id)
  const gone = await write(a, 'delete')
  await assert.rejects(write(gone, 'purge'), /确认/)
  assert.equal((await list(pool, 'relation')).length, 3)
  await write(gone, 'purge', {}, { confirm: gone.id })
  assert.equal(await get(pool, 'person', a.id), undefined)
  assert.deepEqual(await get(pool, 'person', b.id), b)
  assert.deepEqual(await active(), [other])
  assert.equal(await relate(original.id), undefined)
  assert.equal(await relate(replacement.id), undefined)
  const { rows } = await pool.query("SELECT before FROM receipts WHERE kind='relation' AND op='purge'")
  assert.equal(rows.length, 2)
  assert.ok(rows.every((r) => r.before.purgedWith === a.id))
})
