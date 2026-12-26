import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import {
  connectNavidrome,
  searchNavidrome,
  navidromeLyrics,
  navidromeCover,
  navidromeStream,
  connectGateway,
  startGatewayQrLogin,
  pollGatewayQrLogin,
  searchGateway,
  streamSource,
  sessionInfo,
  getGatewayLyrics,
  fallbackTheme,
  matchLyrics,
} from '../server/music.mjs'

function jsonResponse(payload, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json', ...headers }),
    async json() {
      return payload
    },
    async text() {
      return JSON.stringify(payload)
    },
  }
}

function mediaSink() {
  return Object.assign(new EventEmitter(), {
    req: Object.assign(new EventEmitter(), { headers: {} }),
    headers: {},
    chunks: [],
    status(value) {
      this.statusCode = value
    },
    setHeader(key, value) {
      this.headers[key] = value
    },
    write(chunk) {
      this.headersSent = true
      this.chunks.push(Buffer.from(chunk))
      return true
    },
    end() {
      this.writableEnded = true
    },
    destroy() {
      this.destroyed = true
    },
  })
}

async function librarySession() {
  const fetchImpl = async (url, { redirect, signal }) => {
    assert.equal(redirect, 'error')
    assert.ok(signal instanceof AbortSignal)
    if (url.includes('/rest/ping.view')) return jsonResponse({ status: 'ok' })
    return jsonResponse({ searchResult3: { song: [{ id: 's', coverArt: 'c' }] } })
  }
  const { sessionId } = await connectNavidrome(
    { baseUrl: 'https://library.example', apiKey: 'fixture-only' },
    { fetchImpl },
  )
  await searchNavidrome(sessionId, '测试', { fetchImpl })
  return sessionId
}

test('Navidrome connector normalizes search and structured lyrics without leaking credentials', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (url.includes('/rest/ping.view')) return jsonResponse({ 'subsonic-response': { status: 'ok' } })
    if (url.includes('/rest/search3.view'))
      return jsonResponse({
        'subsonic-response': {
          searchResult3: {
            song: [
              {
                id: 'song-42',
                title: 'Rain',
                artist: 'SoulStack',
                album: 'Night',
                duration: 181,
                coverArt: 'cover-42',
              },
            ],
          },
        },
      })
    if (url.includes('/rest/getLyricsBySongId.view'))
      return jsonResponse({
        'subsonic-response': {
          lyricsList: {
            structuredLyrics: [
              {
                line: [
                  { start: 0, value: 'Rain' },
                  { start: 1200, value: 'falls softly' },
                ],
              },
            ],
          },
        },
      })
    throw new Error(`unexpected url ${url}`)
  }
  const session = await connectNavidrome(
    { baseUrl: 'http://127.0.0.1:4533', apiKey: 'secret-api-key' },
    { fetchImpl },
  )
  const result = await searchNavidrome(session.sessionId, 'rain', { fetchImpl })
  assert.equal(result.results[0].title, 'Rain')
  assert.match(result.results[0].src, /\/api\/music\/navidrome\/stream\//)
  const lyrics = await navidromeLyrics(session.sessionId, result.results[0].providerId, { fetchImpl })
  assert.match(lyrics.lrc, /falls softly/)
  assert.ok(
    calls.some((url) => url.includes('/rest/search3.view')),
    'search must use the OpenSubsonic search endpoint',
  )
})

test('authorized QQ/Kugou gateway keeps provider-specific lookup behind a server session', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/health')) return jsonResponse({}, 404)
    if (url.includes('/search?'))
      return jsonResponse({
        data: [
          {
            hash: 'abc',
            name: 'Demo song',
            artist_name: 'Demo artist',
            album_name: 'Demo album',
            url: 'https://gateway.example/song.mp3',
          },
        ],
      })
    if (url.includes('/lyric?')) return jsonResponse({ lrc: '[00:01.00]hello' })
    throw new Error(`unexpected url ${url}`)
  }
  const session = await connectGateway(
    { provider: 'kugou', baseUrl: 'https://gateway.example', token: 'gateway-token' },
    { fetchImpl },
  )
  const result = await searchGateway(session.sessionId, 'demo', { fetchImpl })
  assert.equal(result.results[0].title, 'Demo song')
  assert.equal(result.results[0].source, '酷狗网关')
  const lyrics = await getGatewayLyrics(session.sessionId, result.results[0].providerId, { fetchImpl })
  assert.equal(lyrics.lrc, '[00:01.00]hello')
})

test('QR login keeps the gateway cookie server-side and normalizes pending, scanned, and success states', async () => {
  const calls = []
  let pollCount = 0
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (url.endsWith('/login/qrcode/qq')) {
      return jsonResponse(
        { code: 200, qrCode: 'data:image/png;base64,ZmFrZQ==', key: 'qr-key', expiresIn: 90 },
        200,
        { 'set-cookie': 'qr_cookie=private' },
      )
    }
    if (url.includes('/login/status')) {
      pollCount += 1
      if (pollCount === 1) return jsonResponse({ code: 801 })
      if (pollCount === 2) return jsonResponse({ code: 802 })
      return jsonResponse({ code: 803, token: 'session-token' })
    }
    throw new Error(`unexpected url ${url}`)
  }
  const started = await startGatewayQrLogin(
    { provider: 'qq', baseUrl: 'https://gateway.example' },
    { fetchImpl },
  )
  assert.match(started.qrCode, /^data:image\/png/)
  assert.equal(started.expiresIn, 90)
  assert.equal((await pollGatewayQrLogin(started.loginSessionId, { fetchImpl })).status, 'pending')
  assert.equal((await pollGatewayQrLogin(started.loginSessionId, { fetchImpl })).status, 'scanned')
  const finished = await pollGatewayQrLogin(started.loginSessionId, { fetchImpl })
  assert.equal(finished.status, 'success')
  assert.equal(finished.server.authenticated, true)
  assert.ok(
    calls.some((url) => url.includes('identifier=qr-key')),
    'poll must carry the QR identifier',
  )
})

test('theme fallback is deterministic and lyric matching returns a confidence candidate', async () => {
  const first = fallbackTheme({ title: 'Rain', artist: 'SoulStack', category: 'ambient' })
  const second = fallbackTheme({ title: 'Rain', artist: 'SoulStack', category: 'ambient' })
  assert.deepEqual(first, second)
  assert.match(first.gradientA, /^hsl\(/)
  const result = await matchLyrics(
    { title: 'Rain', artist: 'SoulStack' },
    {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async json() {
          return { trackName: 'Rain', artistName: 'SoulStack', syncedLyrics: '[00:00.00]Rain' }
        },
      }),
    },
  )
  assert.equal(result.matched, true)
  assert.equal(result.candidates[0].confidence, 0.86)
})

test('扫码凭据逐次合并，只交给选中的网关，扫码号不能查询或复用', async () => {
  let polls = 0
  const calls = []
  const fetchImpl = async (url, options) => {
    const u = new URL(url)
    calls.push({ path: u.pathname, headers: options.headers })
    if (u.pathname === '/login/qrcode/kugou') {
      return jsonResponse({ code: 200, data: { imageUrl: '/qr.png', uuid: 'qr-login' } }, 200, {
        'set-cookie': 'sid=before; Path=/; HttpOnly',
      })
    }
    if (u.pathname === '/qr.png') {
      assert.equal(options.headers.Cookie, 'sid=before')
      return new Response(Buffer.from('image'), { headers: { 'content-type': 'image/png' } })
    }
    if (u.pathname === '/login/status') {
      polls++
      if (polls === 1)
        return jsonResponse({ code: 200, data: { status: 'scanned' } }, 200, {
          'set-cookie': 'step=scanned; SameSite=Lax',
        })
      assert.equal(options.headers.Cookie, 'sid=before; step=scanned')
      return jsonResponse(
        { code: 200, data: { code: 803, token: 'test-only', cookie: 'auth=confirmed' } },
        200,
        { 'set-cookie': 'sid=after; Path=/; Secure' },
      )
    }
    if (u.pathname === '/search')
      return jsonResponse({
        results: [
          { id: 's1', title: '测试', url: 'https://files.example/audio?opaque=private' },
          { id: 's2', title: '测试2' },
        ],
      })
    if (u.pathname === '/lyric') return jsonResponse({ lrc: '' })
    if (u.pathname === '/song/url') return jsonResponse({ url: '/stream' })
    if (u.pathname === '/stream') return new Response(null, { status: 302, headers: { location: '/next' } })
    if (u.pathname === '/next')
      return new Response(null, { status: 307, headers: { location: 'https://files.example/cdn' } })
    if (u.pathname === '/cdn')
      return new Response(null, { status: 301, headers: { location: 'https://test.example/return' } })
    if (['/audio', '/return'].includes(u.pathname))
      return new Response(Buffer.alloc(8), { headers: { 'content-type': 'audio/wav' } })
    assert.fail(u.pathname)
  }
  const { loginSessionId, qrCode } = await startGatewayQrLogin(
    { provider: 'kugou', baseUrl: 'https://test.example' },
    { fetchImpl },
  )
  assert.match(qrCode, /^data:image\/png;base64,/)
  await assert.rejects(searchGateway(loginSessionId, '测试', { fetchImpl }), { status: 401 })
  assert.equal((await pollGatewayQrLogin(loginSessionId, { fetchImpl })).status, 'scanned')
  const auth = await pollGatewayQrLogin(loginSessionId, { fetchImpl })
  assert.equal(auth.status, 'success')
  assert.notEqual(auth.sessionId, loginSessionId)
  assert.throws(() => sessionInfo(loginSessionId), { status: 401 })
  assert.doesNotMatch(JSON.stringify(auth), /after|confirmed|test-only/)
  const results = await searchGateway(auth.sessionId, '测试', { fetchImpl })
  assert.doesNotMatch(JSON.stringify(results), /opaque|private/)
  await getGatewayLyrics(auth.sessionId, 's1', { fetchImpl })
  for (const id of ['s1', 's2']) {
    const res = mediaSink()
    res.req.headers.range = 'bytes=0-'
    await streamSource(auth.sessionId, id, res.req, res, { fetchImpl })
    assert.equal(res.writableEnded, true)
    assert.deepEqual(res.chunks, [Buffer.alloc(8)])
  }
  for (const path of ['/search', '/lyric', '/song/url', '/stream', '/next']) {
    const { headers } = calls.find((c) => c.path === path)
    assert.equal(headers.Cookie, 'sid=after; step=scanned; auth=confirmed')
    assert.equal(headers.Authorization, 'Bearer test-only')
  }
  for (const path of ['/audio', '/cdn', '/return']) {
    const { headers } = calls.find((c) => c.path === path)
    assert.equal(headers.Range, 'bytes=0-')
    assert.equal(headers.Authorization, undefined)
    assert.equal(headers.Cookie, undefined)
  }
  await assert.rejects(searchNavidrome(auth.sessionId, '测试', { fetchImpl }), { status: 401 })
})

test('二维码按网关给出的有效期失效，过期后不会访问网关', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const fetchImpl = async () =>
    jsonResponse({ image: 'data:image/png;base64,ZmFrZQ==', key: 'only', expiresIn: 2 })
  const { loginSessionId } = await startGatewayQrLogin(
    { provider: 'qq', baseUrl: 'https://qr.example' },
    { fetchImpl },
  )
  t.mock.timers.tick(2001)
  const result = await pollGatewayQrLogin(loginSessionId, { fetchImpl: async () => assert.fail('已过期') })
  assert.equal(result.status, 'expired')
  assert.throws(() => sessionInfo(loginSessionId), { status: 401 })
})

test('只包含标识符、外域图片和 HTML 错误页的响应不能作为二维码显示', async () => {
  for (const response of [
    jsonResponse({ unikey: 'only-an-id' }),
    jsonResponse({ qrCode: 'https://unrelated.example/login.png' }),
    new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
  ]) {
    const fetchImpl = async () => response
    await assert.rejects(
      startGatewayQrLogin({ provider: 'qq', baseUrl: 'https://qr.example' }, { fetchImpl }),
      { status: 502 },
    )
  }
})

test('歌词按时间排序，支持同一行多个时标、毫秒偏移和纯文本', async () => {
  const { parseLyrics, plainLyrics } = await import('../client/music-lyrics.mjs')
  assert.deepEqual(parseLyrics('[offset:-100]\n[00:05.10][00:01.100]标记 A\n[00:00.08]标记 B'), [
    [0, '标记 B'],
    [1, '标记 A'],
    [5, '标记 A'],
  ])
  assert.deepEqual(plainLyrics('[ti:测试]\n测试文本\r\n第二行'), ['测试文本', '第二行'])
})

test('音频分段与封面只转发媒体响应头，保留本地缓存策略', async () => {
  const sessionId = await librarySession()
  const audio = mediaSink()
  audio.req.headers.range = 'bytes=2-5'
  const bytes = Buffer.from([60, 0, 0, 0])
  await navidromeStream(sessionId, 's', audio.req, audio, {
    fetchImpl: async (url, { headers, signal, redirect }) => {
      assert.equal(redirect, 'manual')
      assert.equal(signal.aborted, false)
      assert.equal(new URL(url).searchParams.get('apiKey'), 'fixture-only')
      assert.equal(headers.Range, 'bytes=2-5')
      return new Response(bytes, {
        status: 206,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': '4',
          'content-encoding': 'identity',
          'accept-ranges': 'bytes',
          'content-range': 'bytes 2-5/8',
          'cache-control': 'public',
          'set-cookie': 'sid=secret',
        },
      })
    },
  })
  assert.equal(audio.statusCode, 206)
  assert.deepEqual(audio.headers, {
    'content-type': 'application/octet-stream',
    'content-length': '4',
    'accept-ranges': 'bytes',
    'content-range': 'bytes 2-5/8',
  })
  assert.deepEqual(audio.chunks, [bytes])
  const cover = mediaSink()
  await navidromeCover(sessionId, 'c', cover, {
    fetchImpl: async (url, { headers }) => {
      const request = new URL(url)
      assert.equal(request.pathname, '/rest/getCoverArt.view')
      assert.equal(request.searchParams.get('v'), '1.16.1')
      assert.equal(request.searchParams.get('c'), 'SoulStack')
      assert.equal(request.searchParams.get('apiKey'), 'fixture-only')
      assert.equal(request.searchParams.get('id'), 'c')
      assert.equal(request.searchParams.get('size'), '600')
      assert.equal(headers.Accept, 'image/*')
      return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
        headers: { 'content-type': 'image/png', 'content-length': '4' },
      })
    },
  })
  assert.deepEqual(cover.headers, { 'content-type': 'image/png', 'content-length': '4' })
  assert.equal(cover.writableEnded, true)
})

test('拒绝错误页、错误类型、空响应和非同源的 Navidrome 跳转', async () => {
  const sessionId = await librarySession()
  for (const [cover, type, body] of [
    [false, 'application/json', '{}'],
    [false, 'audio/wav', null],
    [false, 'audio/wav', ''],
    [false, 'application/octet-stream', ' <html>'],
    [false, 'audio/mpeg', '{"error":"test"}'],
    [true, 'text/html', '<html>'],
    [true, 'image/svg+xml', '<svg/>'],
    [true, 'audio/wav', 'RIFF'],
  ]) {
    const res = mediaSink()
    const options = { fetchImpl: async () => new Response(body, { headers: { 'content-type': type } }) }
    await assert.rejects(
      cover
        ? navidromeCover(sessionId, 'c', res, options)
        : streamSource(sessionId, 's', res.req, res, options),
      { status: 502 },
    )
    assert.deepEqual(res.headers, {})
    assert.deepEqual(res.chunks, [])
  }
  const partial = mediaSink()
  await assert.rejects(
    streamSource(sessionId, 's', partial.req, partial, {
      fetchImpl: async () =>
        new Response('<html>', {
          status: 206,
          headers: { 'content-type': 'application/octet-stream', 'content-range': 'bytes 0-5/6' },
        }),
    }),
    { status: 502 },
  )
  assert.deepEqual(partial.chunks, [])
  for (const location of [
    'https://cdn.example/cover',
    'https://user@library.example/cover',
    'file:///x',
    '/loop',
  ]) {
    let requests = 0
    const res = mediaSink()
    await assert.rejects(
      navidromeCover(sessionId, 'c', res, {
        fetchImpl: async () => {
          requests++
          return new Response(null, { status: 302, headers: { location } })
        },
      }),
      { status: 502 },
    )
    assert.equal(requests, location === '/loop' ? 5 : 1)
  }
})

test('客户端中止时停止解析播放地址，封面在等待正文时也能取消', async () => {
  const fetchImpl = async (url) =>
    url.endsWith('/health') ? jsonResponse({}) : jsonResponse({ results: [{ id: 'pending' }] })
  const { sessionId } = await connectGateway(
    { provider: 'qq', baseUrl: 'https://gateway.example' },
    { fetchImpl },
  )
  await searchGateway(sessionId, '测试', { fetchImpl })
  const audio = mediaSink()
  let lookupSignal
  const pending = streamSource(sessionId, 'pending', audio.req, audio, {
    fetchImpl: async (url, { signal }) => {
      assert.equal(new URL(url).pathname, '/song/url')
      lookupSignal = signal
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    },
  })
  audio.req.emit('aborted')
  await pending
  assert.equal(lookupSignal.aborted, true)
  assert.equal(audio.listenerCount('close'), 0)
  const library = await librarySession()
  const cover = mediaSink()
  let cancelled = false
  const body = new ReadableStream({
    cancel() {
      cancelled = true
    },
  })
  const waiting = navidromeCover(library, 'c', cover, {
    fetchImpl: async () => new Response(body, { headers: { 'content-type': 'image/png' } }),
  })
  await setImmediate()
  cover.emit('close')
  await waiting
  assert.equal(cancelled, true)
  assert.equal(body.locked, false)
  assert.equal(cover.writableEnded, undefined)
  assert.equal(cover.req.listenerCount('aborted'), 0)
})

test('写入受阻时暂停上游读取，等到 drain 或客户端断开再处理', async (t) => {
  const sessionId = await librarySession()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const action of ['drain', 'close']) {
    const res = mediaSink()
    const write = res.write.bind(res)
    res.write = (bytes) => {
      write(bytes)
      return res.chunks.length > 1
    }
    let pulls = 0,
      cancelled = false
    const body = new ReadableStream(
      {
        pull(controller) {
          controller.enqueue(Buffer.from([++pulls]))
          if (pulls === 2) controller.close()
        },
        cancel() {
          cancelled = true
        },
      },
      { highWaterMark: 0 },
    )
    const pending = streamSource(sessionId, 's', res.req, res, {
      fetchImpl: async () => new Response(body, { headers: { 'content-type': 'audio/wav' } }),
    })
    await setImmediate()
    t.mock.timers.tick(30000)
    await setImmediate()
    assert.equal(pulls, 1)
    assert.equal(res.listenerCount('drain'), 1)
    res.emit(action)
    await pending
    assert.equal(pulls, action === 'drain' ? 2 : 1)
    assert.equal(cancelled, action === 'close')
    assert.equal(Boolean(res.writableEnded), action === 'drain')
    assert.deepEqual(res.eventNames(), [])
  }
})

test('音源超时覆盖响应头和停滞的正文，已发送音频时只断流', async (t) => {
  const sessionId = await librarySession()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const cover = mediaSink()
  const waiting = navidromeCover(sessionId, 'c', cover, {
    fetchImpl: async (_url, { signal }) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  })
  await setImmediate()
  t.mock.timers.tick(15000)
  await assert.rejects(waiting, { status: 504 })
  for (const started of [false, true]) {
    const res = mediaSink()
    let source
    const body = new ReadableStream({
      start(controller) {
        source = controller
      },
    })
    const pending = streamSource(sessionId, 's', res.req, res, {
      fetchImpl: async () => new Response(body, { headers: { 'content-type': 'audio/wav' } }),
    })
    await setImmediate()
    if (started) {
      for (let i = 0; i < 3; i++) {
        t.mock.timers.tick(10000)
        source.enqueue(Buffer.alloc(4))
        await setImmediate()
      }
      assert.equal(res.chunks.length, 3)
    }
    t.mock.timers.tick(15000)
    if (started) {
      await pending
      assert.equal(res.destroyed, true)
      assert.equal(res.writableEnded, undefined)
    } else await assert.rejects(pending, { status: 504 })
    assert.equal(body.locked, false)
    assert.deepEqual(res.eventNames(), [])
  }
})
