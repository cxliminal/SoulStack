import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { get, list, mutate } from '../server/store.mjs'
import { fieldDirectory, manageField } from '../server/person-fields.mjs'
import { migrate, one, tx } from '../server/db.mjs'
import { appFor } from '../server/app.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const write = async (person, op, changes, confirm) =>
    (
      await tx(pool, (db) =>
        mutate(db, { kind: 'person', id: person?.id, version: person?.version, op, changes, confirm }),
      )
    ).record
  const update = (person, ...customFields) => write(person, 'update', { customFields })
  const create = (title, ...customFields) =>
    write(null, 'create', { title, ...(customFields.length && { customFields }) })
  const manage = async (op, field, extras) =>
    (
      await tx(pool, (db) =>
        manageField(db, { op, ...(field && { id: field.id, version: field.version }), ...extras }),
      )
    ).record
  const read = (person) => get(pool, 'person', person.id)
  const fields = () => fieldDirectory(pool)
  return { pool, create, read, update, write, manage, fields }
}
const birthday = { name: '生日', value: '2000年12月12日' }
const fieldOf = (person, name = '生日') => person.customFields?.find((p) => p.name === name)

test('相同名称的键在并发保存中只创建一次，独立编辑和移除不改变其他人的值', async (t) => {
  const { pool, create, update, read, fields, write } = await setup(t)
  const city = { name: '常住地', value: '上海\n杭州' }
  const [a, b] = await Promise.all([
    create('林舟', birthday, city),
    create('闻冬', { name: '  生日 ', value: '五月初五' }),
  ])
  const fieldId = fieldOf(a).fieldId
  assert.equal(fieldOf(b).fieldId, fieldId)
  assert.equal((await fields()).length, 2)
  await migrate(pool)
  assert.deepEqual(await read(a), a)
  const revised = await update(a, { fieldId, name: '生日', value: '十二月十二日' })
  assert.equal(fieldOf(revised).value, '十二月十二日')
  assert.equal(fieldOf(revised, city.name).value, city.value)
  const base = await write(revised, 'update', { description: '新备注' })
  assert.deepEqual(base.customFields, revised.customFields)
  const removed = await update(base, { fieldId, name: '生日', value: null })
  assert.equal(removed.customFields.length, 1)
  assert.deepEqual(await read(b), b)
  assert.equal((await fields()).find((f) => f.id === fieldId).usageCount, 1)
  const empty = await update(b, { fieldId, name: '生日', value: null })
  assert.equal(empty.customFields, undefined)
  assert.equal((await fields()).find((f) => f.id === fieldId).usageCount, 0)
  assert.equal(fieldOf(await update(empty, birthday)).fieldId, fieldId)
})

test('全局重命名更新显示、保留原值及回执，并阻止旧编辑或伪造字段 ID 写入', async (t) => {
  const { pool, create, update, read, manage, fields } = await setup(t)
  const a = await create('林舟', birthday)
  const b = await create('闻冬', { ...birthday, value: '1997年1月1日' })
  const other = await create('孟夏')
  const [old] = await fields()
  const renamed = await manage('rename', old, { name: '出生日期' })
  assert.equal(renamed.id, old.id)
  for (const person of [a, b]) {
    const current = await read(person)
    assert.equal(current.version, person.version + 1)
    assert.deepEqual(current.customFields, [{ ...fieldOf(person), name: renamed.title }])
  }
  assert.deepEqual(await read(other), other)
  await assert.rejects(update(a, birthday), { status: 409 })
  await assert.rejects(manage('archive', old), { status: 409 })
  await assert.rejects(update(other, { fieldId: old.id, ...birthday }), { status: 409 })
  await assert.rejects(update(other, { fieldId: randomUUID(), name: renamed.title, value: '10月1日' }), {
    status: 409,
  })
  await assert.rejects(update(other, { fieldId: old.id, name: renamed.title, value: null }), { status: 409 })
  assert.deepEqual(await read(other), other)
  const receipt = await one(pool, 'SELECT before,after FROM receipts WHERE "targetId"=$1', [old.id])
  assert.equal(receipt.before.title, old.name)
  assert.equal(receipt.after.title, renamed.title)
  assert.ok(!JSON.stringify(receipt).includes(birthday.value))
  const personLog = await one(pool, 'SELECT after FROM receipts WHERE "targetId"=$1', [a.id])
  assert.deepEqual(personLog.after.customFields, a.customFields)
})

test('停用不丢失历史，仍可修改已有值；回收站也阻止删除，永久删除联系人只清理该人的值', async (t) => {
  const { create, read, update, write, manage, fields } = await setup(t)
  const a = await create('林舟', birthday)
  const b = await create('闻冬')
  const [initial] = await fields()
  const muted = await manage('archive', initial)
  assert.equal(fieldOf(await read(a)).archived, true)
  await assert.rejects(update(b, birthday), /停用/)
  await assert.rejects(manage('create', null, { name: '生日' }), /停用/)
  const revised = await update(await read(a), { ...birthday, value: '农历冬月十二' })
  const dropped = await update(revised, { name: '生日', value: null })
  assert.equal(dropped.customFields, undefined)
  const active = await manage('restore', muted)
  const trash = await write(await update(b, birthday), 'delete')
  const [used] = await fields()
  assert.equal(used.id, active.id)
  assert.equal(used.usageCount, 1)
  assert.equal(used.trashedCount, 1)
  await assert.rejects(manage('delete', used, { confirm: used.id }), { status: 409 })
  const restored = await write(trash, 'restore')
  assert.equal(fieldOf(restored).value, birthday.value)
  const deleted = await write(restored, 'delete')
  await write(deleted, 'purge', {}, deleted.id)
  assert.equal((await fields())[0].usageCount, 0)
  await assert.rejects(manage('delete', used, { confirm: randomUUID() }), { status: 400 })
  await manage('delete', used, { confirm: used.id })
  assert.deepEqual(await fields(), [])
  assert.deepEqual(await read(a), dropped)
})

test('空白、重复、保留名称和超长值被拒绝，整次编辑回滚，特殊名称只作数据保存', async (t) => {
  const { pool, create, update, read, manage, fields } = await setup(t)
  const first = await manage('create', null, { name: '  ＶＩＰ   ID  ' })
  assert.equal(first.title, 'VIP ID')
  await assert.rejects(manage('create', null, { name: 'vip id' }), { status: 409 })
  const second = await manage('create', null, { name: '爱好' })
  await assert.rejects(manage('rename', second, { name: 'Vip  Id' }), { status: 409 })
  const person = await create(
    '林舟',
    { name: 'vip ID', value: '001' },
    { name: '__proto__', value: '仅作文字' },
  )
  assert.equal(fieldOf(person, 'VIP ID').fieldId, first.id)
  assert.equal(fieldOf(person, '__proto__').value, '仅作文字')
  const before = await fields()
  for (const name of ['', '  ', '\u200b', 'abc\0', '姓名', '邮箱', 'a'.repeat(81)]) {
    await assert.rejects(manage('create', null, { name }), { status: 400 })
    await assert.rejects(update(person, { name, value: 'x' }), { status: 400 })
  }
  for (const value of [' ', 'v'.repeat(4001), '\0', {}, [], true]) {
    await assert.rejects(update(person, { name: '描述', value }), { status: 400 })
  }
  await assert.rejects(create('坏数据', birthday, { name: ' 生日', value: '不同值' }), { status: 400 })
  await assert.rejects(update(person, birthday, { name: '爱好', value: null }), { status: 409 })
  await assert.rejects(update(person, { ...birthday, archived: true }), { status: 400 })
  assert.deepEqual(await fields(), before)
  assert.deepEqual(await read(person), person)
  assert.equal((await list(pool, 'person')).length, 1)
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM receipts')).n, 3)
})

test('大量字段通过本机接口保存，字段管理只提供名称、状态和人数，不暴露个人内容', async (t) => {
  const { pool } = await setup(t)
  const server = appFor(pool).listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => server.close())
  const address = 'http://127.0.0.1:' + server.address().port + '/api/'
  const customFields = Array.from({ length: 250 }, (_, i) => ({
    name: '补充资料' + i,
    value: '文本'.repeat(i ? 100 : 2000),
  }))
  const response = await fetch(address + 'records', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
    body: JSON.stringify({ op: 'create', kind: 'person', changes: { title: '林舟', customFields } }),
  })
  assert.equal(response.status, 200)
  const { record } = await response.json()
  const state = await (await fetch(address + 'state')).json()
  assert.equal(state.personFields.length, 250)
  assert.ok(state.personFields.every((f) => f.usageCount === 1 && !('value' in f)))
  assert.equal(state.records[0].customFields.length, 250)
  assert.deepEqual(state.records[0], record)
  assert.equal(fieldOf(record, '补充资料0').value, customFields[0].value)
})
