import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { mutate, records, get } from '../server/store.mjs'
import { local, tx, one } from '../server/db.mjs'

test('一个虚构项目和两条待办，改期、完成、取消、删除与恢复', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const write = async (obj, op, changes = {}, extra = {}) =>
    (await tx(pool, (d) => mutate(d, { ...obj, op, changes, ...extra }))).record
  let p = await write({ kind: 'project' }, 'create', { title: '月湾纸船展' })
  const tomorrow = local().plus({ days: 1 }).toISODate()
  let a = await write({ kind: 'task' }, 'create', {
    title: '折一只蓝色纸船',
    projectId: p.id,
    planDate: tomorrow,
    remindAt: tomorrow + 'T20:00',
  })
  let b = await write({ kind: 'task' }, 'create', { title: '清点画笔' })
  assert.equal(b.dueDate, null)
  assert.equal(b.reminder, null)
  const first = a.reminder.id
  a = await write(a, 'update', { remindAt: tomorrow + 'T21:00' })
  assert.equal(a.remindAt, tomorrow + 'T21:00')
  assert.equal((await one(pool, 'SELECT status FROM reminders WHERE id=$1', [first])).status, 'void')
  p = await write(p, 'update', { title: '月湾纸船节' })
  a = await write(a, 'cancel')
  assert.equal(a.reminder, null)
  assert.equal(a.deletedAt, null)
  p = await write(p, 'delete')
  a = await write(a, 'update', { description: '更新后的说明' })
  p = await write(p, 'restore')
  assert.equal((await get(pool, 'task', a.id)).description, '更新后的说明')
  assert.equal((await get(pool, 'task', a.id)).projectId, p.id)
  b = await write(b, 'complete')
  assert.ok(b.completedAt)
  b = await write(b, 'delete')
  assert.equal((await records(pool)).filter((row) => !row.deletedAt).length, 2)
  await assert.rejects(write(b, 'purge'), /单独确认/)
  b = await write(b, 'restore')
  assert.equal((await records(pool)).filter((row) => !row.deletedAt).length, 3)
  b = await write(b, 'delete')
  await write(b, 'purge', {}, { confirm: b.id })
  assert.equal((await records(pool)).length, 2)
  assert.equal((await one(pool, 'SELECT count(*) FROM receipts')).count, '14')
})
