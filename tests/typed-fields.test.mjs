import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { one, tx, local, migrate } from '../server/db.mjs'
import { mutate, get, records } from '../server/store.mjs'
import { fieldDirectory, manageField } from '../server/person-fields.mjs'
import { birthdayState, setBirthdayDefaults, extendBirthdays } from '../server/birthdays.mjs'
import { defaultAlerts } from '../shared/person-fields.mjs'
import { chat, decide } from '../server/chat.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const create = async (title, ...customFields) =>
    (
      await tx(pool, (db) =>
        mutate(db, {
          op: 'create',
          kind: 'person',
          changes: { title, ...(customFields.length ? { customFields } : {}) },
        }),
      )
    ).record
  const read = (p) => get(pool, 'person', p.id)
  const configure = async (field, type, options) =>
    tx(pool, (db) =>
      manageField(db, { op: 'configure', id: field.id, version: field.version, type, options }),
    )
  return { pool, create, read, configure }
}

test('多选、单选可复用与追加，不能删除已使用选项，类型转换会校验所有联系人', async (t) => {
  const { pool, create, read, configure } = await setup(t)
  const a = await create('林舟', {
    name: '爱好',
    type: 'multi',
    options: ['阅读', '攀岩'],
    value: '阅读、跑步',
  })
  const [hobby] = await fieldDirectory(pool)
  assert.deepEqual(hobby.options, ['阅读', '攀岩', '跑步'])
  const b = await create('闻冬', { fieldId: hobby.id, name: '爱好', value: '摄影、阅读' })
  const [now] = await fieldDirectory(pool)
  assert.deepEqual(now.options, ['阅读', '攀岩', '跑步', '摄影'])
  assert.equal(b.customFields[0].type, 'multi')
  assert.deepEqual(await read(a), a)
  await assert.rejects(configure(hobby, 'multi', hobby.options), { status: 409 })
  await assert.rejects(configure(now, 'multi', ['阅读', '摄影']), /选项/)
  await assert.rejects(configure(now, 'single', now.options), /转换/)
  await assert.rejects(create('另一位', { name: '爱好', value: '跑步、跑步' }), /重复/)
  await configure(now, 'multi', ['摄影', '阅读', '跑步'])
  const c = await create('孟夏', { name: '常用语言', type: 'single', value: '中文' })
  assert.equal(c.customFields[0].type, 'single')
  await assert.rejects(create('另一位', { name: '常用语言', value: '中文、英文' }), /一项/)
  assert.equal((await read(b)).customFields[0].value, '摄影、阅读')
})

test('通用类型保留有效原文并拒绝不合法值；普通日期不会产生提醒', async (t) => {
  const { pool, create } = await setup(t)
  const cases = [
    ['number', '-0.58', '3kg'],
    ['email', 'a@example.invalid', 'xxx'],
    ['phone', '+86 021-12345678', 'abc'],
    ['url', 'https://example.invalid/path', 'javascript:void(0)'],
    ['date', '农历八月十五', '2025年2月29日'],
  ]
  for (const [type, value, invalid] of cases) {
    const p = await create('甲', { type, name: type, value })
    assert.equal(p.customFields[0].value, value)
    await assert.rejects(create('乙', { name: type, value: invalid }), { status: 400 })
    await assert.rejects(create('丙', { name: type, value, alerts: [] }), { status: 400 })
  }
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM birthday_reminders')).n, 0)
})

test('旧文本生日一次迁移，原文和未识别值均保留，重新启动不重复建提醒或覆盖用户类型', async (t) => {
  const { pool, create, read, configure } = await setup(t)
  const a = await create('林舟', { name: '生日', type: 'text', value: '2000年12月12日' })
  const b = await create('闻冬', { name: '生日', value: '需要问本人' })
  const c = await create('小夏', { name: '兴趣', value: '阅读、摄影' })
  // Recreate the schema that preceded the typed-fields migration inside the isolated fixture.
  await pool.query(`ALTER TABLE person_fields DROP COLUMN type,DROP COLUMN options;
    ALTER TABLE person_field_values DROP COLUMN alerts;`)
  const now = local()
  for (let i = 0; i < 2; i++) {
    await migrate(pool)
    await tx(pool, (db) => extendBirthdays(db, now))
    const state = await birthdayState(pool, await records(pool), now)
    assert.equal(state.birthdays.length, 2)
    assert.ok(state.birthdays.find((r) => r.personId === a.id).nextAlert)
    assert.equal(state.birthdays.find((r) => r.personId === b.id).nextAlert, null)
    assert.equal((await read(a)).customFields[0].value, a.customFields[0].value)
    assert.equal((await read(b)).customFields[0].value, b.customFields[0].value)
    assert.deepEqual(await read(c), c)
  }
  const fields = await fieldDirectory(pool)
  await configure(
    fields.find((f) => f.name === '生日'),
    'text',
  )
  await configure(
    fields.find((f) => f.name === '兴趣'),
    'multi',
    [],
  )
  await migrate(pool)
  assert.equal((await read(a)).customFields[0].type, 'text')
  assert.deepEqual((await fieldDirectory(pool)).find((f) => f.name === '兴趣').options, ['阅读', '摄影'])
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM birthday_reminders')).n, 0)
})

test('对话审批前的默认提醒变化使旧卡失效，拒绝后没有新字段和提醒', async (t) => {
  const { pool, create } = await setup(t)
  const p = await create('林舟')
  const text = '请记录林舟的生日是2000年12月12日'
  const turn = await chat(pool, { text }, async () => ({
    summary: '请确认',
    actions: [
      {
        op: 'update',
        kind: 'person',
        evidence: text,
        targetId: p.id,
        changes: { customFields: [{ name: '生日', value: '2000年12月12日' }] },
      },
    ],
  }))
  const pending = await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
  assert.deepEqual(pending.guards.contactFields[0].alerts, defaultAlerts)
  await tx(pool, (db) => setBirthdayDefaults(db, { version: 1, alerts: [] }))
  const approved = await decide(pool, { id: pending.id, decision: 'approve' })
  assert.equal(approved.status, 'failed')
  assert.match(approved.error, /默认生日提醒/)
  assert.deepEqual(await fieldDirectory(pool), [])
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM birthday_reminders')).n, 0)
})
