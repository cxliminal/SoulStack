import { randomUUID } from 'node:crypto'
import { once } from 'node:events'

const SEARCH_URL = 'https://itunes.apple.com/search'
const SESSION_TTL = 30 * 60 * 1000
const sessions = new Map()
const LRCLIB_URL = 'https://lrclib.net/api/get'

function cleanTerm(value) {
  return String(value || '')
    .trim()
    .slice(0, 120)
}

function cleanUrl(value) {
  let url
  try {
    url = new URL(String(value || '').trim())
  } catch {
    throw responseError('请输入有效的音源地址。', 400)
  }
  if (url.username || url.password || url.search || url.hash)
    throw responseError('服务地址不能包含凭据、查询参数或片段。', 400)
  if (!['http:', 'https:'].includes(url.protocol))
    throw Object.assign(new Error('音源地址必须使用 HTTP 或 HTTPS。'), { status: 400 })
  return url.toString().replace(/\/$/, '')
}

function authHeaders(token, cookie = '') {
  const headers = token
    ? { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    : { Accept: 'application/json' }
  if (cookie) headers.Cookie = cookie
  return headers
}

function newSession(value) {
  const now = Date.now()
  for (const [key, entry] of sessions) {
    if (entry.qrExpiresAt <= now || now - entry.touchedAt > SESSION_TTL) sessions.delete(key)
  }
  const id = randomUUID()
  sessions.set(id, { ...value, createdAt: Date.now(), touchedAt: Date.now(), tracks: new Map() })
  return id
}

function getSession(id, kind = 'connected') {
  const session = sessions.get(String(id || ''))
  if (!session || Date.now() - session.touchedAt > SESSION_TTL) {
    sessions.delete(String(id || ''))
    throw Object.assign(new Error('音源连接已过期，请重新连接。'), { status: 401 })
  }
  if (
    Boolean(session.qrExpiresAt) !== (kind === 'pending') ||
    (kind === 'gateway' && session.type === 'navidrome') ||
    (kind === 'navidrome' && session.type !== 'navidrome')
  ) {
    throw responseError('请先连接当前音源。', 401)
  }
  session.touchedAt = Date.now()
  return session
}

function responseError(message, status = 502) {
  return Object.assign(new Error(message), { status })
}

async function readJson(response, message = '音源没有返回有效数据。') {
  if (!response.ok) throw responseError(`${message}（${response.status}）`)
  try {
    return await response.json()
  } catch {
    throw responseError(message)
  }
}

function subsonic(payload) {
  const body = payload?.['subsonic-response'] || payload?.subsonicResponse || payload
  if (body?.status === 'failed' || body?.error)
    throw responseError(body?.error?.message || 'Navidrome 返回了错误。', 502)
  return body || {}
}

function normalizeNavidromeSong(song, sessionId, index = 0) {
  const id = String(song?.id || `navidrome-${index}`)
  return {
    id: `navidrome-${sessionId}-${id}`,
    providerId: id,
    title: String(song?.title || '未命名曲目').slice(0, 160),
    artist: String(song?.artist || song?.artistName || '未知艺术家').slice(0, 160),
    album: String(song?.album || song?.albumName || 'Navidrome').slice(0, 160),
    category: 'Navidrome',
    description: song?.genre ? String(song.genre).slice(0, 100) : 'OpenSubsonic 音源',
    kind: 'music',
    source: 'Navidrome',
    duration: Number(song?.duration || 0),
    trackNumber: Number(song?.track || 0),
    year: Number(song?.year || 0),
    artworkUrl: song?.coverArt
      ? `/api/music/navidrome/cover/${sessionId}/${encodeURIComponent(song.coverArt)}`
      : '',
    src: `/api/music/navidrome/stream/${sessionId}/${encodeURIComponent(id)}`,
  }
}

function extractGatewayItems(payload) {
  const candidates = [
    payload?.results,
    payload?.data?.results,
    payload?.data?.list,
    payload?.list,
    payload?.songs,
    payload?.data,
  ]
  return candidates.find(Array.isArray) || []
}

function normalizeGatewayTrack(item, sessionId, provider, index = 0) {
  const id = String(item?.id ?? item?.hash ?? item?.songmid ?? item?.mid ?? `${provider}-${index}`)
  const url =
    item?.url ||
    item?.playUrl ||
    item?.play_url ||
    item?.audioUrl ||
    item?.audio_url ||
    item?.src ||
    item?.data?.url ||
    ''
  return {
    id: `${provider}-${sessionId}-${id}`,
    providerId: id,
    providerKey: item?.hash ? 'hash' : 'id',
    title: String(item?.title || item?.songname || item?.songName || item?.name || '未命名曲目').slice(
      0,
      160,
    ),
    artist: String(
      item?.artist ||
        item?.artist_name ||
        item?.singer ||
        item?.artistname ||
        item?.singername ||
        '未知艺术家',
    ).slice(0, 160),
    album: String(
      item?.album ||
        item?.album_name ||
        item?.albumname ||
        item?.albumName ||
        (provider === 'qq' ? 'QQ 音乐' : '酷狗音乐'),
    ).slice(0, 160),
    category: provider === 'qq' ? 'QQ 音乐' : '酷狗音乐',
    description: '兼容网关音源',
    kind: 'music',
    source: provider === 'qq' ? 'QQ 音乐网关' : '酷狗网关',
    artworkUrl: String(item?.artworkUrl || item?.pic || item?.cover || item?.album_pic || '').slice(0, 800),
    remoteUrl: url ? String(url) : '',
    src: `/api/music/source/stream/${sessionId}/${encodeURIComponent(id)}`,
  }
}

export async function searchMusic(term, { fetchImpl = fetch } = {}) {
  const q = cleanTerm(term)
  if (q.length < 2) return { results: [] }
  const url = `${SEARCH_URL}?term=${encodeURIComponent(q)}&media=music&entity=song&limit=20`
  const response = await fetchImpl(url, { headers: { Accept: 'application/json' } })
  if (!response.ok) throw Object.assign(new Error('在线音乐搜索暂时不可用。'), { status: 502 })
  const payload = await response.json()
  const results = Array.isArray(payload?.results)
    ? payload.results
        .filter((item) => item?.previewUrl && item?.trackId)
        .map((item) => ({
          trackId: Number(item.trackId),
          title: String(item.trackName || '未命名曲目').slice(0, 160),
          artist: String(item.artistName || '未知艺术家').slice(0, 160),
          album: String(item.collectionName || 'iTunes 试听').slice(0, 160),
          previewUrl: String(item.previewUrl),
          artworkUrl: String(item.artworkUrl100 || '').replace('100x100', '300x300'),
        }))
    : []
  return { results }
}

// OpenSubsonic requires the client and protocol version even for binary endpoints.
function navidromeParams(apiKey, fields = {}) {
  return new URLSearchParams({ f: 'json', v: '1.16.1', c: 'SoulStack', apiKey, ...fields })
}

export async function connectNavidrome({ baseUrl, apiKey }, { fetchImpl = fetch } = {}) {
  const base = cleanUrl(baseUrl)
  const key = String(apiKey || '').trim()
  if (!key || key.length < 8) throw responseError('请填写 Navidrome API Key。', 400)
  const params = navidromeParams(key)
  const response = await fetchImpl(`${base}/rest/ping.view?${params}`, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  const payload = subsonic(await readJson(response, 'Navidrome 连接失败。'))
  const server = {
    type: 'navidrome',
    serverVersion: payload.serverVersion || '',
    version: payload.version || '1.16.1',
  }
  const id = newSession({ type: 'navidrome', baseUrl: base, apiKey: key, server })
  return { sessionId: id, server }
}

export async function searchNavidrome(sessionId, term, { fetchImpl = fetch } = {}) {
  const session = getSession(sessionId, 'navidrome')
  const q = cleanTerm(term)
  if (q.length < 2) return { results: [] }
  const params = navidromeParams(session.apiKey, { query: q, songCount: '30' })
  const response = await fetchImpl(`${session.baseUrl}/rest/search3.view?${params}`, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  const body = subsonic(await readJson(response, 'Navidrome 搜索失败。'))
  const results = (body?.searchResult3?.song || []).map((song, index) =>
    normalizeNavidromeSong(song, sessionId, index),
  )
  results.forEach((item) => session.tracks.set(item.providerId, { type: 'navidrome', id: item.providerId }))
  return { results }
}

export async function navidromeLyrics(sessionId, songId, { fetchImpl = fetch } = {}) {
  const session = getSession(sessionId, 'navidrome')
  const params = navidromeParams(session.apiKey, { id: String(songId) })
  const response = await fetchImpl(`${session.baseUrl}/rest/getLyricsBySongId.view?${params}`, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  const body = subsonic(await readJson(response, 'Navidrome 歌词读取失败。'))
  const root = body?.lyricsList || body?.lyrics || {}
  const structured = root?.structuredLyrics?.[0]?.line || root?.structuredLyrics?.[0]?.lines || []
  if (Array.isArray(structured) && structured.length) {
    return {
      lrc: structured
        .map((line) => {
          const sec = Math.max(0, Number(line.start || line.startTimeMs || 0) / 1000)
          return `[${Math.floor(sec / 60)}:${(sec % 60).toFixed(2).padStart(5, '0')}]${String(line.value || line.text || '')}`
        })
        .join('\n'),
      source: 'Navidrome',
    }
  }
  const plain = root?.value || root?.text || root?.[0]?.value || ''
  return { lrc: String(plain || ''), source: plain ? 'Navidrome' : '' }
}

export async function connectGateway({ provider, baseUrl, token = '' }, { fetchImpl = fetch } = {}) {
  if (!['qq', 'kugou'].includes(provider)) throw responseError('不支持的在线音源。', 400)
  const base = cleanUrl(baseUrl)
  const id = newSession({ type: provider, baseUrl: base, token: String(token || '').trim() })
  try {
    const response = await fetchImpl(`${base}/health`, {
      headers: authHeaders(token),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok && response.status !== 404) throw responseError('网关连接失败。', 502)
  } catch (error) {
    sessions.delete(id)
    throw error
  }
  return { sessionId: id, server: { type: provider, baseUrl: base } }
}

// Keep only cookie pairs, never the Set-Cookie attributes. Some gateways rotate
// the challenge cookie between the scan and confirmation responses.
function updatedCookies(existing = '', response, extra = '') {
  const pairs = new Map()
  const add = (pair) => {
    const at = pair.indexOf('=')
    if (at < 1) return
    const name = pair.slice(0, at).trim()
    const value = pair.slice(at + 1).trim()
    if (
      !/^[\w.-]+$/.test(name) ||
      /^(domain|expires|path|max-age|samesite|priority)$/i.test(name) ||
      /[\r\n]/.test(value)
    )
      return
    if (value) pairs.set(name, value)
    else pairs.delete(name)
  }
  existing.split(';').forEach(add)
  const cookies = response.headers?.getSetCookie?.() || [response.headers?.get?.('set-cookie') || '']
  for (const item of cookies) add(item.split(';')[0])
  for (const value of Array.isArray(extra) ? extra : [extra]) {
    if (typeof value === 'string') value.split(';').forEach(add)
    else if (value && typeof value === 'object') {
      for (const [name, part] of Object.entries(value)) {
        if (typeof part === 'string' && !part.includes(';')) add(name + '=' + part)
      }
    }
  }
  return Array.from(pairs, ([name, value]) => name + '=' + value).join('; ')
}

const MAX_QR_BYTES = 512 * 1024
async function qrImage(response) {
  const mime = response.headers?.get?.('content-type')?.split(';')[0]?.trim()
  if (
    !/^image\/(png|jpeg|webp|gif)$/i.test(mime) ||
    Number(response.headers.get('content-length')) > MAX_QR_BYTES ||
    !response.body
  )
    throw responseError('网关没有返回支持的二维码图片。')
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > MAX_QR_BYTES) throw responseError('二维码图片过大。')
    chunks.push(chunk)
  }
  if (!size) throw responseError('二维码图片为空。')
  return 'data:' + mime + ';base64,' + Buffer.concat(chunks).toString('base64')
}

async function qrValue(payload, session, fetchImpl) {
  const data = payload?.data && !Array.isArray(payload.data) ? payload.data : {}
  const candidates = [
    payload?.qrCode,
    payload?.qrCodeUrl,
    payload?.qrcode,
    payload?.image,
    payload?.imageUrl,
    payload?.base64,
    data.qrCode,
    data.qrCodeUrl,
    data.qrcode,
    data.image,
    data.imageUrl,
    data.base64,
    payload?.url,
    data.url,
  ]
  const value = candidates.find((item) => typeof item === 'string' && item.trim())?.trim()
  if (!value || value.length > Math.ceil((MAX_QR_BYTES * 4) / 3) + 32) return ''
  if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/i.test(value)) return value
  if (/^[A-Za-z0-9+/=_-]{80,}$/.test(value))
    return 'data:image/png;base64,' + value.replace(/-/g, '+').replace(/_/g, '/')
  if (!/^(https?:\/\/|\/|\.\.?\/)/i.test(value)) return ''
  const url = new URL(value, session.baseUrl + '/')
  if (url.origin !== new URL(session.baseUrl).origin || url.username || url.password) return ''
  const response = await fetchImpl(url.href, {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      ...authHeaders(session.token, session.cookie),
      Accept: 'image/png,image/jpeg,image/webp,image/gif',
    },
  })
  if (!response.ok) throw responseError('二维码图片获取失败。')
  session.cookie = updatedCookies(session.cookie, response)
  return qrImage(response)
}

function qrIdentifier(payload) {
  const data = payload?.data && !Array.isArray(payload.data) ? payload.data : {}
  const candidates = [
    payload?.identifier,
    payload?.qrsig,
    payload?.uuid,
    payload?.unikey,
    payload?.key,
    payload?.token,
    data.identifier,
    data.qrsig,
    data.uuid,
    data.unikey,
    data.key,
    data.token,
  ]
  return String(
    candidates.find((item) => item !== undefined && item !== null && String(item).trim()) || '',
  ).trim()
}

function qrStatus(payload) {
  const data = payload?.data && !Array.isArray(payload.data) ? payload.data : {}
  const raw =
    data.loginStatus ??
    data.status ??
    data.state ??
    data.code ??
    payload?.loginStatus ??
    payload?.state ??
    payload?.status ??
    payload?.code ??
    ''
  const value = String(raw).trim().toLowerCase()
  if (
    [
      '803',
      'success',
      'ok',
      'confirmed',
      'confirm',
      'logged_in',
      'loggedin',
      'complete',
      'completed',
    ].includes(value)
  )
    return 'success'
  if (['802', 'scanned', 'scan', 'confirming', 'waiting_confirm', 'waiting-confirm'].includes(value))
    return 'scanned'
  if (['800', 'expired', 'expire', 'failed', 'fail', 'timeout', 'error'].includes(value)) return 'expired'
  return 'pending'
}

async function gatewayJson(response, message) {
  if (!response.ok) throw responseError(`${message}（${response.status}）`)
  const type = response.headers?.get?.('content-type') || ''
  if (type.includes('application/json') || type.includes('+json') || !type) {
    try {
      return await response.json()
    } catch {
      throw responseError(message)
    }
  }
  return { qrCode: await qrImage(response) }
}

async function gatewayQrRequest(session, paths, { fetchImpl = fetch, method = 'GET' } = {}) {
  let lastError
  for (const path of paths) {
    try {
      const response = await fetchImpl(`${session.baseUrl}${path}`, {
        method,
        headers: authHeaders(session.token, session.cookie),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      })
      if (response.status === 404 || response.status === 405) {
        lastError = response
        continue
      }
      return response
    } catch (error) {
      lastError = error
      break
    }
  }
  if (lastError?.status) throw responseError(`扫码接口不可用（${lastError.status}）`)
  throw responseError('网关未提供兼容的扫码接口，请检查服务地址。')
}

export async function startGatewayQrLogin(
  { provider, baseUrl, token = '' } = {},
  { fetchImpl = fetch } = {},
) {
  if (!['qq', 'kugou'].includes(provider)) throw responseError('扫码登录仅支持 QQ 音乐和酷狗。', 400)
  const base = cleanUrl(baseUrl)
  const tokenValue = String(token || '').trim()
  const draft = { type: provider, baseUrl: base, token: tokenValue }
  const paths = [
    `/login/qrcode/${provider}`,
    `/login/qr/${provider}`,
    `/login/qr?provider=${encodeURIComponent(provider)}`,
    `/api/login/${provider}/qrcode`,
    `/api/login/${provider}/qr`,
    `/login/qrcode?type=${encodeURIComponent(provider)}`,
  ]
  const response = await gatewayQrRequest(draft, paths, { fetchImpl })
  const payload = await gatewayJson(response, '二维码生成失败。')
  draft.cookie = updatedCookies('', response)
  const qrCode = await qrValue(payload, draft, fetchImpl)
  if (!qrCode) throw responseError('网关没有返回二维码，请确认扫码接口格式。')
  const ttl = Number(payload?.expiresIn ?? payload?.expire ?? payload?.data?.expiresIn)
  const expiresIn = Number.isFinite(ttl) && ttl > 0 ? Math.min(600, Math.ceil(ttl)) : 180
  const id = newSession({
    ...draft,
    qrIdentifier: qrIdentifier(payload),
    qrExpiresAt: Date.now() + expiresIn * 1000,
  })
  return { loginSessionId: id, qrCode, expiresIn }
}

export async function pollGatewayQrLogin(loginSessionId, { fetchImpl = fetch } = {}) {
  const session = getSession(loginSessionId, 'pending')
  if (session.qrExpiresAt <= Date.now()) {
    sessions.delete(loginSessionId)
    return { status: 'expired' }
  }
  const query = session.qrIdentifier
    ? `?${new URLSearchParams({ identifier: session.qrIdentifier, key: session.qrIdentifier, qrsig: session.qrIdentifier, uuid: session.qrIdentifier })}`
    : ''
  const paths = [
    `/login/status${query}`,
    `/login/check${query}`,
    `/login/qr/status${query}`,
    `/login/qrcode/status${query}`,
    `/api/login/${session.type}/check${query}`,
    `/api/login/${session.type}/status${query}`,
  ]
  const response = await gatewayQrRequest(session, paths, { fetchImpl })
  const payload = await gatewayJson(response, '扫码状态读取失败。')
  if (sessions.get(loginSessionId) !== session || session.qrExpiresAt <= Date.now()) {
    sessions.delete(loginSessionId)
    return { status: 'expired' }
  }
  const status = qrStatus(payload)
  const data = payload?.data && !Array.isArray(payload.data) ? payload.data : {}
  const cookie = updatedCookies(
    session.cookie,
    response,
    payload?.cookie || payload?.cookies || data.cookie || data.cookies,
  )
  if (status === 'success') {
    const server = { type: session.type, baseUrl: session.baseUrl, authenticated: true }
    sessions.delete(loginSessionId)
    const sessionId = newSession({
      type: session.type,
      baseUrl: session.baseUrl,
      server,
      cookie,
      token: String(payload?.token || data.token || session.token || ''),
    })
    return { status, sessionId, server }
  }
  if (status === 'expired') sessions.delete(loginSessionId)
  else session.cookie = cookie
  return { status }
}

export async function searchGateway(sessionId, term, { fetchImpl = fetch } = {}) {
  const session = getSession(sessionId, 'gateway')
  const q = cleanTerm(term)
  if (q.length < 2) return { results: [] }
  const params = new URLSearchParams({ keyword: q, key: q, limit: '30' })
  const response = await fetchImpl(`${session.baseUrl}/search?${params}`, {
    headers: authHeaders(session.token, session.cookie),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  const payload = await readJson(response, '在线音源搜索失败。')
  const results = extractGatewayItems(payload).map((item, index) =>
    normalizeGatewayTrack(item, sessionId, session.type, index),
  )
  results.forEach((item) => session.tracks.set(item.providerId, item))
  return { results: results.map(({ remoteUrl, ...track }) => track) }
}

async function resolveGatewayUrl(session, record, { fetchImpl, signal }) {
  if (record.remoteUrl) return record.remoteUrl
  const key = record.providerKey || 'id'
  const query = new URLSearchParams({ [key]: record.providerId })
  const response = await fetchImpl(`${session.baseUrl}/song/url?${query}`, {
    headers: authHeaders(session.token, session.cookie),
    redirect: 'error',
    signal,
  })
  const payload = await readJson(response, '在线音源没有返回播放地址。')
  return payload?.url || payload?.data?.url || payload?.data?.playUrl || payload?.result?.url || ''
}

async function fetchMedia(session, url, headers, { fetchImpl, signal }) {
  let previous = new URL(session.baseUrl + '/')
  let auth = authHeaders(session.token, session.cookie)
  for (let redirects = 0; redirects <= 4; redirects++) {
    signal.throwIfAborted()
    const target = new URL(url, previous)
    if (
      !['http:', 'https:'].includes(target.protocol) ||
      target.username ||
      target.password ||
      (previous.protocol === 'https:' && target.protocol !== 'https:')
    )
      throw responseError('音源返回的媒体地址无效。')
    if (target.origin !== previous.origin) {
      // Navidrome puts the API key in the URL. For a gateway CDN, permanently
      // drop credentials on the first change of origin, even on a later bounce back.
      if (session.type === 'navidrome') throw responseError('封面或音频地址跨域。')
      auth = {}
    }
    const response = await fetchImpl(target.href, {
      headers: { ...auth, ...headers },
      redirect: 'manual',
      signal,
    })
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    await response.body?.cancel()
    url = response.headers.get('location')
    if (!url) break
    previous = target
  }
  throw responseError('媒体地址重定向失败。')
}

async function forwardMedia(session, req, res, { resolveUrl, fetchImpl, cover = false }) {
  if (req?.aborted || res.destroyed || res.writableEnded) return
  const controller = new AbortController()
  const { signal } = controller
  const disconnect = () => controller.abort()
  const timeout = responseError('媒体源响应超时。', 504)
  // Bound lookup, redirects and idle reads, not the total playing time.
  const startTimer = () => setTimeout(() => controller.abort(timeout), 15000).unref()
  let timer = startTimer()
  req?.once?.('aborted', disconnect)
  res.once('close', disconnect)
  res.once('error', disconnect)
  let reader
  try {
    const url = await resolveUrl({ fetchImpl, signal })
    if (!url) throw responseError('在线音源没有返回播放地址。', 404)
    const headers = {
      Accept: cover ? 'image/*' : 'audio/*,application/ogg,application/octet-stream',
      'Accept-Encoding': 'identity',
    }
    if (!cover && req.headers.range) headers.Range = req.headers.range
    const response = await fetchMedia(session, url, headers, { fetchImpl, signal })
    if (signal.aborted) {
      await response.body?.cancel()
      signal.throwIfAborted()
    }
    reader = response.body?.getReader()
    signal.addEventListener('abort', () => reader?.cancel().catch(() => {}), { once: true })
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || ''
    const supported = cover
      ? /^image\/(png|jpeg|webp|gif|avif)$/.test(type)
      : /^(audio\/[\w.+-]+|application\/(ogg|octet-stream))$/.test(type)
    if (!reader || !supported || (response.status !== 200 && (cover || response.status !== 206)))
      throw responseError('媒体源未返回可用内容。')

    let started = false
    for (;;) {
      clearTimeout(timer)
      timer = startTimer()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      if (!value.byteLength) continue
      if (!started) {
        // Some gateways label a login page or an API error as a binary file.
        const atStart = response.status === 200 || /^bytes 0-/i.test(response.headers.get('content-range'))
        if (atStart && /^\s*(<|\{|\[)/.test(Buffer.from(value.subarray(0, 64)).toString()))
          throw responseError('媒体源返回了错误页面。')
        res.status(response.status)
        res.setHeader('content-type', type)
        const encoding = response.headers.get('content-encoding')
        if (!encoding || encoding.toLowerCase() === 'identity') {
          for (const name of ['content-length', 'content-range', 'accept-ranges']) {
            const header = response.headers.get(name)
            if (header) res.setHeader(name, header)
          }
        }
        started = true
      }
      if (res.write(value) === false) {
        // A paused player may legitimately stop consuming data for a long time.
        clearTimeout(timer)
        await once(res, 'drain', { signal })
      }
    }
    if (!started) throw responseError('媒体源返回了空文件。')
    res.end()
  } catch (error) {
    if (res.destroyed || (signal.aborted && signal.reason !== timeout)) return
    // Express can only send a JSON error before the first media byte.
    if (res.headersSent) return res.destroy()
    if (signal.reason === timeout) throw timeout
    if (error?.status === 404) throw responseError('在线音源没有返回播放地址。', 404)
    throw responseError(cover ? 'Navidrome 封面读取失败。' : '在线音频读取失败。')
  } finally {
    clearTimeout(timer)
    req?.off?.('aborted', disconnect)
    res.off('close', disconnect)
    res.off('error', disconnect)
    controller.abort()
    reader?.releaseLock()
  }
}

export async function streamSource(sessionId, trackId, req, res, { fetchImpl = fetch } = {}) {
  const session = getSession(sessionId)
  const record = session.tracks.get(String(trackId))
  if (!record) throw responseError('播放地址已失效，请重新搜索。', 404)
  return forwardMedia(session, req, res, {
    fetchImpl,
    resolveUrl: (options) => {
      if (session.type !== 'navidrome') return resolveGatewayUrl(session, record, options)
      const params = navidromeParams(session.apiKey, { id: record.id })
      return `${session.baseUrl}/rest/stream.view?${params}`
    },
  })
}

export async function navidromeStream(sessionId, songId, req, res, options = {}) {
  return streamSource(sessionId, songId, req, res, options)
}

export async function navidromeCover(sessionId, coverId, res, { fetchImpl = fetch } = {}) {
  const session = getSession(sessionId, 'navidrome')
  const params = navidromeParams(session.apiKey, { size: '600', id: String(coverId) })
  return forwardMedia(session, res.req, res, {
    fetchImpl,
    cover: true,
    resolveUrl: () => `${session.baseUrl}/rest/getCoverArt.view?${params}`,
  })
}

export async function getGatewayLyrics(sessionId, trackId, { fetchImpl = fetch } = {}) {
  const session = getSession(sessionId)
  const record = session.tracks.get(String(trackId))
  if (!record) throw responseError('歌词匹配目标已失效，请重新搜索。', 404)
  if (session.type === 'navidrome') return navidromeLyrics(sessionId, record.id, { fetchImpl })
  const key = record.providerKey || 'id'
  const query = new URLSearchParams({ [key]: record.providerId })
  const response = await fetchImpl(`${session.baseUrl}/lyric?${query}`, {
    headers: authHeaders(session.token, session.cookie),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  const payload = await readJson(response, '在线歌词读取失败。')
  return {
    lrc: String(
      payload?.lrc || payload?.lyrics || payload?.lyric || payload?.data?.lyric || payload?.data?.lrc || '',
    ),
    source: session.type === 'qq' ? 'QQ 音乐网关' : '酷狗网关',
  }
}

export function sessionInfo(sessionId) {
  const session = getSession(sessionId)
  return { type: session.type, server: session.server || { type: session.type, baseUrl: session.baseUrl } }
}

export async function matchLyrics({ title, artist, album = '' } = {}, { fetchImpl = fetch } = {}) {
  const cleanTitle = String(title || '')
    .trim()
    .slice(0, 160)
  const cleanArtist = String(artist || '')
    .trim()
    .slice(0, 160)
  if (!cleanTitle || !cleanArtist) return { matched: false, candidates: [] }
  const params = new URLSearchParams({ track_name: cleanTitle, artist_name: cleanArtist })
  if (album) params.set('album_name', String(album).trim().slice(0, 160))
  const response = await fetchImpl(`${LRCLIB_URL}?${params}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'SoulStack music-player/1.0' },
  })
  if (response.status === 404) return { matched: false, candidates: [] }
  if (!response.ok) throw responseError('歌词匹配服务暂时不可用。', 502)
  const payload = await response.json()
  const lrc = String(payload?.syncedLyrics || payload?.plainLyrics || '')
  return {
    matched: Boolean(lrc),
    source: 'LRCLIB',
    lrc,
    candidates: lrc
      ? [
          {
            source: 'LRCLIB',
            confidence: 0.86,
            title: payload.trackName || cleanTitle,
            artist: payload.artistName || cleanArtist,
          },
        ]
      : [],
  }
}

export function fallbackTheme({ title = '', artist = '', category = '' } = {}) {
  const seed = `${title}|${artist}|${category}`
    .split('')
    .reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 17)
  const hue = seed % 360
  return {
    gradientA: `hsl(${hue} 72% 28%)`,
    gradientB: `hsl(${(hue + 52) % 360} 68% 12%)`,
    accent: `hsl(${(hue + 170) % 360} 86% 72%)`,
    orbMotion: ['slow-drift', 'breathing', 'orbit'][seed % 3],
    grain: seed % 2 ? 'soft' : 'clear',
    summary: '根据曲名、艺术家和分类生成的本地主题。',
  }
}
