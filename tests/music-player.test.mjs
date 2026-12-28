import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { createQQProvider } from '../server/music/qq.mjs'
import { collectQQSongs } from '../server/music/qq-library.mjs'
import { createKugouProvider } from '../server/music/kugou.mjs'
import {
  connectNavidrome,
  searchNavidrome,
  navidromeLyrics,
  navidromeCover,
  navidromeStream,
  connectGateway,
  startGatewayQrLogin,
  pollGatewayQrLogin,
  cancelQrLogin,
  disconnectSource,
  searchGateway,
  musicLibrary,
  streamSource,
  sourcePlaybackInfo,
  sourceCover,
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
  const enhanced = await getGatewayLyrics(session.sessionId, result.results[0].providerId, {
    fetchImpl: async () =>
      jsonResponse({
        data: {
          lrc: { lyric: '[00:01.00]测试' },
          yrc: { lyric: '[1000,800](1000,400,0)测(1400,400,0)试' },
          tlyric: { lyric: '[00:01.00]Sample' },
          cookie: 'private',
        },
      }),
  })
  assert.deepEqual(enhanced, {
    lrc: '[1000,800](1000,400,0)测(1400,400,0)试',
    translation: '[00:01.00]Sample',
    source: '酷狗网关',
  })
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

test('舞台接受本机视频与明文字幕，拒绝伪装的二进制、过大的文件和外部实体', async () => {
  const { isLyricFile, isVideoFile, readLyricFile } = await import('../client/music-lyrics.mjs')
  for (const extension of ['mp4', 'MOV', 'webm', 'm4v']) {
    assert.equal(isVideoFile(new File([], '测试.' + extension)), true)
  }
  assert.equal(isVideoFile(new File([], '测试.mp4', { type: 'audio/mp4' })), false)
  const file = new File(['\uFEFF[00:00.00]明天\r\n'], '本机.ELRC')
  assert.ok(isLyricFile(file))
  assert.equal(await readLyricFile(file), '[00:00.00]明天')
  await assert.rejects(readLyricFile(new File(['test'], '错误.bin')), /请选择/)
  await assert.rejects(readLyricFile(new File([new Uint8Array(1024 * 1024 + 1)], '长.srt')), /1 MB/)
  for (const body of ['\0\0', '<!DOCTYPE tt>', '<!ENTITY foo>', '  ', new Uint8Array([0xff])]) {
    await assert.rejects(readLyricFile(new File([body], '测试.ttml')), /UTF-8/)
  }
})

test('歌词按下一帧的播放位置绘制，节拍、暂停、缓冲和拖动使用原位', async () => {
  const { lyricFrame } = await import('../client/music-lyrics.mjs')
  const media = { currentTime: 4, duration: 10, readyState: 4, playbackRate: 1, paused: false }
  const live = lyricFrame(media, 0.1, false, 1 / 60)
  assert.equal(live.position, 4)
  assert.equal(live.time, 4.117)
  assert.equal(live.paused, false)
  assert.equal(lyricFrame(media, 0.1, false, 1 / 120).time, 4.108)
  assert.equal(lyricFrame(media, 0, false, 2).time, 4.033)
  assert.equal(lyricFrame({ ...media, playbackRate: 1.5 }, -0.1, false, 1 / 60).time, 3.925)
  assert.equal(lyricFrame({ ...media, currentTime: 9.996 }, 0).time, 10)
  assert.equal(lyricFrame(media, -0.1, true).time, 3.9)
  // A dropped frame followed by a fast refresh must not replay a line boundary.
  const slow = lyricFrame(media, 0, false, 1 / 30)
  const fast = lyricFrame({ ...media, currentTime: 4 + 1 / 120 }, 0, false, 1 / 120, slow)
  assert.equal(fast.time, slow.time)
  assert.equal(lyricFrame({ ...media, currentTime: 3 }, 0, false, 1 / 120, fast).time, 3.008)
  assert.equal(lyricFrame(media, 0, true, 1 / 120, slow).time, 4)
  for (const flag of [{ paused: true }, { seeking: true }, { ended: true }, { readyState: 1 }]) {
    const still = lyricFrame({ ...media, ...flag }, -0.1)
    assert.equal(still.time, 3.9)
    assert.equal(still.paused, true)
  }
})

test('动效提前量跟随播放速度，单曲校时只算一次，暂停和跳转保持原位', async () => {
  const { lyricFrame, lyricLeadMs } = await import('../client/music-lyrics.mjs')
  const media = { currentTime: 2, duration: 10, readyState: 4, playbackRate: 1, paused: false }
  const frame = (changes, lead = 100) =>
    lyricFrame({ ...media, ...changes }, -0.1, false, 0.02, undefined, lead)
  assert.equal(frame({}).time, 2.02)
  assert.equal(frame({}).position, 2)
  assert.equal(frame({ playbackRate: 0.5 }).time, 1.96)
  assert.equal(frame({ playbackRate: 2 }).time, 2.14)
  assert.equal(frame({}, 0).time, 1.92)
  assert.equal(frame({}, 120).time, 2.04)
  for (const change of [{ paused: true }, { seeking: true }, { readyState: 1 }, { ended: true }])
    assert.equal(frame(change).time, 1.9)
  assert.equal(lyricFrame(media, -0.1, true, 0.02, undefined, 120).time, 1.9)
  assert.equal(lyricLeadMs(undefined), 100)
  assert.equal(lyricLeadMs(0), 0)
  assert.equal(lyricLeadMs(140), 140)
  for (const invalid of [null, '150', -100, 350, NaN]) assert.equal(lyricLeadMs(invalid), 100)
})

test('歌词帧只接收显示字段，跳转遵循边界，同时间选最后一行', async () => {
  const { lyricIndex, lyricTime, stageSong } = await import('../client/music-lyrics.mjs')
  assert.equal(lyricTime(4.099999), 4.1)
  assert.equal(lyricTime(4.099999, -0.1), 4)
  assert.equal(lyricTime(0, -0.1), 0)
  const source = {
    title: '样本',
    artist: '测试',
    category: '本机',
    kind: 'video',
    src: 'blob:private-recording',
    artworkUrl: '/cover/secret',
    sessionId: 'private-session',
    providerId: 'private-id',
    blob: new Blob(['secret']),
    lrc: '[00:02]测试',
    translation: '[00:02]Test',
  }
  assert.deepEqual(stageSong(source, 12), {
    title: '样本',
    artist: '测试',
    album: '本机',
    video: true,
    duration: 12,
    coverHue: 205,
    lyrics: '[00:02]测试',
    translation: '[00:02]Test',
    description: false,
  })
  const rows = [
    [1, '第一行'],
    [2, '第二行'],
    [2, '第三行'],
    [4, '末行'],
  ]
  assert.deepEqual(
    [0, 1, 1.99, 2, 4, 80].map((time) => lyricIndex(rows, time)),
    [-1, 0, 0, 2, 3, 3],
  )
  assert.equal(lyricIndex([], 3), -1)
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

const testQr = 'data:image/png;base64,ZmFrZQ=='

test('QQ 音乐无需地址即可扫码，确认后使用会话搜索并按歌曲 mid 获取播放链接', async () => {
  const codes = [801, 802, 803]
  let listener
  const qq = createQQProvider(async (req, env, { qqRelay }) => {
    const { pathname, searchParams } = new URL(req.url)
    assert.equal(env.QQ_PLAYBACK_FALLBACK_ENABLED, '1')
    assert.equal(env.QQ_UNVERIFIED_WRITES_ENABLED, '0')
    if (pathname === '/login/qr/key') {
      assert.equal(searchParams.get('channel'), 'qqmusic')
      listener = qqRelay
      return jsonResponse({ data: { unikey: 'hidden-qr-key' } })
    }
    if (pathname.startsWith('/login/qr/')) {
      assert.ok(listener && listener === qqRelay)
      assert.equal(searchParams.get('key'), 'hidden-qr-key')
      if (pathname.endsWith('/create')) return jsonResponse({ data: { qrimg: testQr } })
      const code = codes.shift()
      return jsonResponse({ code, cookie: code === 803 ? 'qqmusic_session=qq-secret; HttpOnly' : '' })
    }
    assert.equal(req.headers.get('x-qq-session'), 'qq-secret')
    assert.doesNotMatch(req.url, /qq-secret/)
    if (pathname === '/search') {
      assert.equal(searchParams.get('keyword'), '测试')
      return jsonResponse({
        items: [
          {
            id: 32,
            mid: 'song1',
            name: '测试',
            singer: [{ name: '甲' }, { name: '乙' }],
            album: { name: '样本', mid: 'cover1' },
            file: { media_mid: 'media1' },
          },
          { mid: 'song1' },
          { id: 4 },
          { mid: '../oops' },
        ],
      })
    }
    assert.equal(pathname, '/getMusicPlay/song1')
    assert.equal(searchParams.get('mediaId'), 'media1')
    return jsonResponse({
      data: { playUrl: { song1: { url: 'https://stream.qqmusic.qq.com/test?key=private' } } },
    })
  })
  const qr = await startGatewayQrLogin({ provider: 'qq' }, { musicProviders: { qq } })
  assert.deepEqual(Object.keys(qr).sort(), ['expiresIn', 'loginSessionId', 'qrCode'])
  assert.equal(qr.qrCode, testQr)
  await assert.rejects(searchGateway(qr.loginSessionId, '测试'), { status: 401 })
  assert.deepEqual(await pollGatewayQrLogin(qr.loginSessionId), { status: 'pending' })
  assert.deepEqual(await pollGatewayQrLogin(qr.loginSessionId), { status: 'scanned' })
  const auth = await pollGatewayQrLogin(qr.loginSessionId)
  assert.equal(auth.status, 'success')
  assert.equal(auth.server.authenticated, true)
  assert.notEqual(auth.sessionId, qr.loginSessionId)
  assert.equal(listener.disconnected, true)
  await assert.rejects(pollGatewayQrLogin(qr.loginSessionId), { status: 401 })
  const { results } = await searchGateway(auth.sessionId, '测试')
  assert.equal(results.length, 1)
  assert.equal(results[0].source, 'QQ 音乐')
  assert.equal(results[0].artist, '甲 / 乙')
  assert.equal(results[0].providerId, 'song1')
  assert.equal(results[0].artworkUrl, '/api/music/source/cover/' + auth.sessionId + '/song1')
  await sourceCover(auth.sessionId, 'song1', mediaSink(), {
    fetchImpl: async (url, { headers }) => {
      assert.match(url, /^https:\/\/y\.(qq\.com|gtimg\.cn)\/music\/photo_new\/.*cover1/)
      assert.doesNotMatch(JSON.stringify(headers), /qq-secret|session|authorization/i)
      return new Response(Buffer.alloc(8), { headers: { 'content-type': 'image/jpeg' } })
    },
  })
  assert.doesNotMatch(
    JSON.stringify([qr, auth, sessionInfo(auth.sessionId), results]),
    /qq-secret|hidden-qr-key|media1|private/,
  )
  const sink = mediaSink()
  await streamSource(auth.sessionId, 'song1', sink.req, sink, {
    fetchImpl: async (url, { headers }) => {
      assert.equal(url, 'https://stream.qqmusic.qq.com/test?key=private')
      assert.doesNotMatch(JSON.stringify(headers), /secret|cookie|session|authorization/i)
      return new Response(Buffer.alloc(8), { headers: { 'content-type': 'audio/wav' } })
    },
  })
  assert.equal(sink.writableEnded, true)
  const lyric = await getGatewayLyrics(auth.sessionId, 'song1', {
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).searchParams.get('songmid'), 'song1')
      assert.doesNotMatch(JSON.stringify(options.headers), /qq-secret|hidden-qr-key/)
      return jsonResponse({ lyric: '[00:00]测试标记', trans: '[00:00]Test marker' })
    },
  })
  assert.equal(lyric.lrc, '[00:00]测试标记')
  assert.equal(lyric.translation, '[00:00]Test marker')
  const qrc = '[1000,800]测(1000,300)试(1300,500)'
  const timed = await getGatewayLyrics(auth.sessionId, 'song1', {
    fetchImpl: async () =>
      jsonResponse({ lyric: '[00:01]测试', qrc, trans: '[00:01]Test', private: 'ignored' }),
  })
  assert.deepEqual(timed, { lrc: qrc, translation: '[00:01]Test', source: 'QQ 音乐' })
  cancelQrLogin(auth.sessionId)
  assert.equal(sessionInfo(auth.sessionId).type, 'qq')
  disconnectSource(auth.sessionId)
  assert.throws(() => sessionInfo(auth.sessionId), { status: 401 })
})

test('QQ 播放保留同一登录和媒体标识，优先整曲，只有明确没有整曲才询问试听', async () => {
  const song = { id: 'song1', mediaId: 'media1' }
  const url = 'https://isure.stream.qqmusic.qq.com/demo.mp3?key=hidden'
  const full = { url: url + ', https://other.qq.com/backup', source: { protocol: 'web-session-vkey' } }
  const denied = { url: '', restriction: { hint: { key: 'playback.maybe-membership' } } }
  const play = async (entries, attempts, expected) => {
    const calls = []
    const provider = createQQProvider(async (req, env) => {
      const { pathname, searchParams } = new URL(req.url)
      assert.equal(pathname, '/getMusicPlay/song1')
      assert.equal(req.headers.get('x-qq-session'), 'fixture')
      assert.equal(searchParams.get('mediaId'), 'media1')
      calls.push(searchParams.get('preview') === '1' ? 'preview' : searchParams.get('quality'))
      const entry = entries.shift()
      if (typeof entry === 'number') return jsonResponse({}, entry)
      return jsonResponse({ data: { playUrl: { song1: entry, otherSong: { url } } } })
    })
    const result = provider.resolve({ token: 'fixture' }, song)
    if (expected.status) await assert.rejects(result, expected)
    else assert.deepEqual(await result, expected)
    assert.deepEqual(calls, attempts)
  }
  await play([full], ['320'], { url, preview: false })
  await play([denied, full], ['320', '128'], { url, preview: false })
  await play([503, full], ['320', '128'], { url, preview: false })
  await play([denied, denied, { url, preview: true }], ['320', '128', 'preview'], { url, preview: true })
  await play([denied, denied, denied], ['320', '128', 'preview'], { url: '', reason: 'membership' })
  await play([denied, undefined], ['320', '128'], { url: '', reason: 'unavailable' })
  for (const status of [401, 403, 429, 504]) await play([status], ['320'], { status })
})

test('QQ 只接受本曲的播放信息，忽略未识别的上游文字，切歌后停止后续查询', async () => {
  const stop = new AbortController()
  let calls = 0
  const provider = createQQProvider(async () => {
    calls++
    if (calls === 4) stop.abort()
    const mid = { url: '', restriction: { hint: { key: 'private-message' } } }
    return jsonResponse({ data: { playUrl: { mid, another: { url: 'https://other.qq.com/file' } } } })
  })
  assert.deepEqual(await provider.resolve('fixture', { id: 'mid' }), { url: '', reason: 'unavailable' })
  await assert.rejects(provider.resolve('fixture', { id: 'mid' }, stop.signal), { name: 'AbortError' })
  assert.equal(calls, 4)
})

async function playlistConnection(handle) {
  const qq = {
    ...createQQProvider(async (request) => {
      assert.equal(request.headers.get('x-qq-session'), 'private-playlist-ticket')
      assert.doesNotMatch(request.url, /private-playlist-ticket/)
      const { pathname, searchParams } = new URL(request.url)
      return handle(pathname, searchParams)
    }),
    async start() {
      return { qrCode: testQr, poll: async () => ({ status: 'success', account: 'private-playlist-ticket' }) }
    },
  }
  const start = await startGatewayQrLogin({ provider: 'qq' }, { musicProviders: { qq } })
  await assert.rejects(musicLibrary(null, 'playlists', { sessionId: start.loginSessionId }), { status: 401 })
  return (await pollGatewayQrLogin(start.loginSessionId)).sessionId
}

test('QQ 完整播放后切回或拖动直接读缓存，退出后其他账号不能命中', async (t) => {
  const fixture = Buffer.from('RIFF-silent-fixture')
  let lookups = 0
  let reads = 0
  async function connect() {
    const id = await playlistConnection((path) => {
      if (path === '/search') return jsonResponse({ items: [{ mid: 'same' }] })
      lookups++
      return jsonResponse({ data: { playUrl: { same: { url: 'https://stream.qqmusic.qq.com/fixture' } } } })
    })
    await searchGateway(id, '测试')
    t.after(() => disconnectSource(id))
    return id
  }
  const listen = async (id, play, range, token) => {
    const sink = mediaSink()
    sink.req.query = { play }
    sink.req.soulstackMobile = true
    if (token) sink.req.headers['x-folia-replay'] = token
    if (range) sink.req.headers.range = range
    await streamSource(id, 'same', sink.req, sink, {
      async fetchImpl() {
        reads++
        return new Response(fixture, {
          status: 206,
          headers: {
            'content-type': 'audio/wav',
            'content-length': String(fixture.length),
            'content-range': 'bytes 0-' + (fixture.length - 1) + '/' + fixture.length,
          },
        })
      },
    })
    return { status: sink.statusCode, headers: sink.headers, bytes: Buffer.concat(sink.chunks) }
  }
  const first = await connect()
  const initial = await listen(first, 'first', 'bytes=0-')
  assert.deepEqual(initial.bytes, fixture)
  await listen(first, 'first', 'bytes=2-')
  assert.deepEqual(sourcePlaybackInfo(first, 'same', 'first'), { preview: false })
  const replay = await listen(first, 'second')
  assert.deepEqual({ reads, lookups }, { reads: 1, lookups: 1 })
  assert.equal(replay.status, 200)
  assert.deepEqual(replay.bytes, fixture)
  assert.deepEqual(sourcePlaybackInfo(first, 'same', 'second'), { preview: false, cached: true })
  const slice = await listen(first, 'second', 'bytes=3-8')
  assert.equal(slice.status, 206)
  assert.deepEqual(slice.bytes, fixture.subarray(3, 9))
  assert.equal(slice.headers['content-range'], 'bytes 3-8/' + fixture.length)
  assert.equal(slice.headers['content-length'], '6')
  assert.deepEqual((await listen(first, 'tail', 'bytes=-2')).bytes, fixture.subarray(-2))
  assert.deepEqual((await listen(first, 'end', 'bytes=6-')).bytes, fixture.subarray(6))
  assert.equal((await listen(first, 'bad', 'bytes=1000-')).status, 416)
  const token = initial.headers['x-folia-replay']
  assert.ok(token)
  const stale = await listen(first, 'stale', undefined, 'old-revision')
  assert.equal(stale.status, 200)
  assert.deepEqual(stale.bytes, fixture)
  assert.equal(stale.headers['x-folia-replay'], token)
  const paired = await listen(first, 'paired', undefined, token)
  assert.equal(paired.status, 204)
  assert.equal(paired.bytes.length, 0)
  assert.deepEqual(sourcePlaybackInfo(first, 'same', 'paired'), { preview: false, cached: true })
  assert.deepEqual({ reads, lookups }, { reads: 1, lookups: 1 })
  disconnectSource(first)
  await assert.rejects(listen(first, 'expired', undefined, token), { status: 401 })
  const another = await connect()
  const fresh = await listen(another, 'new', undefined, token)
  assert.deepEqual(fresh.bytes, fixture)
  assert.notEqual(fresh.headers['x-folia-replay'], token)
  assert.deepEqual({ reads, lookups }, { reads: 2, lookups: 2 })
})

test('分段仅在完整且来自同一文件时合并，不缓存禁存、无效或未读完的响应', async (t) => {
  const audio = Buffer.from('RIFF-audio')
  for (const scenario of ['complete', 'gap', 'different', 'truncated', 'no-store', 'mismatch']) {
    const id = await librarySession()
    t.after(() => disconnectSource(id))
    let reads = 0
    const read = async (range, start, end, revision = 'v1') => {
      const sink = mediaSink()
      if (range) sink.req.headers.range = range
      await navidromeStream(id, 's', sink.req, sink, {
        fetchImpl: async () => {
          reads++
          const headers = {
            'content-type': 'audio/wav',
            'content-length': String(end - start + 1),
            etag: '"' + revision + '"',
          }
          if (range) headers['content-range'] = 'bytes ' + start + '-' + end + '/' + audio.length
          if (scenario === 'no-store') headers['cache-control'] = 'private, no-store'
          if (scenario === 'mismatch') headers['content-range'] = 'bytes 0-8/9'
          return new Response(audio.subarray(start, scenario === 'truncated' ? end : end + 1), {
            status: range ? 206 : 200,
            headers,
          })
        },
      })
      return Buffer.concat(sink.chunks)
    }
    await read('bytes=0-1', 0, 1)
    const next = scenario === 'gap' ? 3 : 2
    await read('bytes=' + next + '-', next, 9, scenario === 'different' ? 'v2' : 'v1')
    const replay = await read(null, 0, 9)
    assert.equal(reads, scenario === 'complete' ? 2 : 3, scenario)
    if (scenario === 'complete') assert.deepEqual(replay, audio)
  }
})

test('同次 QQ 播放的分段共用地址，试听和不可用原因只对本次播放可见，重试重新取址', async (t) => {
  let request = 0
  let mode = 'preview'
  const sessionId = await playlistConnection((path, params) => {
    if (path === '/search') return jsonResponse({ items: [{ mid: 'demo' }] })
    assert.equal(path, '/getMusicPlay/demo')
    request++
    const preview = params.get('preview') === '1'
    const entry =
      mode === 'full' || (preview && mode === 'preview')
        ? { url: 'https://stream.qqmusic.qq.com/demo?private=signed-url', preview }
        : { url: '', restriction: { hint: { key: 'playback.maybe-region-restricted' } } }
    return jsonResponse({ data: { playUrl: { demo: entry } } })
  })
  t.after(() => disconnectSource(sessionId))
  await searchGateway(sessionId, '测试')
  const stream = async (play, range) => {
    const sink = mediaSink()
    sink.req.query = { play }
    sink.req.headers.range = range
    await streamSource(sessionId, 'demo', sink.req, sink, {
      fetchImpl: async (url, { headers }) => {
        assert.match(url, /private=signed-url/)
        assert.equal(headers.Range, range)
        return new Response(Buffer.alloc(2), { status: 206, headers: { 'content-type': 'audio/mpeg' } })
      },
    })
    assert.equal(sink.statusCode, 206)
  }
  await stream('first', 'bytes=0-1')
  await stream('first', 'bytes=2-3')
  assert.equal(request, 3)
  const info = (play, trackId = 'demo') => sourcePlaybackInfo(sessionId, trackId, play)
  assert.deepEqual(info('first'), { preview: true })
  assert.deepEqual(info('first', 'different'), {})
  assert.deepEqual(info('another'), {})
  mode = 'refused'
  await assert.rejects(stream('second', 'bytes=0-1'), { status: 404 })
  assert.deepEqual(info('second'), { reason: 'region' })
  mode = 'full'
  await stream('retry', 'bytes=0-1')
  assert.equal(request, 7)
  assert.deepEqual(info('retry'), { preview: false })
  assert.deepEqual(info('first'), { preview: true })
  disconnectSource(sessionId)
  assert.throws(() => info('first'), { status: 401 })
})

test('QQ 区分限流、超时和失效的会话，音频服务器拒绝请求不会要求重新登录', async (t) => {
  let status = 200
  const sessionId = await playlistConnection((path) => {
    if (path === '/search') return jsonResponse({ items: [{ mid: 'demo' }] })
    const demo = { url: 'https://stream.qqmusic.qq.com/file?signature=fixture' }
    return jsonResponse({ data: { playUrl: { demo } }, message: 'private upstream message' }, status)
  })
  t.after(() => disconnectSource(sessionId))
  await searchGateway(sessionId, '测试')
  for (const [upstream, expected, reason] of [
    [429, 429, 'busy'],
    [504, 504, 'timeout'],
    [200, 502, 'network'],
    [401, 401, 'expired'],
  ]) {
    status = upstream
    const sink = mediaSink()
    const play = 'attempt-' + status
    sink.req.query = { play }
    const fetchImpl = async () => new Response('private', { status: 401 })
    await assert.rejects(streamSource(sessionId, 'demo', sink.req, sink, { fetchImpl }), (error) => {
      assert.equal(error.status, expected)
      assert.doesNotMatch(error.message, /private|fixture|signature|ticket/i)
      return true
    })
    assert.deepEqual(sourcePlaybackInfo(sessionId, 'demo', play), { reason })
  }
})

test('QQ 歌单按目录与归属读取，收藏续页去重，封面请求不携带凭据', async (t) => {
  const seen = []
  const sessionId = await playlistConnection(async (path, params) => {
    seen.push(path)
    if (path === '/user/playlist') {
      assert.equal(params.has('uid'), false)
      const collected = {
        tid: '4381',
        dirId: 201,
        name: '其他人的收藏',
        songnum: 1,
        logo: '//p.qpic.cn/cover?hidden=yes',
      }
      if (params.has('favoriteOffset')) {
        assert.equal(params.get('favoriteOffset'), '1000')
        return jsonResponse({ playlist: [collected, { tid: '4382', name: '第二页' }], more: false })
      }
      return jsonResponse({
        playlist: [
          collected,
          { dirName: '私密歌单', dirId: 17, tid: '4281', songNum: 2, dirShow: 2 },
          { dirName: '喜欢', dirId: 201, tid: '4251', songNum: 44 },
          { dirName: '坏数据', dirId: '../4', tid: 'x/2' },
        ],
        more: true,
        nextFavoriteOffset: 1000,
      })
    }
    if (path === '/user/liked-songs') {
      const songs = Array.from({ length: 44 }, (_, i) => ({ mid: 'liked' + i, title: '样本 ' + i }))
      return jsonResponse({ songs, total: 44 })
    }
    if (path === '/user/playlist-detail') {
      assert.equal(params.get('tid'), '4281')
      assert.equal(params.get('dirid'), '17')
      return jsonResponse({
        total: 2,
        songs: [
          { mid: 'sample1', name: '本机样本', file: { media_mid: 'audio1' } },
          { songmid: 'sample2', name: '第二首' },
        ],
      })
    }
    if (path === '/getSongListDetail/4381')
      return jsonResponse({
        response: {
          cdlist: [
            {
              dissname: '收藏样本',
              songlist: [
                {
                  songmid: 'shared',
                  songname: '歌曲样本',
                  albumname: '旧格式专辑',
                  singer: [{ name: '甲' }, { name: '乙' }],
                  albummid: 'cover1',
                  strMediaMid: 'originalMedia',
                  raw: 'no-leak',
                },
              ],
            },
          ],
        },
      })
    if (path === '/getMusicPlay/shared') {
      assert.equal(params.get('mediaId'), 'originalMedia')
      return jsonResponse({
        data: { playUrl: { shared: { url: 'https://stream.qqmusic.qq.com/test?key=private' } } },
      })
    }
    throw new Error('Unexpected route')
  })
  t.after(() => disconnectSource(sessionId))
  const call = (action, data) => musicLibrary(null, action, { sessionId, ...data })
  await assert.rejects(call('playlist', { playlistId: 'tid-4281' }), { status: 404 })
  await assert.rejects(call('playlist', { playlistId: '../tid-4381' }), { status: 400 })
  await assert.rejects(call('playlists', { offset: 1000 }), { status: 409 })
  const lists = await call('playlists', { uid: 'foreign', account: 'foreign' })
  assert.deepEqual(
    lists.playlists.map(({ id, kind }) => [id, kind]),
    [
      ['liked', 'liked'],
      ['tid-4381', 'collected'],
      ['tid-4281', 'created'],
    ],
  )
  assert.equal(lists.nextOffset, 1000)
  assert.doesNotMatch(JSON.stringify(lists), /hidden=yes|p.qpic|private-playlist-ticket|dirId/)
  assert.equal(lists.playlists[1].artworkUrl, '/api/music/source/playlist-cover/' + sessionId + '/tid-4381')
  await sourceCover(sessionId, 'tid-4381', mediaSink(), {
    playlist: true,
    fetchImpl: async (url, { headers }) => {
      assert.equal(url, 'https://p.qpic.cn/cover?hidden=yes')
      assert.doesNotMatch(JSON.stringify(headers), /private|cookie|authorization/i)
      return new Response('test', { headers: { 'content-type': 'image/jpeg' } })
    },
  })
  const next = await call('playlists', { offset: 1000 })
  assert.deepEqual(
    next.playlists.map((l) => l.id),
    ['tid-4382'],
  )
  await assert.rejects(call('playlists', { offset: 1000 }), { status: 409 })
  const liked = await call('playlist', { playlistId: 'liked' })
  assert.equal(liked.playlist.tracks.length, 44)
  const own = await call('playlist', { playlistId: 'tid-4281', dirId: 999 })
  assert.deepEqual(
    own.playlist.tracks.map((s) => s.id),
    ['qq-sample1', 'qq-sample2'],
  )
  const detail = await call('playlist', { playlistId: 'tid-4381' })
  assert.equal(detail.playlist.tracks[0].album, '旧格式专辑')
  assert.equal(detail.playlist.tracks[0].artist, '甲 / 乙')
  assert.equal(detail.playlist.tracks[0].providerId, 'shared')
  assert.doesNotMatch(JSON.stringify(detail), /no-leak|originalMedia|ticket|\.qq\.com/)
  assert.ok(!seen.some((p) => p.startsWith('/getMusicPlay')))
  const sink = mediaSink()
  await streamSource(sessionId, 'shared', sink.req, sink, {
    fetchImpl: async (url) => {
      assert.equal(url, 'https://stream.qqmusic.qq.com/test?key=private')
      return new Response('test', { headers: { 'content-type': 'audio/wav' } })
    },
  })
  assert.equal(seen.at(-1), '/getMusicPlay/shared')
  assert.equal(sink.writableEnded, true)
})

test('歌单翻页使用原始偏移，去重保序，拒绝重复页、空页和截断的更新', async () => {
  const song = (id) => ({ id })
  const pages = [
    { songs: [song('a'), song('b')], size: 3, more: true, total: 5 },
    { songs: [song('b'), song('c')], size: 2, more: false, total: 5 },
  ]
  const offsets = []
  const result = await collectQQSongs(async (offset) => {
    offsets.push(offset)
    return pages.shift()
  })
  assert.deepEqual(offsets, [0, 3])
  assert.deepEqual(result, { songs: [song('a'), song('b'), song('c')], unavailable: 1 })
  for (const page of [
    { songs: [], size: 0, more: true, total: 6 },
    { songs: [song('a')], size: 1, more: true, total: 6 },
    { songs: [song('b')], size: 1, more: false, total: 6 },
    { songs: [], size: 1, more: false, total: 1 },
  ])
    await assert.rejects(
      collectQQSongs(async () => page),
      { status: 502 },
    )
  assert.deepEqual(await collectQQSongs(async () => ({ songs: [], size: 0, total: 0, more: false })), {
    songs: [],
    unavailable: 0,
  })
})

test('准备导入歌单只读，迟到的结果和已替换的准备编号都不能写回', async (t) => {
  const delayed = Promise.withResolvers()
  let reads = 0
  const sessionId = await playlistConnection(async (path) => {
    if (path === '/login/status') return jsonResponse({ data: { profile: { str_musicid: '99887766' } } })
    if (path === '/user/playlist') return jsonResponse({ playlist: [{ dirId: 201, dirName: '我喜欢' }] })
    assert.equal(path, '/user/liked-songs')
    if (++reads === 1) await delayed.promise
    return jsonResponse({ songs: [{ mid: 'sample' }], total: 1 })
  })
  t.after(() => disconnectSource(sessionId))
  const call = (action, data) => musicLibrary(null, action, { sessionId, playlistId: 'liked', ...data })
  await call('playlists')
  const first = call('playlist', { prepare: true })
  await setImmediate()
  assert.equal(reads, 1)
  const second = await call('playlist', { prepare: true })
  delayed.resolve()
  await assert.rejects(first, { status: 409 })
  assert.deepEqual(Object.keys(second), ['prepared'])
  assert.ok(second.prepared)
  const latest = await call('playlist', { prepare: true })
  assert.notEqual(latest.prepared, second.prepared)
  assert.equal(reads, 2)
  await assert.rejects(call('playlist/import', second), { status: 409 })
  await call('playlists')
  await assert.rejects(call('playlist/import', latest), { status: 409 })
  assert.equal(reads, 2)
})

test('过期和断开时歌单不能写回，第三方错误与会话隔离', async () => {
  let finish
  const sessionId = await playlistConnection(async (path) => {
    if (path === '/login/status') return jsonResponse({ data: { profile: { str_musicid: '99887766' } } })
    if (path === '/user/playlist') return jsonResponse({ playlist: [{ dirId: 201, dirName: '我喜欢' }] })
    if (path === '/user/liked-songs')
      return new Promise((resolve) => {
        finish = resolve
      })
    throw new Error('private-playlist-ticket')
  })
  await musicLibrary(null, 'playlists', { sessionId })
  const op = musicLibrary(null, 'playlist/import', { sessionId, playlistId: 'liked' })
  await setImmediate()
  assert.equal(typeof finish, 'function')
  disconnectSource(sessionId)
  finish(jsonResponse({ songs: [{ mid: 'test' }], total: 1 }))
  await assert.rejects(op, { status: 401 })
  let status = 401
  const badSession = await playlistConnection(async () =>
    jsonResponse({ error: 'private-playlist-ticket' }, status),
  )
  await assert.rejects(musicLibrary(null, 'playlists', { sessionId: badSession }), { status: 401 })
  status = 500
  await assert.rejects(
    musicLibrary(null, 'playlists', { sessionId: badSession }),
    (error) => error.status === 502 && !error.message.includes('private-playlist-ticket'),
  )
  disconnectSource(badSession)
})

test('酷狗直接扫码保留设备标识，用户确认后才将账号交给搜索、播放地址和歌词接口', async () => {
  let mid
  let resolutions = 0
  const formats = []
  const states = [1, 2, 3, 4]
  const kugou = createKugouProvider(async (operation, params, cookie) => {
    if (operation === 'login_qr_key') {
      mid = cookie.KUGOU_API_MID
      assert.match(mid, /^\d+$/)
      return { data: { qrcode: 'private-kg-key' } }
    }
    assert.equal(cookie.KUGOU_API_MID, mid)
    if (operation.startsWith('login_')) {
      assert.equal(params.key, 'private-kg-key')
      assert.equal(cookie.token, undefined)
      if (operation === 'login_qr_create') return { data: { base64: testQr } }
      return { data: { status: states.shift(), token: 'kg-secret', userid: 123456, dfid: 'kg-dfid' } }
    }
    assert.equal(cookie.token, 'kg-secret')
    assert.equal(cookie.userid, 123456)
    if (operation === 'search') {
      assert.equal(params.keywords, '样本')
      return {
        data: {
          lists: [
            {
              FileHash: 'sample1',
              SongName: '<em>样本</em>',
              SingerName: '测试歌手',
              AlbumID: '12',
              MixSongID: '23',
              Duration: 6,
              Image: 'http://img.kgimg.com/{size}/cover.jpg',
            },
          ],
        },
      }
    }
    if (operation === 'song_url') {
      resolutions++
      assert.equal(params.hash, 'sample1')
      assert.equal(params.album_id, '12')
      assert.equal(params.album_audio_id, '23')
      return { url: ['http://fs.example.kugou.com/silent.wav'] }
    }
    if (operation === 'search_lyric') {
      assert.equal(params.duration, 6000)
      return { candidates: [{ id: 12, accesskey: 'private-lyric-key' }] }
    }
    assert.equal(operation, 'lyric')
    assert.equal(params.accesskey, 'private-lyric-key')
    formats.push(params.fmt)
    if (params.fmt === 'krc')
      return { decodeContent: formats.length === 1 ? '[0,1800]<0,900,0>测<900,900,0>试' : '' }
    assert.equal(params.fmt, 'lrc')
    return { decodeContent: '[00:00]测试标记' }
  })
  const qr = await startGatewayQrLogin({ provider: 'kugou' }, { musicProviders: { kugou } })
  assert.equal(qr.qrCode, testQr)
  for (const status of ['pending', 'scanned', 'scanned']) {
    assert.deepEqual(await pollGatewayQrLogin(qr.loginSessionId), { status })
  }
  const login = await pollGatewayQrLogin(qr.loginSessionId)
  const { sessionId } = login
  assert.equal(login.status, 'success')
  const { results } = await searchGateway(sessionId, '样本')
  assert.equal(results[0].title, '样本')
  assert.equal(results[0].artworkUrl, '/api/music/source/cover/' + sessionId + '/sample1')
  await sourceCover(sessionId, 'sample1', mediaSink(), {
    fetchImpl: async (url, { headers }) => {
      assert.equal(url, 'https://img.kgimg.com/480/cover.jpg')
      assert.doesNotMatch(JSON.stringify(headers), /kg-secret|cookie|session|authorization/i)
      return new Response(Buffer.alloc(8), { headers: { 'content-type': 'image/jpeg' } })
    },
  })
  assert.equal(results[0].providerId, 'sample1')
  const lyrics = await getGatewayLyrics(sessionId, 'sample1')
  assert.equal(lyrics.lrc, '[0,1800]<0,900,0>测<900,900,0>试')
  assert.equal((await getGatewayLyrics(sessionId, 'sample1')).lrc, '[00:00]测试标记')
  assert.deepEqual(formats, ['krc', 'krc', 'lrc'])
  assert.doesNotMatch(
    JSON.stringify([qr, login, sessionInfo(sessionId), results, lyrics]),
    /kg-secret|kg-dfid|123456|private-|KUGOU_API/,
  )
  const sink = mediaSink()
  await streamSource(sessionId, 'sample1', sink.req, sink, {
    fetchImpl: async (url, { headers }) => {
      assert.equal(url, 'https://fs.example.kugou.com/silent.wav')
      assert.doesNotMatch(JSON.stringify(headers), /kg-secret|cookie|token|authorization/i)
      return new Response(Buffer.alloc(8), {
        headers: { 'content-type': 'audio/wav', 'content-length': '8' },
      })
    },
  })
  assert.equal(sink.writableEnded, true)
  const replay = mediaSink()
  await streamSource(sessionId, 'sample1', replay.req, replay, {
    fetchImpl: () => assert.fail('酷狗重播不应再次下载音频'),
  })
  assert.equal(resolutions, 1)
  assert.deepEqual(Buffer.concat(replay.chunks), Buffer.alloc(8))
  disconnectSource(sessionId)
})

test('没有可用凭据时不创建登录会话，SDK 错误和自定义令牌不会泄露给其他音源', async () => {
  const privateValue = 'NEVER-RETURN-THIS'
  const qq = createQQProvider(async (req) => {
    const path = new URL(req.url).pathname
    if (path.endsWith('/key')) return jsonResponse({ data: { unikey: privateValue } })
    if (path.endsWith('/create')) return jsonResponse({ data: { qrimg: testQr } })
    return jsonResponse({ code: 803, cookie: 'other=' + privateValue })
  })
  const kugou = createKugouProvider(async (operation) => {
    if (operation === 'login_qr_key') return { data: { qrcode: privateValue } }
    if (operation === 'login_qr_create') return { data: { base64: testQr } }
    return { data: { status: 4, token: privateValue } }
  })
  const musicProviders = { qq, kugou }
  for (const provider of ['qq', 'kugou']) {
    await assert.rejects(startGatewayQrLogin({ provider, token: privateValue }, { musicProviders }), {
      status: 400,
    })
    const start = await startGatewayQrLogin({ provider }, { musicProviders })
    await assert.rejects(pollGatewayQrLogin(start.loginSessionId), { status: 502 })
    assert.throws(() => sessionInfo(start.loginSessionId), { status: 401 })
    cancelQrLogin(start.loginSessionId)
  }
  const rejects = createQQProvider(async () => {
    throw new Error('private ' + privateValue)
  })
  await assert.rejects(
    startGatewayQrLogin({ provider: 'qq' }, { musicProviders: { qq: rejects } }),
    (err) => err.status === 502 && !err.message.includes(privateValue),
  )
  await assert.rejects(startGatewayQrLogin({ provider: 'invalid' }), { status: 400 })
})

test('取消、超时或同时检查同一张二维码时，不能用过时的确认恢复登录', async (t) => {
  const { promise, resolve } = Promise.withResolvers()
  let closed = 0,
    checks = 0
  const qq = {
    name: 'QQ 音乐',
    baseUrl: 'https://y.qq.com',
    async start() {
      return {
        qrCode: testQr,
        expiresIn: 2,
        close() {
          closed++
        },
        async poll() {
          checks++
          return promise
        },
      }
    },
  }
  const begin = () => startGatewayQrLogin({ provider: 'qq' }, { musicProviders: { qq } })
  const { loginSessionId } = await begin()
  const pending = pollGatewayQrLogin(loginSessionId)
  assert.deepEqual(await pollGatewayQrLogin(loginSessionId), { status: 'pending' })
  assert.equal(checks, 1)
  cancelQrLogin(loginSessionId)
  cancelQrLogin(loginSessionId)
  resolve({ status: 'success', account: 'late-token' })
  assert.deepEqual(await pending, { status: 'expired' })
  assert.equal(closed, 1)
  await assert.rejects(pollGatewayQrLogin(loginSessionId), { status: 401 })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 })
  const second = await begin()
  t.mock.timers.tick(2100)
  assert.equal(closed, 2)
  await assert.rejects(pollGatewayQrLogin(second.loginSessionId), { status: 401 })
  assert.equal(checks, 1)
})

test('直接音源每一跳都限制在平台媒体域名，拒绝无权限的歌曲和带凭据的链接', async () => {
  const urls = [
    'https://example.org/test',
    'https://name@fs.example.kugou.com/test',
    '',
    'https://fs.example.kugou.com/test',
  ]
  const kugou = {
    baseUrl: 'https://www.kugou.com',
    name: '酷狗音乐',
    async start() {
      return { qrCode: testQr, poll: async () => ({ status: 'success', account: 'test-only' }) }
    },
    async search() {
      return [{ id: 'sample', title: '测试' }]
    },
    async resolve() {
      return urls.shift()
    },
  }
  const { loginSessionId } = await startGatewayQrLogin({ provider: 'kugou' }, { musicProviders: { kugou } })
  const { sessionId } = await pollGatewayQrLogin(loginSessionId)
  await searchGateway(sessionId, '测试')
  const requests = []
  const fetchImpl = async (url) => {
    requests.push(url)
    return new Response(null, { status: 302, headers: { Location: 'https://example.org/out' } })
  }
  for (const status of [502, 502, 404, 502]) {
    const sink = mediaSink()
    await assert.rejects(streamSource(sessionId, 'sample', sink.req, sink, { fetchImpl }), { status })
  }
  assert.deepEqual(requests, ['https://fs.example.kugou.com/test'])
  disconnectSource(sessionId)
})
