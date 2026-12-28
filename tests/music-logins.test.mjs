import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { request } from 'node:http'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { appFor } from '../server/app.mjs'
import { closeMusicSessions, musicDevices } from '../server/music.mjs'
import { musicLoginStore, REMEMBER_MS } from '../server/music/login-store.mjs'
import { createQQProvider } from '../server/music/qq.mjs'
import { resetKeyCache } from '../server/dbstudio-crypto.mjs'
import { fixture } from './fixture.mjs'

const hour = 3600000
const mobileToken = 'isolated-mobile-pairing-'.repeat(2)
const fakeQr = 'data:image/png;base64,ZmFrZQ=='

async function environment(t) {
  const { pool, close } = await fixture()
  const tmp = await mkdtemp(join(tmpdir(), 'soul-login-check-'))
  const originalCache = process.env.SOULSTACK_FOLIA_CACHE_DIR
  process.env.SOULSTACK_FOLIA_CACHE_DIR = join(tmp, 'media')
  const original = process.env.SOULSTACK_DBSTUDIO_KEY_FILE
  process.env.SOULSTACK_DBSTUDIO_KEY_FILE = join(tmp, 'key')
  t.after(async () => {
    await closeMusicSessions()
    if (originalCache === undefined) delete process.env.SOULSTACK_FOLIA_CACHE_DIR
    else process.env.SOULSTACK_FOLIA_CACHE_DIR = originalCache
    resetKeyCache()
    if (original === undefined) delete process.env.SOULSTACK_DBSTUDIO_KEY_FILE
    else process.env.SOULSTACK_DBSTUDIO_KEY_FILE = original
    await close()
    await rm(tmp, { recursive: true, force: true })
  })
  await pool.query(`INSERT INTO installed_modules ("moduleId") VALUES ('music-player')`)
  return pool
}

async function serve(pool, musicProviders, pairing = mobileToken, musicStreamFetch) {
  const app = appFor(pool, {
    musicProviders,
    musicStreamFetch,
    mobileToken: pairing,
    listModels: async () => [],
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const post = (action, body = {}, cookie = '', paired = false) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: action.startsWith('/') ? action : '/api/music/source/' + action,
          headers: {
            'X-Soul-Stack': 'local',
            'Content-Type': 'application/json',
            ...(cookie && { Cookie: cookie }),
            ...(paired && {
              Host: 'paired.test:' + port,
              Origin: 'http://paired.test:' + port,
              'X-SoulStack-Mobile': pairing,
            }),
          },
        },
        (res) => {
          let data = ''
          res.on('data', (c) => (data += c))
          res.on('end', () =>
            resolve({
              data: data && JSON.parse(data),
              status: res.statusCode,
              cookie: res.headers['set-cookie']?.[0] || '',
              cache: res.headers['cache-control'],
            }),
          )
        },
      )
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
  const login = async (provider = 'qq', remember = true, previous = '', paired = false) => {
    const {
      data: { loginSessionId },
    } = await post('qr/start', { provider }, previous, paired)
    const result = await post('qr/poll', { loginSessionId, remember }, previous, paired)
    assert.equal(result.status, 200)
    assert.equal(result.data.status, 'success')
    return { ...result, handle: result.cookie.split(';')[0], sessionId: result.data.sessionId }
  }
  const stop = async () => {
    await new Promise((resolve) => server.close(resolve))
    await app.locals.closeAgents()
  }
  return { post, login, stop, base: 'http://127.0.0.1:' + port }
}

// Exercise the actual request/header adapter on both sides of a restart.
// Only the provider's HTTP responses are fixtures.
function qqAdapter(state) {
  return createQQProvider(async (req, env) => {
    const path = new URL(req.url).pathname
    if (path === '/login/qr/key') {
      state.sdkKey = env.QQ_SESSION_SECRET
      return Response.json({ data: { unikey: 'fixture' } })
    }
    assert.equal(env.QQ_SESSION_SECRET, state.sdkKey)
    if (path === '/login/qr/create') return Response.json({ data: { qrimg: fakeQr } })
    if (path === '/login/qr/check')
      return Response.json({ code: 803, cookie: 'qqmusic_session=ticket-private' })
    state.seen = req.headers.get('x-qq-session')
    if (path === '/login/refresh') {
      assert.equal(req.method, 'POST')
      state.rotations++
      if (state.renewalError) return Response.json({}, { status: state.renewalError })
      return Response.json({
        data: {
          token: state.rotations === 1 ? 'ticket-private' : 'renewed-private',
          expiresAt: Date.now() + 48 * hour,
          rotated: state.rotations > 1,
        },
      })
    }
    if (path === '/search') return Response.json({ items: [] }, { status: state.denied ? 401 : 200 })
    throw new Error('Unexpected fixture request')
  })
}

const mock = (name) => ({
  name,
  baseUrl: 'https://example.invalid',
  start: async () => ({
    qrCode: fakeQr,
    poll: async () => ({ status: 'success', account: { token: name + '-private', userid: 11 } }),
  }),
  search: async (account) => {
    assert.deepEqual(account, { token: name + '-private', userid: 11 })
    return []
  },
})
const saved = async (pool) => (await pool.query('SELECT * FROM music_source_logins')).rows
const due = async (pool) => pool.query("UPDATE music_source_logins SET refresh_at=now()-interval '1 minute'")

test('保持登录的整曲缓存跨服务重启复用，仍校验设备，损坏时回源，退出清除', async (t) => {
  const pool = await environment(t)
  const dir = process.env.SOULSTACK_FOLIA_CACHE_DIR
  const bytes = Buffer.from('RIFF-private-cache-marker')
  let reads = 0
  let lookups = 0
  const providers = {
    qq: {
      ...mock('qq'),
      search: async () => [{ id: 'cachetrack', mediaId: 'private-file' }],
      resolve: async () => {
        lookups++
        return { url: 'https://stream.qqmusic.qq.com/cachetrack?private-url=fixture' }
      },
    },
  }
  const launch = () =>
    serve(pool, providers, mobileToken, async () => {
      reads++
      return new Response(bytes, {
        headers: { 'content-type': 'audio/wav', 'content-length': String(bytes.length) },
      })
    })
  let host = await launch()
  let sessionId, handle
  const index = async () => {
    const listing = await host.post('search', { sessionId, query: '缓存' }, handle)
    assert.equal(listing.status, 200)
    return listing.data.results[0].src
  }
  const load = (path, cookie = handle) =>
    fetch(host.base + path + '?play=sample', { headers: { Cookie: cookie } })
  const listen = async (path) => {
    const response = await load(path)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /no-store/)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
  }
  const restart = async () => {
    await host.stop()
    host = await launch()
    const restored = await host.post('restore', {}, handle)
    sessionId = restored.data.connections.qq.sessionId
    return index()
  }
  try {
    const login = await host.login()
    sessionId = login.sessionId
    handle = login.handle
    await listen(await index())
    assert.equal(reads, 1)
    let path = await restart()
    const names = await readdir(dir)
    assert.equal(names.length, 1)
    const file = join(dir, names[0])
    const stored = await readFile(file)
    for (const secret of ['private-cache-marker', 'cachetrack', 'private-file', 'private-url', handle]) {
      assert(!stored.includes(secret))
      assert(!names[0].includes(secret))
    }
    assert.equal((await load(path, '')).status, 401)
    await listen(path)
    assert.deepEqual({ reads, lookups }, { reads: 1, lookups: 1 })
    await writeFile(file, stored.subarray(0, stored.length - 1))
    path = await restart()
    await listen(path)
    assert.deepEqual({ reads, lookups }, { reads: 2, lookups: 2 })
    assert.equal((await host.post('disconnect', { sessionId, provider: 'qq' }, handle)).status, 204)
    assert.equal((await load(path)).status, 401)
    await closeMusicSessions()
    assert.deepEqual(await readdir(dir), [])
  } finally {
    await host.stop()
  }
})

test('QQ 设备凭据加密保存，关页和服务重启后恢复，续期轮换，明确拒绝后退出', async (t) => {
  const pool = await environment(t)
  const state = { rotations: 0 }
  let host = await serve(pool, { qq: qqAdapter(state) })
  try {
    const first = await host.login()
    assert.equal(first.cache, 'no-store')
    assert.match(first.cookie, /HttpOnly/)
    assert.match(first.cookie, /SameSite=Strict/)
    assert.match(first.cookie, /Path=\/api\/music\/source;/)
    assert.match(first.cookie, /Max-Age=2592000/)
    assert.equal(state.rotations, 1)
    assert.ok(first.data.rememberUntil > Date.now() + 29 * 24 * hour)
    assert.ok(first.data.validUntil <= first.data.rememberUntil)
    const rows = await saved(pool)
    assert.equal(rows.length, 1)
    const contents = JSON.stringify([rows, first.data])
    for (const value of ['ticket-private', state.sdkKey, first.handle.split('=')[1]])
      assert.ok(!contents.includes(value))
    const other = await host.post('restore', { sessions: { qq: first.sessionId } })
    assert.deepEqual(other.data.connections, {})
    assert.equal((await host.post('status', { sessionId: first.sessionId })).status, 401)
    const playback = { sessionId: first.sessionId, trackId: 'sample', play: 'attempt' }
    assert.equal((await host.post('playback', playback)).status, 401)
    assert.equal((await host.post('playback', playback, first.handle, true)).status, 401)
    const info = await host.post('playback', playback, first.handle)
    assert.equal(info.status, 200)
    assert.deepEqual(info.data, {})
    assert.match(info.cache, /no-store/)
    assert.deepEqual((await host.post('restore', {}, first.handle, true)).data.connections, {})
    await host.stop()
    resetKeyCache()
    const providers = { qq: qqAdapter(state) }
    host = await serve(pool, providers)
    const result = await host.post('restore', {}, first.handle)
    const { sessionId, rememberUntil } = result.data.connections.qq
    assert.notEqual(sessionId, first.sessionId)
    assert.equal(rememberUntil, first.data.rememberUntil)
    const search = () => host.post('search', { sessionId, query: '测试' }, first.handle)
    assert.equal((await search()).status, 200)
    assert.equal(state.seen, 'ticket-private')
    assert.equal(state.rotations, 1)
    state.renewalError = 503
    await due(pool)
    await musicDevices(pool, providers).maintain()
    assert.equal((await search()).status, 200)
    assert.equal(state.seen, 'ticket-private')
    assert.equal(state.rotations, 2)
    state.renewalError = 0
    await due(pool)
    await Promise.all([musicDevices(pool, providers).maintain(), musicDevices(pool, providers).maintain()])
    assert.equal(state.rotations, 3)
    assert.equal((await search()).status, 200)
    assert.equal(state.seen, 'renewed-private')
    assert.doesNotMatch(JSON.stringify(await saved(pool)), /renewed-private/)
    closeMusicSessions()
    const next = await host.post('restore', {}, first.handle)
    assert.equal(next.data.connections.qq.rememberUntil, rememberUntil)
    state.denied = true
    assert.equal(
      (
        await host.post(
          'search',
          { sessionId: next.data.connections.qq.sessionId, query: '过期' },
          first.handle,
        )
      ).status,
      401,
    )
    assert.deepEqual((await host.post('restore', {}, first.handle)).data.connections, {})
    assert.equal((await saved(pool)).length, 0)
  } finally {
    await host.stop()
  }
})

test('手机与 Mac 以及不同浏览器的登录互不替代，换号、断开、临时扫码和卸载可撤销', async (t) => {
  const pool = await environment(t)
  const providers = { qq: mock('qq'), kugou: mock('kg') }
  let host = await serve(pool, providers)
  try {
    const first = await host.login()
    const phone = await host.login('kugou', true, '', true)
    const newer = await host.login('qq', true, first.handle)
    const restore = async (cookie, mobile = false) =>
      (await host.post('restore', {}, cookie, mobile)).data.connections
    assert.equal((await saved(pool)).length, 2)
    assert.deepEqual(await restore(first.handle), {})
    assert.deepEqual(await restore(phone.handle), {})
    assert.notEqual((await restore(newer.handle)).qq.sessionId, newer.sessionId)
    const stale = await host.post('disconnect', { sessionId: first.sessionId, provider: 'qq' }, newer.handle)
    assert.equal(stale.status, 409)
    assert.equal((await host.post('status', { sessionId: newer.sessionId }, newer.handle)).status, 200)
    const signin = await host.login('qq', false, newer.handle)
    assert.ok(!signin.data.rememberUntil)
    assert.equal((await saved(pool)).length, 1)
    assert.deepEqual(await restore(newer.handle), {})
    const sessionId = signin.sessionId
    assert.equal((await host.post('search', { sessionId, query: '临时' })).status, 200)
    closeMusicSessions()
    assert.deepEqual((await host.post('restore', { sessions: { qq: sessionId } })).data.connections, {})
    const restored = await restore(phone.handle, true)
    assert.equal(
      (await host.post('search', { sessionId: restored.kugou.sessionId, query: '恢复' }, phone.handle, true))
        .status,
      200,
    )
    const logout = await host.post(
      'disconnect',
      { sessionId: restored.kugou.sessionId, provider: 'kugou' },
      phone.handle,
      true,
    )
    assert.equal(logout.status, 204)
    assert.match(logout.cookie, /Expires=Thu, 01 Jan 1970/)
    assert.deepEqual(await restore(phone.handle, true), {})
    const another = await host.login('qq', true, '', true)
    await host.stop()
    host = await serve(pool, providers, 'changed-' + mobileToken)
    assert.deepEqual(await restore(another.handle, true), {})
    assert.equal(
      (await host.post('/api/modules', { op: 'uninstall', moduleId: 'music-player', purgeData: false }))
        .status,
      200,
    )
    assert.equal((await saved(pool)).length, 0)
  } finally {
    await host.stop()
  }
})

test('按 QQ 到期窗口续期，不越过首扫 30 天，退出与续期并发时不能复活会话', async (t) => {
  const pool = await environment(t)
  const start = Date.now()
  const started = Promise.withResolvers()
  let now = start,
    calls = 0,
    wait
  const state = musicLoginStore(
    pool,
    {
      qq: {
        async refresh(account) {
          calls++
          if (wait) {
            started.resolve()
            await wait
          }
          return { account: account + '+', expiresAt: now + 7 * 24 * hour }
        },
      },
    },
    () => {},
    () => now,
  )
  const save = (key) => state.save(key, null, 'qq', 'test-credential', () => {})
  const first = await save('browser')
  assert.equal(first.until, start + REMEMBER_MS)
  now += 7 * 24 * hour - 6 * hour - 1
  await state.maintain()
  assert.equal(calls, 1)
  now += 300000
  await state.maintain()
  assert.equal(calls, 2)
  for (let i = 0; i < 3; i++) {
    now += 7 * 24 * hour - 5 * hour
    await state.maintain()
  }
  assert.equal((await state.read('browser')).validUntil, start + REMEMBER_MS)
  now = start + REMEMBER_MS + 1
  await state.maintain()
  assert.equal((await saved(pool)).length, 0)
  await save('another')
  await due(pool)
  const outstanding = Promise.withResolvers()
  wait = outstanding.promise
  const rotation = state.read('another')
  await Promise.race([started.promise, rotation.then(() => assert.fail('Expected a renewal'))])
  await state.forget('another')
  outstanding.resolve()
  await rotation
  assert.equal((await saved(pool)).length, 0)
})

test('打开 Folia 恢复已记住的登录，不延长另一音源的临时会话，闲置数天仍可免扫码', async (t) => {
  const pool = await environment(t)
  const start = Date.now()
  let now = start
  const time = t.mock.method(Date, 'now', () => now)
  const host = await serve(pool, { qq: mock('qq'), kugou: mock('kg') })
  try {
    const qq = await host.login()
    const temporary = await host.login('kugou', false)
    const sessions = { qq: qq.sessionId, kugou: temporary.sessionId }
    const restore = async () => (await host.post('restore', { sessions }, qq.handle)).data.connections
    now = start + 25 * 60_000
    const first = await restore()
    assert.equal(first.kugou.sessionId, temporary.sessionId)
    assert.equal(first.qq.sessionId, qq.sessionId)
    now = start + 31 * 60_000
    const later = await restore()
    assert.equal(later.kugou, undefined)
    assert.equal(later.qq.sessionId, qq.sessionId)
    now = start + 3 * 24 * hour
    const reopened = await restore()
    assert.notEqual(reopened.qq.sessionId, qq.sessionId)
    assert.equal(reopened.qq.rememberUntil, start + REMEMBER_MS)
    now = start + REMEMBER_MS + 1
    assert.deepEqual(await restore(), {})
    assert.equal((await saved(pool)).length, 0)
  } finally {
    time.mock.restore()
    await host.stop()
  }
})

test('自动续期遇到明确拒绝或本机密钥不匹配时，不会保留无法继续使用的凭据', async (t) => {
  const pool = await environment(t)
  const state = { rotations: 0 }
  const providers = { qq: qqAdapter(state) }
  const host = await serve(pool, providers)
  try {
    const first = await host.login()
    await due(pool)
    state.renewalError = 401
    await musicDevices(pool, providers).maintain()
    assert.equal((await saved(pool)).length, 0)
    assert.equal((await host.post('status', { sessionId: first.sessionId }, first.handle)).status, 401)
    state.renewalError = 0
    const next = await host.login()
    closeMusicSessions()
    process.env.SOULSTACK_DBSTUDIO_KEY_FILE += '.replacement'
    assert.deepEqual((await host.post('restore', {}, next.handle)).data.connections, {})
    assert.equal((await saved(pool)).length, 0)
  } finally {
    await host.stop()
  }
})
