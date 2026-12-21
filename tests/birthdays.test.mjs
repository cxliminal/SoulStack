import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { local, tx, one, zone, migrate } from '../server/db.mjs'
import { get, mutate, records } from '../server/store.mjs'
import { manageField, fieldDirectory } from '../server/person-fields.mjs'
import { tick } from '../server/worker.mjs'
import { birthdayPlan, birthdayState, extendBirthdays, setBirthdayDefaults } from '../server/birthdays.mjs'
import { defaultAlerts } from '../shared/person-fields.mjs'

const localTime = (s) => DateTime.fromISO(s, { zone })
const fmt = (s) => localTime(s).toFormat("yyyy-MM-dd'T'HH:mm")
const birth = (value, alerts) => ({ name: '生日', value, ...(alerts !== undefined && { alerts }) })
const day = local().plus({ days: 20 }).startOf('day')
const signature = day.toFormat('M月d日')
const legacyDefaults = [10, 1, 0].map((days) => ({ days, time: '08:00' }))

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const write = async (p, op, changes, confirm) =>
    (
      await tx(pool, (db) =>
        mutate(db, { kind: 'person', id: p?.id, version: p?.version, op, changes, confirm }),
      )
    ).record
  const create = (title, item = birth(signature)) => write(null, 'create', { title, customFields: [item] })
  const edit = (p, item) => write(p, 'update', { customFields: [item] })
  const read = (p) => get(pool, 'person', p.id)
  const due = async (p) =>
    (
      await pool.query(
        `SELECT * FROM birthday_reminders WHERE "personId"=$1 AND status='pending' ORDER BY "scheduledAt"`,
        [p.id],
      )
    ).rows
  const defaults = (version, alerts) => tx(pool, (db) => setBirthdayDefaults(db, { version, alerts }))
  const field = async (op, props = {}) =>
    tx(pool, async (db) => {
      const [{ id, version }] = await fieldDirectory(db)
      return manageField(db, { id, version, op, ...props })
    })
  return { pool, create, read, edit, write, due, defaults, field }
}

test('公历、农历生日按北京时间计算跨年、闰日、无闰月，错过的提醒不会因首次填写而补发', () => {
  const jan = birthdayPlan('2000年1月3日', defaultAlerts, localTime('2026-12-01'))
  assert.deepEqual(
    jan.slice(0, 2).map((e) => fmt(e.scheduledAt)),
    ['2026-12-27T08:00', '2027-01-02T08:00'],
  )
  assert.equal(jan[2].birthday, '2028-01-03')
  const moon = birthdayPlan('农历正月初一', defaultAlerts, localTime('2026-02-15'))
  assert.deepEqual(
    moon.slice(0, 2).map((e) => fmt(e.scheduledAt)),
    ['2026-02-16T08:00', '2027-01-30T08:00'],
  )
  assert.equal(moon[1].birthday, '2027-02-06')
  const leap = birthdayPlan('2000年2月29日', [{ days: 0, time: '13:07' }], localTime('2027-01-01'))
  assert.deepEqual(
    leap.slice(0, 2).map((e) => fmt(e.scheduledAt)),
    ['2027-02-28T13:07', '2028-02-29T13:07'],
  )
  assert.equal(
    birthdayPlan('农历闰六月初一', defaultAlerts, localTime('2026-01-01'))[0].birthday,
    birthdayPlan('农历六月初一', defaultAlerts, localTime('2026-01-01'))[0].birthday,
  )
  assert.deepEqual(birthdayPlan('大约十月', defaultAlerts, local()), [])
})

test('提前七天和一天的默认提醒逐条投递，并发与重启不重复，第二年仍生效', async (t) => {
  const { pool, create, edit, due } = await setup(t)
  const p = await create('林舟')
  assert.deepEqual(p.customFields[0].alerts, defaultAlerts)
  assert.equal(p.customFields[0].useDefault, true)
  const list = await due(p)
  assert.deepEqual(
    list.slice(0, 4).map((r) => r.days),
    [7, 1, 7, 1],
  )
  const messages = []
  const send = async (message) => {
    messages.push(message)
    await assert.rejects(edit(p, birth(signature, [])), /正在投递/)
  }
  assert.equal(await tick(pool, send, new Date(Date.parse(list[0].scheduledAt) - 1)), null)
  for (const r of list.slice(0, 4)) {
    const now = new Date(r.scheduledAt)
    await Promise.all([tick(pool, send, now), tick(pool, send, now)])
    await migrate(pool)
    assert.equal(await tick(pool, send, now), null)
    assert.equal(messages.at(-1).id, r.id)
    assert.match(messages.at(-1).title, /林舟的生日/)
    assert.match(messages.at(-1).body, r.days ? new RegExp('提前' + r.days + '天') : /当天/)
  }
  assert.equal(messages.length, 4)
  assert.equal(new Set(messages.map((m) => m.id)).size, 4)
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM tasks')).n, 0)
})

test('升级旧出厂设置只替换继承的待发送提醒，保留个人覆盖、一日前提醒和投递历史', async (t) => {
  const { pool, create, read, due } = await setup(t)
  const now = local()
  await pool.query('UPDATE birthday_config SET alerts=$1,"plannedOn"=$2', [
    JSON.stringify(legacyDefaults),
    now.toISODate(),
  ])
  const inherited = await create('小安')
  const custom = await create('小许', birth(signature, legacyDefaults))
  const muted = await create('小柳', birth(signature, []))
  const soon = await create('小白', birth(now.plus({ days: 3 }).toFormat('M月d日')))
  const lunar = await create('小秋', birth('农历八月十五'))
  const original = await due(inherited)
  const own = await due(custom)
  const history = await one(
    pool,
    `INSERT INTO birthday_reminders ("personId","fieldId",birthday,days,"scheduledAt",status,"sentAt")
     VALUES ($1,$2,$3,10,$4,'sent',$4) RETURNING *`,
    [
      soon.id,
      soon.customFields[0].fieldId,
      now.plus({ days: 3 }).toISODate(),
      now.minus({ days: 7 }).set({ hour: 8 }).startOf('hour').toJSDate(),
    ],
  )
  await migrate(pool)
  assert.deepEqual(await one(pool, 'SELECT version,alerts FROM birthday_config'), {
    version: 2,
    alerts: defaultAlerts,
  })
  const updated = await due(inherited)
  assert.equal(updated[1].id, original[1].id)
  for (const p of [inherited, lunar, soon]) {
    const expected = birthdayPlan(p.customFields[0].value, defaultAlerts, now)
    const actual = await due(p)
    assert.deepEqual(
      actual.map(({ birthday, days, scheduledAt }) => ({ birthday, days, scheduledAt })),
      expected,
    )
  }
  await tx(pool, (db) => extendBirthdays(db, now))
  await migrate(pool)
  assert.deepEqual(await due(inherited), updated)
  assert.deepEqual(await one(pool, 'SELECT * FROM birthday_reminders WHERE id=$1', [history.id]), history)
  assert.deepEqual(await due(custom), own)
  assert.deepEqual(await read(custom), custom)
  assert.deepEqual(await due(muted), [])
  assert.deepEqual(await read(muted), muted)
  assert.equal((await read(inherited)).version, inherited.version + 1)
})

test('用户主动保存的旧版规则或关闭状态不随升级改变', async (t) => {
  const { pool, create, due, defaults } = await setup(t)
  const p = await create('小林')
  await defaults(1, legacyDefaults)
  const own = await due(p)
  await migrate(pool)
  assert.deepEqual(await due(p), own)
  await defaults(2, [])
  await migrate(pool)
  assert.deepEqual(await due(p), [])
  assert.deepEqual((await one(pool, 'SELECT alerts FROM birthday_config')).alerts, [])
})

test('全局默认只同步继承者，独立设置、关闭、恢复默认、改生日、归档、移除和回收站重排', async (t) => {
  const { pool, create, read, edit, due, write, defaults, field } = await setup(t)
  const a = await create('林舟')
  const b = await create('闻冬', birth(signature, [{ days: 2, time: '18:16' }]))
  const c = await create('孟夏', birth(signature, []))
  await defaults(1, [{ days: 5, time: '20:01' }])
  await assert.rejects(defaults(1, []), { status: 409 })
  assert.equal(fmt((await due(a))[0].scheduledAt), day.minus({ days: 5 }).toISODate() + 'T20:01')
  assert.equal(fmt((await due(b))[0].scheduledAt), day.minus({ days: 2 }).toISODate() + 'T18:16')
  assert.deepEqual(await due(c), [])
  assert.equal((await read(b)).version, b.version)
  const newer = await edit(b, birth(day.plus({ days: 1 }).toFormat('M月d日')))
  assert.equal((await due(newer))[0].days, 2)
  assert.equal((await due(newer))[0].birthday, day.plus({ days: 1 }).toISODate())
  await edit(newer, birth(signature, null))
  assert.equal((await due(b))[0].days, 5)
  const trash = await write(await read(a), 'delete')
  assert.deepEqual(await due(a), [])
  await write(trash, 'restore')
  assert.equal((await due(a))[0].days, 5)
  await field('archive')
  assert.deepEqual(await due(a), [])
  assert.deepEqual(await due(b), [])
  await field('restore')
  assert.equal((await due(a))[0].days, 5)
  assert.deepEqual(await due(c), [])
  await edit(await read(a), birth(null))
  assert.deepEqual(await due(a), [])
  await write(await write(await read(b), 'delete'), 'purge', {}, b.id)
  assert.deepEqual(await due(b), [])
  const state = await birthdayState(pool, await records(pool), local())
  assert.equal(state.birthdays.length, 1)
  assert.equal(state.birthdays[0].nextAlert, null)
})

test('延迟、过期、投递中断和系统权限拒绝保留状态且不会重复发送', async (t) => {
  const { pool, create, due } = await setup(t)
  const p = await create('测试')
  const list = await due(p)
  const send = async () => {
    throw new Error('未授权')
  }
  const at = (index, hours = 0) => new Date(Date.parse(list[index].scheduledAt) + hours * 3600000)
  assert.equal((await tick(pool, send, at(0, 25))).status, 'missed')
  const failed = await tick(pool, send, at(1))
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, '未授权')
  const sent = await tick(pool, async (m) => assert.match(m.body, /延迟补发/), at(2, 2))
  assert.equal(sent.status, 'sent')
  assert.equal(sent.delayed, true)
  await pool.query(`UPDATE birthday_reminders SET status='sending',"claimedAt"=$1 WHERE id=$2`, [
    at(3),
    list[3].id,
  ])
  assert.equal(await tick(pool, send, at(3, 1)), null)
  assert.equal(
    (await one(pool, 'SELECT status FROM birthday_reminders WHERE id=$1', [list[3].id])).status,
    'unknown',
  )
})

test('无效日期、非法提前天数、时间或重复规则不产生值、回执和待发送记录', async (t) => {
  const { pool, create, defaults } = await setup(t)
  for (const value of ['2025-02-29', '农历二月三十一', '不确定'])
    await assert.rejects(create('甲', birth(value)), /日期/)
  for (const alerts of [
    [{ days: -1, time: '00:00' }],
    [{ days: 366, time: '23:00' }],
    [{ days: 1, time: '24:00' }],
    [...defaultAlerts, ...defaultAlerts],
  ]) {
    await assert.rejects(create('乙', birth(signature, alerts)), { status: 400 })
    await assert.rejects(defaults(1, alerts), { status: 400 })
  }
  assert.deepEqual(await records(pool), [])
  assert.deepEqual(await fieldDirectory(pool), [])
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM receipts')).n, 0)
})
