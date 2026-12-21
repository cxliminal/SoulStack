import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { migrate, one, tx } from '../server/db.mjs'
import { mutate, get, list } from '../server/store.mjs'
import { chat, decide } from '../server/chat.mjs'
import { createRelations, manageRelationType, relationTypes } from '../server/relation-types.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const write = async (r, op, changes = {}, confirm) =>
    (await tx(pool, (db) => mutate(db, { ...r, op, changes, confirm }))).record
  const person = (title) => write({ kind: 'person' }, 'create', { title })
  const a = await person('林舟'),
    b = await person('周予'),
    c = await person('闻冬')
  const link = (fromId, toId, title, extra = {}) =>
    write({ kind: 'relation' }, 'create', { fromId, toId, title, ...extra })
  const batch = (fromId, toIds, title, extra = {}) =>
    tx(pool, (db) => createRelations(db, { fromId, toIds, title, ...extra }, mutate))
  const types = () => relationTypes(pool)
  const manage = async (op, type, name, confirm) =>
    (
      await tx(pool, (db) =>
        manageRelationType(db, {
          op,
          ...(type && { id: type.id, version: type.version }),
          ...(name && { name }),
          ...(confirm && { confirm }),
        }),
      )
    ).record
  const create = (name) => manage('create', null, name)
  return { pool, write, a, b, c, link, batch, types, manage, create }
}

test('从旧自由名称迁移，保留两两关系、备注、回收站及版本，反复迁移不重复', async (t) => {
  const { pool, a, b, c, types } = await setup(t)
  // This fixture owns a fresh temporary database. Recreate the old table shape.
  await pool.query('ALTER TABLE relations DROP COLUMN "typeId"')
  const legacy = (
    await pool.query(
      `
    INSERT INTO relations ("fromId","toId",title,description,version,"deletedAt")
    VALUES (NULL,$1,'同事','在同一组',4,NULL),($1,$2,'同事','合作过',2,now()),($2,$3,'朋友','',1,NULL)
    RETURNING *`,
      [a.id, b.id, c.id],
    )
  ).rows
  await migrate(pool)
  const initial = await types()
  assert.equal(initial.length, 2)
  const coworker = initial.find((type) => type.name === '同事')
  assert.equal(coworker.usageCount, 2)
  assert.equal(coworker.trashedCount, 1)
  for (const old of legacy) {
    const edge = await get(pool, 'relation', old.id)
    for (const [key, value] of Object.entries(old)) assert.equal(edge[key], value)
    assert.equal(edge.typeId, initial.find((type) => type.name === old.title).id)
  }
  await migrate(pool)
  assert.deepEqual(await types(), initial)
})

test('批量添加只连选中一方，各有回执。任一人重复或失效会回滚新类型、关系和回执', async (t) => {
  const { pool, a, b, c, batch, link, types } = await setup(t)
  await assert.rejects(batch(a.id, [b.id, c.id, randomUUID()], '合伙人'), { status: 409 })
  await assert.rejects(batch(null, [a.id, a.id], '合伙人'), /重复/)
  await assert.rejects(batch(a.id, [a.id, b.id], '合伙人'), /不同/)
  assert.deepEqual(await types(), [])
  assert.deepEqual(await list(pool, 'relation'), [])
  const { records, receipts } = await batch(a.id, [b.id, c.id], '合伙人', { description: '共同策展' })
  assert.deepEqual(
    records.map((r) => [r.fromId, r.toId, r.title, r.description]),
    [
      [a.id, b.id, '合伙人', '共同策展'],
      [a.id, c.id, '合伙人', '共同策展'],
    ],
  )
  assert.equal((await types()).length, 1)
  assert.equal(records[0].typeId, records[1].typeId)
  assert.deepEqual(
    receipts.map((r) => r.targetId),
    records.map((r) => r.id),
  )
  assert.equal(new Set(receipts.map((r) => r.id)).size, 2)
  await assert.rejects(batch(b.id, [c.id, a.id], '合伙人'), /相同关系/)
  assert.equal((await list(pool, 'relation')).length, 2)
  assert.equal(
    (await one(pool, "SELECT count(*)::int AS total FROM receipts WHERE kind='relation'")).total,
    2,
  )
  const self = await link(null, a.id, ' 合伙人 ')
  assert.equal(self.typeId, records[0].typeId)
  assert.equal((await types())[0].usageCount, 3)
})

test('类型改名更新每条关系与版本，历史不变。停用后只保留原有关系，不可挪给新人', async (t) => {
  const { pool, write, a, b, c, link, batch, types, manage, create } = await setup(t)
  const original = await create(' Team ')
  await assert.rejects(create('ＴＥＡＭ'), { status: 409 })
  const edge = await link(a.id, b.id, 'team')
  const trashed = await write(await link(null, c.id, 'TEAM'), 'delete')
  assert.equal(edge.title, 'Team')
  assert.equal(edge.typeId, original.id)
  const renamed = await manage('rename', original, '同事')
  await assert.rejects(manage('archive', original), { status: 409 })
  await assert.rejects(link(a.id, c.id, 'Team', { typeId: original.id, typeVersion: original.version }), {
    status: 409,
  })
  await assert.rejects(write(edge, 'update', { description: '过时修改' }), { status: 409 })
  assert.equal(renamed.id, original.id)
  for (const old of [edge, trashed]) {
    const updated = await get(pool, 'relation', old.id)
    assert.equal(updated.version, old.version + 1)
    assert.equal(updated.title, '同事')
    assert.equal(updated.typeId, original.id)
    assert.equal(updated.deletedAt, old.deletedAt)
    assert.equal(
      (await one(pool, 'SELECT after FROM receipts WHERE op=\'create\' AND "targetId"=$1', [old.id])).after
        .title,
      'Team',
    )
  }
  const receipt = await one(
    pool,
    "SELECT before,after FROM receipts WHERE kind='relationType' AND op='update'",
  )
  assert.equal(receipt.before.title, 'Team')
  assert.equal(receipt.after.title, '同事')
  const archived = await manage('archive', renamed)
  await assert.rejects(create(' 同事 '), /停用/)
  await assert.rejects(link(null, b.id, '同事'), /停用/)
  await assert.rejects(batch(null, [b.id, a.id], '同事', { typeId: archived.id }), /停用/)
  const restored = await write(await get(pool, 'relation', trashed.id), 'restore')
  assert.equal(restored.typeArchived, true)
  const updated = await write(restored, 'update', { description: '历史关联' })
  await assert.rejects(write(updated, 'update', { toId: a.id }), /停用/)
  const friend = await link(null, b.id, '朋友')
  await assert.rejects(write(friend, 'update', { title: '同事' }), /停用/)
  await assert.rejects(manage('rename', archived, '朋友'), { status: 409 })
  const active = await manage('restore', archived)
  const moved = await write(friend, 'update', {
    title: '同事',
    typeId: active.id,
    typeVersion: active.version,
  })
  assert.equal(moved.typeId, active.id)
  assert.equal((await types()).find((t) => t.id === active.id).usageCount, 3)
})

test('占用保护包含关系与联系人的回收站，最后一条永久删除后仍需显式确认', async (t) => {
  const { a, b, write, link, types, manage } = await setup(t)
  const edge = await link(a.id, b.id, '父子')
  const [type] = await types()
  const erase = () => manage('delete', type, undefined, type.id)
  await assert.rejects(erase(), /使用/)
  const removed = await write(edge, 'delete')
  await assert.rejects(erase(), /使用/)
  await write(removed, 'restore')
  const hidden = await write(a, 'delete')
  assert.equal((await types())[0].trashedCount, 1)
  await assert.rejects(erase(), /使用/)
  await write(hidden, 'purge', {}, a.id)
  assert.equal((await types())[0].usageCount, 0)
  await assert.rejects(manage('delete', type, undefined, randomUUID()), /确认/)
  await erase()
  assert.deepEqual(await types(), [])
})

test('模拟对话同名复用，批准前不创建类型，已停用或待审批时改名均不可绕过', async (t) => {
  const { pool, a, b, c, create, manage, types } = await setup(t)
  async function request(person, title) {
    const text = '记录' + person.title + '是我的' + title
    const turn = await chat(pool, { text }, async () => ({
      summary: '补录关系',
      actions: [
        {
          kind: 'relation',
          op: 'create',
          changes: { title, fromId: null, toId: person.id },
          evidence: text,
          targetId: null,
          dependsOn: null,
        },
      ],
    }))
    const proposal = await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
    return { turn, proposal }
  }
  const approve = (p) => decide(pool, { id: p.id, decision: 'approve' })
  const type = await create('同事')
  const { proposal: first } = await request(a, '同事')
  assert.equal(first.changes.typeId, type.id)
  assert.equal((await types())[0].usageCount, 0)
  assert.equal((await approve(first)).status, 'executed')
  assert.equal((await types())[0].usageCount, 1)
  const { proposal: pending } = await request(b, '同事')
  const renamed = await manage('rename', type, '合伙人')
  assert.equal((await approve(pending)).status, 'failed')
  await manage('archive', renamed)
  const retired = await request(b, '合伙人')
  assert.equal(retired.turn.status, 'failed')
  assert.match(retired.turn.error, /停用/)
  const { proposal: newType } = await request(c, '朋友')
  assert.equal((await types()).length, 1)
  assert.equal((await approve(newType)).status, 'executed')
  assert.equal((await types()).length, 2)
  assert.equal((await list(pool, 'relation')).length, 2)
})
