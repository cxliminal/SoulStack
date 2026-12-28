import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { local } from '../server/db.mjs'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'

const { pool, close } = await fixture()
const token = 'mobile-test-token-012345678901234567890123456789'
const now = local()
// This checks access before pairing. Serve a known document through the
// application's own middleware, independent of a developer's last Vite build.
const entry = new URL('./fixtures/mobile/index.html', import.meta.url)
const app = appFor(pool, {
  clientRoot: fileURLToPath(new URL('.', entry)),
  clock: () => now,
  mobileToken: token,
  permissions: async () => ({ status: 'granted' }),
})
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const port = server.address().port
const headers = {
  Host: `192.168.50.10:${port}`,
  Origin: `http://192.168.50.10:${port}`,
  'X-SoulStack-Mobile': token,
}
function request(path, requestHeaders) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, headers: requestHeaders }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const wire = Buffer.concat(chunks)
        try {
          const body = (res.headers['content-encoding'] === 'gzip' ? gunzipSync(wire) : wire).toString()
          resolve({ status: res.statusCode, headers: res.headers, body, bytes: wire.length })
        } catch (error) {
          reject(error)
        }
      })
    })
    req.on('error', reject)
    req.end()
  })
}
try {
  assert.equal((await request('/api/state', { Host: headers.Host, Origin: headers.Origin })).status, 403)
  assert.equal(
    (await request('/api/state', { ...headers, Origin: `http://evil.example:${port}` })).status,
    403,
  )
  const state = await request('/api/state', headers)
  assert.equal(state.status, 200)
  assert.match(state.headers.vary, /x-soulstack-mobile/i)
  assert.equal(state.headers['cache-control'], 'no-store')
  const desktop = await request('/api/state', { 'If-None-Match': state.headers.etag })
  assert.equal(desktop.status, 200)
  assert.notEqual(desktop.headers.etag, state.headers.etag)
  const sameDevice = await request('/api/state', { ...headers, 'If-None-Match': state.headers.etag })
  assert.equal(sameDevice.status, 304)
  const body = JSON.parse(state.body)
  assert.deepEqual(body.projectOrder, {
    version: 0,
    pinned: [],
    order: [],
    sort: { key: 'createdAt', dir: 'desc' },
  })
  assert.deepEqual(body.proposals, [])
  assert.deepEqual(body.conversations, [])
  assert.deepEqual(body.observations, { pending: [] })
  assert.deepEqual(body.memoryConflicts, [])
  assert.deepEqual(body.personFields, [])
  assert.deepEqual(body.meetings, [])
  assert.deepEqual(body.notifications.channels, [])
  assert.deepEqual(body.notifications.routes, [])
  assert.deepEqual(body.notifications.deliveries, [])
  assert.equal(typeof body.notifications.settings.quietHoursEnabled, 'boolean')
  assert.deepEqual(body.automations, { rules: [], unreadCount: 0 })
  assert.ok(body.homeLayout && Array.isArray(body.homeLayout.widgets))
  await pool.query(`INSERT INTO tasks(title,description)
    SELECT '移动端测试 ' || n, repeat('本地展览策划材料', 12) FROM generate_series(1, 120) n`)
  await pool.query('INSERT INTO tasks(title,"deletedAt") VALUES (\'已删除的待办\',now())')
  const original = await request('/api/state', { ...headers, 'Accept-Encoding': 'gzip;q=0,identity' })
  assert.equal(original.headers['content-encoding'], undefined)
  const compressed = await request('/api/state', { ...headers, 'Accept-Encoding': 'gzip' })
  assert.equal(compressed.headers['content-encoding'], 'gzip')
  assert.equal(compressed.headers['cache-control'], 'no-store')
  assert.match(compressed.headers['content-type'], /^application\/json; charset=utf-8/i)
  assert.match(compressed.headers.vary, /Accept-Encoding/i)
  assert.ok(compressed.bytes < original.bytes)
  assert.deepEqual(JSON.parse(compressed.body), JSON.parse(original.body))
  assert.doesNotMatch(compressed.body, /已删除的待办/)
  assert.equal(JSON.parse(compressed.body).records.length, 120)
  const unchanged = await request('/api/state', { ...headers, 'If-None-Match': compressed.headers.etag })
  assert.equal(unchanged.status, 304)
  assert.equal(unchanged.bytes, 0)
  assert.match(unchanged.headers.vary, /Accept-Encoding/i)
  assert.equal((await request('/api/db/query', headers)).status, 403)
  assert.equal((await request('/api/notifications', headers)).status, 403)
  assert.equal((await request('/api/calendar.ics', headers)).status, 403)
  const html = await readFile(entry, 'utf8')
  for (const path of ['/', '/index.html']) {
    const page = await request(path, { Host: headers.Host })
    assert.equal(page.status, 200)
    assert.equal(page.headers['cache-control'], 'no-store')
    assert.match(page.headers['content-type'], /^text\/html\b/i)
    assert.equal(page.body, html)
  }
  console.log('移动入口安全检查通过：令牌、同源校验、状态裁剪、危险接口拦截')
} finally {
  await server[Symbol.asyncDispose]()
  await app.locals.closeAgents()
  await close()
}
