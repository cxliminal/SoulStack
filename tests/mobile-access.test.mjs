import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'

const { pool, close } = await fixture()
const token = 'mobile-test-token-012345678901234567890123456789'
const server = appFor(pool, { mobileToken: token, permissions: async () => ({ status: 'granted' }) }).listen(0, '127.0.0.1')
await once(server, 'listening')
const port = server.address().port
const url = 'http://127.0.0.1:' + port
const headers = {
  Host: `192.168.50.10:${port}`,
  Origin: `http://192.168.50.10:${port}`,
  'X-SoulStack-Mobile': token,
}
function request(path, requestHeaders) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, headers: requestHeaders }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode, body }))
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
  const body = JSON.parse(state.body)
  assert.deepEqual(body.proposals, [])
  assert.deepEqual(body.conversations, [])
  assert.deepEqual(body.observations, { pending: [] })
  assert.deepEqual(body.memoryConflicts, [])
  assert.deepEqual(body.personFields, [])
  assert.deepEqual(body.meetings, [])
  assert.deepEqual(body.automations, { rules: [], unreadCount: 0 })
  assert.ok(body.homeLayout && Array.isArray(body.homeLayout.widgets))
  assert.equal((await request('/api/db/query', headers)).status, 403)
  assert.equal((await request('/api/notifications', headers)).status, 403)
  assert.equal((await request('/api/calendar.ics', headers)).status, 403)
  assert.equal((await request('/index.html', { Host: headers.Host })).status, 200)
  console.log('移动入口安全检查通过：令牌、同源校验、状态裁剪、危险接口拦截')
} finally {
  await new Promise((resolve) => server.close(resolve))
  await close()
}
