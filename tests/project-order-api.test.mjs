import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appFor } from '../server/app.mjs'
import { createBackup, restoreBackup } from '../server/backup.mjs'
import { local, migrate, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { fixture } from './fixture.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  const now = local()
  const app = appFor(pool, { clock: () => now })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await app.locals.closeAgents?.()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
    await close()
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  const state = async (tag, status = 200) => {
    const response = await fetch(base + 'state', { headers: tag ? { 'If-None-Match': tag } : {} })
    assert.equal(response.status, status)
    if (status === 304) return
    const { projectOrder, records } = await response.json()
    return { projectOrder, records, tag: response.headers.get('etag') }
  }
  const save = async (body, status = 200) => {
    const response = await fetch(base + 'project-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify(body),
    })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }
  const result = await pool.query("INSERT INTO projects(title) VALUES ('甲'),('乙'),('丙') RETURNING id")
  return { pool, state, save, ids: result.rows.map((p) => p.id) }
}

test('项目置顶、手动顺序、排序字段独立保存，可清空，重启后保留且不改项目版本和更新时间', async (t) => {
  const {
    pool,
    state,
    save,
    ids: [a, b, c],
  } = await setup(t)
  const first = await state()
  const initial = { version: 0, pinned: [], order: [], sort: { key: 'createdAt', dir: 'desc' } }
  assert.deepEqual(first.projectOrder, initial)
  await state(first.tag, 304)
  const pins = await save({ version: 0, pinned: [c, b] })
  assert.deepEqual(pins, { ...initial, version: 1, pinned: [c, b] })
  const next = await state(first.tag)
  assert.deepEqual(next.projectOrder, pins)
  const change = { order: [b, a, c], sort: { key: 'manual', dir: 'asc' } }
  const manual = await save({ version: 1, ...change })
  assert.deepEqual(manual, { ...pins, ...change, version: 2 })
  const sort = { key: 'progress', dir: 'desc' }
  const automatic = await save({ version: 2, sort })
  assert.deepEqual(automatic, { ...manual, sort, version: 3 })
  await migrate(pool)
  const reloaded = await state()
  assert.deepEqual(reloaded.projectOrder, automatic)
  assert.deepEqual(reloaded.records, first.records)
  assert.deepEqual(await save({ version: 3, pinned: [], order: [] }), { ...initial, version: 4, sort })
})

test('项目排序拒绝过期、重复、非项目或非法设置，冲突不能覆盖新窗口的更改', async (t) => {
  const {
    pool,
    state,
    save,
    ids: [a, b],
  } = await setup(t)
  const task = (await pool.query("INSERT INTO tasks(title) VALUES('待办') RETURNING id")).rows[0]
  const active = await save({ version: 0, pinned: [a] })
  await save({ version: 0, pinned: [b] }, 409)
  await save({ version: 1, pinned: [], order: [task.id] }, 409)
  for (const change of [
    {},
    { pinned: [a, a.toUpperCase()] },
    { order: [a, a] },
    { order: [null] },
    { pinned: 'x' },
    { sort: { key: 'unavailable', dir: 'desc' } },
    { sort: { key: 'status', dir: 'up' } },
    { sort: {}, extra: true },
  ])
    await save({ version: 1, ...change }, 400)
  await save({ pinned: [b] }, 400)
  assert.deepEqual((await state()).projectOrder, active)
})

test('回收站隐藏项目，其他项目重排保留其原位，恢复后旧窗口不能误清除，永久删除同步清理', async (t) => {
  const {
    pool,
    state,
    save,
    ids: [a, b, c],
  } = await setup(t)
  const change = (op, version) =>
    tx(pool, (db) => mutate(db, { kind: 'project', op, id: b, version, confirm: b }))
  await save({ version: 0, pinned: [b, a], order: [a, b, c] })
  await change('delete', 1)
  const hidden = (await state()).projectOrder
  assert.deepEqual(hidden.pinned, [a])
  assert.deepEqual(hidden.order, [a, c])
  await save({ version: hidden.version, pinned: [b] }, 409)
  const changed = await save({ version: hidden.version, pinned: [c], order: [c, a] })
  assert.deepEqual(changed.pinned, [c])
  await change('restore', 2)
  const restored = (await state()).projectOrder
  assert.deepEqual(restored.pinned, [b, c])
  assert.deepEqual(restored.order, [c, b, a])
  await save({ version: changed.version, pinned: [] }, 409)
  await change('delete', 3)
  await change('purge', 4)
  const settings = (await pool.query('SELECT pinned,manual FROM project_order_settings')).rows[0]
  assert.deepEqual(settings, { pinned: [c], manual: [c, a] })
})

test('备份恢复保留项目顺序，过期窗口不能覆盖恢复后的设置', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ss-project-order-'))
  for (const key of ['SOULSTACK_BACKUP_DIR', 'SOULSTACK_MEETING_AUDIO_DIR']) {
    const previous = process.env[key]
    process.env[key] = join(dir, key)
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  t.after(() => rm(dir, { recursive: true, force: true }))
  const {
    pool,
    state,
    save,
    ids: [a, b, c],
  } = await setup(t)
  const prior = await save({ version: 0, pinned: [c], order: [b, c, a], sort: { key: 'manual', dir: 'asc' } })
  const backup = await createBackup(pool, { trigger: 'manual' })
  const recent = await save({ version: prior.version, pinned: [], order: [] })
  await restoreBackup(pool, backup.id, { confirmFilename: backup.filename })
  const restored = (await state()).projectOrder
  assert.deepEqual(restored, { ...prior, version: restored.version })
  assert.ok(restored.version > recent.version)
  await save({ version: recent.version, pinned: [] }, 409)
})
