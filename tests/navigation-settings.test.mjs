import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'
import { migrate } from '../server/db.mjs'
import { createCustomExtension, deleteCustomExtension } from '../server/modules.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  const app = appFor(pool, {})
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await app.locals.closeAgents?.()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
    await close()
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  async function send(body, status = 200, options = {}) {
    const res = await fetch(base + (body ? 'navigation' : 'state'), {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local', ...options },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (status === null) {
      await res.arrayBuffer()
      return res.status
    }
    assert.equal(res.status, status)
    if (res.status === 304) return null
    const value = await res.json()
    return { ...value, tag: res.headers.get('etag') }
  }
  return { pool, send, base }
}
const original = ['today', 'tasks', 'projects', 'chat'].map((key) => ({ key }))
test('导航跨端保存、改名换图标、缓存刷新及重复启动后保留', async (t) => {
  const { send, pool } = await setup(t)
  const state = await send()
  assert.deepEqual(state.navigation, { items: original, revision: null, compact: null })
  await send(null, 304, { 'If-None-Match': state.tag })
  const items = [
    { key: 'notes', label: '我的随记', icon: 'bookmark' },
    { key: 'tasks', icon: 'calendar' },
    { key: 'meetings' },
  ]
  const updated = await send({ revision: null, items, compact: true })
  assert.ok(updated.navigation.revision)
  const next = await send(null, 200, { 'If-None-Match': state.tag })
  assert.deepEqual(next.navigation, { items, revision: updated.navigation.revision, compact: true })
  const r = await send({ revision: updated.navigation.revision, compact: false })
  assert.deepEqual(r.navigation.items, items)
  await migrate(pool)
  assert.deepEqual((await send()).navigation, r.navigation)
  await send({ revision: updated.navigation.revision, items: [] }, 409)
  assert.deepEqual((await send()).navigation, r.navigation)
  const bare = await send({ revision: r.navigation.revision, items: [] })
  assert.deepEqual(bare.navigation.items, [])
})
test('升级只移除日历快捷入口，保留其他按钮、紧凑模式和未安装扩展，旧窗口不能写回', async (t) => {
  const { pool, send } = await setup(t)
  const legacy = { key: 'calendar', label: '我的安排', icon: 'star' }
  const items = [{ key: 'notes', icon: 'calendar' }, { key: 'mcp' }, { key: 'tasks', label: '工作' }]
  const prior = [items[0], legacy, ...items.slice(1)]
  const {
    rows: [old],
  } = await pool.query('INSERT INTO navigation_settings(items,compact) VALUES($1,true) RETURNING revision', [
    JSON.stringify(prior),
  ])
  await migrate(pool)
  const read = async () =>
    (await pool.query('SELECT items,compact,revision FROM navigation_settings')).rows[0]
  const updated = await read()
  assert.deepEqual(updated.items, items)
  assert.equal(updated.compact, true)
  assert.notEqual(updated.revision, old.revision)
  assert.deepEqual((await send()).navigation.items, [items[0], items[2]])
  await send({ revision: old.revision, items: prior }, 409)
  await migrate(pool)
  assert.deepEqual(await read(), updated)
  await pool.query('UPDATE navigation_settings SET items=$1', [JSON.stringify([legacy])])
  await migrate(pool)
  assert.deepEqual((await read()).items, [])
})
test('导航拒绝无效入口和标签，不允许把链接或未安装模块塞入导航', async (t) => {
  const { send } = await setup(t)
  for (const items of [
    [{ key: 'notes' }, { key: 'notes' }],
    [{ key: 'launcher' }],
    [{ key: 'calendar' }],
    [{ key: 'tasks/calendar' }],
    [{ key: 'mcp' }],
    [{ key: 'ext/removed' }],
    [{ key: 'https://example.org' }],
    [{ key: '__proto__' }],
    [{ key: 'today', label: '\n新标题' }],
    [{ key: 'today', label: '   ' }],
    [{ key: 'today', label: '超'.repeat(20) }],
    [{ key: 'today', icon: 'not-in-list' }],
    [{ key: 'today', target: 'somewhere' }],
    [
      ...original,
      { key: 'meetings' },
      { key: 'notes' },
      { key: 'memory' },
      { key: 'learning' },
      { key: 'voice' },
    ],
  ])
    await send({ revision: null, items }, 400)
  await send({ revision: null }, 400)
  await send({ items: original }, 400)
  await send({ items: original, revision: null }, 403, { 'X-Soul-Stack': 'invalid' })
  assert.equal((await send()).navigation.revision, null)
})
test('取消安装隐藏对应按钮，不影响其余按钮，重新安装后找回原顺序', async (t) => {
  const { send, pool } = await setup(t)
  const install = () => pool.query(`INSERT INTO installed_modules ("moduleId", pinned) VALUES ('mcp',false)`)
  await install()
  const items = [{ key: 'mcp' }, { key: 'notes' }]
  await send({ revision: null, items, compact: false })
  assert.deepEqual((await send()).navigation.items, items)
  await pool.query('DELETE FROM installed_modules WHERE "moduleId"=\'mcp\'')
  assert.deepEqual((await send()).navigation.items, [{ key: 'notes' }])
  await install()
  assert.deepEqual((await send()).navigation.items, items)
})
test('并发窗口在首次保存时也不能静默覆盖对方', async (t) => {
  const { send } = await setup(t)
  const statuses = await Promise.all([
    send({ revision: null, items: [{ key: 'tasks' }] }, null),
    send({ revision: null, items: [{ key: 'notes' }] }, null),
  ])
  assert.deepEqual(statuses.sort(), [200, 409])
})
test('桌面版就绪探针只标识本机服务，不返回工作区内容', async (t) => {
  const { base } = await setup(t)
  const health = base + 'desktop/health'
  const response = await fetch(health)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { service: 'soulstack', desktop: 1 })
  assert.equal((await fetch(health, { headers: { Origin: 'https://example.org' } })).status, 403)
})

test('同名扩展删除再创建后不会获得原扩展的入口和自定义名称', async (t) => {
  const { pool, send } = await setup(t)
  const create = async () =>
    (
      await createCustomExtension(pool, {
        id: 'desk-sample',
        name: '工作小记',
        fields: [{ key: 'topic', label: '主题', type: 'text' }],
      })
    ).extension
  const first = await create()
  const entry = { key: 'extension:' + first.uid, label: '灵感箱' }
  const { navigation } = await send({ revision: null, items: [entry, { key: 'notes' }] })
  assert.deepEqual(navigation.items[0], entry)
  await deleteCustomExtension(pool, first.id, { version: first.version, uid: first.uid })
  const next = await create()
  assert.equal(first.id, next.id)
  assert.notEqual(first.uid, next.uid)
  assert.deepEqual((await send()).navigation.items, [{ key: 'notes' }])
  await send({ revision: navigation.revision, items: [entry] }, 400)
})
