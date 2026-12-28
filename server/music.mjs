import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { playbackCache, sendCachedTrack } from './music/playback-cache.mjs'
import { createQQProvider } from './music/qq.mjs'
import { qqLibrary } from './music/qq-library.mjs'
import { rememberedSources } from './music/remember.mjs'
import { createKugouProvider } from './music/kugou.mjs'

const SEARCH_URL = 'https://itunes.apple.com/search'
const SESSION_TTL = 30 * 60 * 1000
const sessions = new Map()
const builtinProviders = { qq: createQQProvider(), kugou: createKugouProvider() }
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

function removeSession(id) {
  const entry = sessions.get(id)
  if (!entry) return
  sessions.delete(id)
  if (!entry.deviceKey && !entry.qrExpiresAt) void playbackCache.clear(id)
  clearTimeout(entry.timer)
  entry.challenge?.close?.()
}

export function cancelQrLogin(loginSessionId) {
  if (sessions.get(loginSessionId)?.qrExpiresAt) removeSession(loginSessionId)
}

export function disconnectSource(sessionId) {
  if (!sessions.get(sessionId)?.qrExpiresAt) removeSession(sessionId)
}

export function closeMusicSessions(revokedDevices = []) {
  for (const id of sessions.keys()) removeSession(id)
  // The desktop and tests can run separate databases on the same machine.
  // Only clear files belonging to the grants removed from this workspace.
  for (const key of revokedDevices) void playbackCache.clear(key, true)
  return playbackCache.clear()
}

export function musicDevices(pool, providers = builtinProviders) {
  return rememberedSources(pool, providers, { sessions, getSession, newSession, removeSession })
}

function newSession(value) {
  const id = randomUUID()
  const ttl = value.qrExpiresAt ? value.qrExpiresAt - Date.now() : SESSION_TTL
  const timer = setTimeout(() => removeSession(id), ttl).unref()
  sessions.set(id, { ...value, timer, touchedAt: Date.now(), tracks: new Map() })
  return id
}

function getSession(id, kind = 'connected', touch = true) {
  const session = sessions.get(id)
  if (
    !session ||
    Date.now() - session.touchedAt > SESSION_TTL ||
    (session.deviceKey && Date.now() >= (session.validUntil || session.rememberUntil))
  ) {
    removeSession(id)
    throw Object.assign(new Error('音源连接已过期，请重新连接。'), { status: 401 })
  }
  if (
    Boolean(session.qrExpiresAt) !== (kind === 'pending') ||
    (kind === 'gateway' && session.type === 'navidrome') ||
    (kind === 'navidrome' && session.type !== 'navidrome')
  ) {
    throw responseError('请先连接当前音源。', 401)
  }
  if (touch) {
    session.touchedAt = Date.now()
    if (!session.qrExpiresAt) session.timer.refresh()
  }
  return session
}

function responseError(message, status = 502) {
  return Object.assign(new Error(message), { status })
}

// SDK errors may include a signed URL or an account token. Only expose
// messages owned by SoulStack. Bound the wait even for SDKs without abort.
async function providerCall(run, message, { signal, timeout = 15000 } = {}) {
  const deadline = AbortSignal.timeout(timeout)
  const stop = signal ? AbortSignal.any([deadline, signal]) : deadline
  stop.throwIfAborted()
  let abort
  const stopped = new Promise((_, reject) => {
    abort = () => reject(stop.reason)
    stop.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([run(stop), stopped])
  } catch (error) {
    if (error?.status === 401) throw responseError('登录已失效，请重新扫码。', 401)
    if (error?.status === 429) throw responseError('音源请求过于频繁，请稍后重试。', 429)
    if (deadline.aborted || error?.status === 504) throw responseError('音源响应超时，请稍后重试。', 504)
    throw responseError(message)
  } finally {
    stop.removeEventListener('abort', abort)
  }
}

// Never treat a media CDN's error, a temporary outage or an old credential
// superseded during rotation as a reason to forget a valid device login.
async function signedCall(session, run, message, options) {
  const account = session.account
  try {
    return await providerCall(run, message, options)
  } catch (error) {
    if (error.status === 401 && session.revoke && session.account === account) await session.revoke()
    throw error
  }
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
    removeSession(id)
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
  { fetchImpl = fetch, musicProviders = builtinProviders, signal } = {},
) {
  if (!['qq', 'kugou'].includes(provider)) throw responseError('扫码登录仅支持 QQ 音乐和酷狗。', 400)
  const tokenValue = String(token || '').trim()
  if (!String(baseUrl || '').trim()) {
    if (tokenValue) throw responseError('使用网关令牌时需填写服务地址。', 400)
    const direct = musicProviders[provider]
    const challenge = await providerCall(
      (stop) => direct.start(stop),
      direct.name + '二维码获取失败，请检查网络后重试。',
      { signal, timeout: 30000 },
    )
    const qrCode = challenge.qrCode
    if (
      signal?.aborted ||
      typeof qrCode !== 'string' ||
      qrCode.length > MAX_QR_BYTES * 1.4 ||
      !/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/i.test(qrCode)
    ) {
      challenge.close?.()
      throw responseError('音源未返回有效的二维码，请重试。')
    }
    const expiresIn = Math.min(180, Math.max(1, Number(challenge.expiresIn) || 180))
    const loginSessionId = newSession({
      type: provider,
      baseUrl: direct.baseUrl,
      direct,
      challenge,
      qrExpiresAt: Date.now() + expiresIn * 1000,
    })
    return { loginSessionId, qrCode, expiresIn }
  }
  const base = cleanUrl(baseUrl)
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
    removeSession(loginSessionId)
    return { status: 'expired' }
  }
  if (session.direct) {
    if (session.polling) return { status: 'pending' }
    session.polling = true
    try {
      const { status, account } = await providerCall(
        () => session.challenge.poll(),
        '无法读取扫码状态，请刷新二维码。',
        { timeout: 30000 },
      )
      if (sessions.get(loginSessionId) !== session || session.qrExpiresAt <= Date.now()) {
        removeSession(loginSessionId)
        return { status: 'expired' }
      }
      if (status === 'pending' || status === 'scanned') return { status }
      removeSession(loginSessionId)
      if (status === 'expired') return { status }
      if (status === 'device-limit') throw responseError('QQ 音乐登录设备已达上限，请在手机上管理登录设备。')
      if (status !== 'success' || !account) throw responseError('登录未完成，请刷新二维码重试。')
      const { type, baseUrl, direct } = session
      const server = { type, baseUrl, authenticated: true }
      const sessionId = newSession({ type, baseUrl, direct, account, server })
      return { status, sessionId, server }
    } catch (error) {
      removeSession(loginSessionId)
      throw error
    } finally {
      session.polling = false
    }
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
    removeSession(loginSessionId)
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
    removeSession(loginSessionId)
    const sessionId = newSession({
      type: session.type,
      baseUrl: session.baseUrl,
      server,
      cookie,
      token: String(payload?.token || data.token || session.token || ''),
    })
    return { status, sessionId, server }
  }
  if (status === 'expired') removeSession(loginSessionId)
  else session.cookie = cookie
  return { status }
}

function directTracks(sessionId, session, songs) {
  const { type, direct } = session
  const results = []
  const seen = new Set()
  for (const song of songs) {
    const id = String(song.id || '')
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || seen.has(id)) continue
    seen.add(id)
    session.tracks.set(id, song)
    results.push({
      // Favorites persist this id. A session id only belongs in the
      // tab-scoped stream and cover addresses, never the persistent key.
      id: type + '-' + id,
      providerId: id,
      title: String(song.title || '未命名曲目').slice(0, 160),
      artist: String(song.artist || '未知艺术家').slice(0, 160),
      album: String(song.album || direct.name).slice(0, 160),
      category: direct.name,
      description: direct.name,
      source: direct.name,
      kind: 'music',
      artworkUrl: song.artworkUrl ? '/api/music/source/cover/' + sessionId + '/' + id : '',
      src: '/api/music/source/stream/' + sessionId + '/' + id,
    })
  }
  return results
}

export async function musicLibrary(pool, action, input, signal) {
  const { sessionId } = input
  const session = getSession(sessionId, 'gateway')
  function active() {
    signal?.throwIfAborted()
    if (sessions.get(sessionId) !== session) throw responseError('音源已断开，请重新扫码。', 401)
  }
  return qqLibrary(pool, action, input, {
    session,
    active,
    call: async (run, message) => {
      active()
      const data = await signedCall(session, run, message, { signal, timeout: 30000 })
      active()
      return data
    },
    presentTracks: (songs) => directTracks(sessionId, session, songs),
  })
}

export async function searchGateway(sessionId, term, { fetchImpl = fetch } = {}) {
  const session = getSession(sessionId, 'gateway')
  const q = cleanTerm(term)
  if (q.length < 2) return { results: [] }
  if (session.direct) {
    const { direct, account } = session
    const songs = await signedCall(
      session,
      () => direct.search(account, q),
      direct.name + '搜索失败，请稍后再试。',
    )
    return { results: directTracks(sessionId, session, songs.slice(0, 30)) }
  }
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
  return { results: results.map(({ remoteUrl: _remoteUrl, ...track }) => track) }
}

// A single play in WebKit may issue several successive Range requests.
// Keep the selected file stable for those reads. Never persist its signed
// URL or return it to the page. A new click uses a fresh attempt identifier.
function qqPlayback(session, trackId, play, create = false) {
  if (session.type !== 'qq' || !session.direct || typeof play !== 'string' || !/^[\w-]{1,64}$/.test(play))
    return
  const recent = (session.playbacks ??= new Map())
  const key = trackId + ':' + play
  const previous = recent.get(key)
  if (previous && previous.until > Date.now()) return previous
  if (!create) return
  if (recent.size >= 8) recent.delete(recent.keys().next().value)
  const attempt = { until: Date.now() + 120000 }
  recent.set(key, attempt)
  return attempt
}

// The native media element exposes neither HTTP errors nor response headers.
// Report only the result of an actual stream request, without another lookup.
export function sourcePlaybackInfo(sessionId, trackId, play) {
  const session = getSession(sessionId, 'gateway')
  if (typeof trackId !== 'string' || !session.tracks.has(trackId)) return {}
  const attempt = qqPlayback(session, trackId, play)
  if (attempt?.reason) return { reason: attempt.reason }
  if (attempt?.cached) return { preview: false, cached: true }
  if (attempt?.url) return { preview: attempt.preview }
  return {}
}

async function resolveGatewayUrl(session, record, { fetchImpl, signal }, attempt) {
  if (session.direct) {
    if (attempt?.url) return attempt.url
    const result = await signedCall(
      session,
      (stop) => session.direct.resolve(session.account, record, stop),
      '暂时无法获取播放地址，请稍后重试。',
      { signal },
    )
    signal.throwIfAborted()
    const source = typeof result === 'string' ? result : result?.url
    const url = source ? String(source).replace(/^http:/i, 'https:') : ''
    if (attempt) {
      attempt.url = url
      attempt.preview = result?.preview === true
      if (!url)
        attempt.reason = ['membership', 'region', 'removed'].includes(result?.reason)
          ? result.reason
          : 'unavailable'
    }
    return url
  }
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

function allowedMediaHost(type, host, cover) {
  if (type === 'qq')
    return cover
      ? ['y.gtimg.cn', 'y.qq.com', 'p.qpic.cn', 'qpic.y.qq.com'].includes(host)
      : host.endsWith('.qq.com')
  return host.endsWith(cover ? '.kgimg.com' : '.kugou.com')
}

async function fetchMedia(session, url, headers, { fetchImpl, signal, cover }) {
  let previous = new URL(session.baseUrl + '/')
  let auth = session.direct ? {} : authHeaders(session.token, session.cookie)
  for (let redirects = 0; redirects <= 4; redirects++) {
    signal.throwIfAborted()
    const target = new URL(url, previous)
    if (
      (session.direct && (target.port || !allowedMediaHost(session.type, target.hostname, cover))) ||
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

async function forwardMedia(session, req, res, { resolveUrl, fetchImpl, cover = false, cache, attempt }) {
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
  let recording
  try {
    const lookup = !attempt?.preview && cache?.read()
    if (lookup) {
      const saved = await lookup
      signal.throwIfAborted()
      if (saved) {
        // Seeking in a just-downloaded track is still the original play.
        attempt.cached = !attempt.url
        attempt.preview = false
        delete attempt.reason
        return sendCachedTrack(saved, req, res)
      }
    }
    const url = await resolveUrl({ fetchImpl, signal })
    if (!url) throw responseError('在线音源没有返回播放地址。', 404)
    const headers = {
      Accept: cover ? 'image/*' : 'audio/*,application/ogg,application/octet-stream',
      'Accept-Encoding': 'identity',
    }
    if (!cover && req.headers.range) headers.Range = req.headers.range
    const response = await fetchMedia(session, url, headers, { fetchImpl, signal, cover })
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
        if (!attempt?.preview) recording = cache?.capture(response, response.url || url, type)
        if (req.soulstackMobile && recording?.token) res.setHeader('x-folia-replay', recording.token)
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
      recording?.append(value)
      if (res.write(value) === false) {
        // A paused player may legitimately stop consuming data for a long time.
        clearTimeout(timer)
        await once(res, 'drain', { signal })
      }
    }
    if (!started) throw responseError('媒体源返回了空文件。')
    recording?.finish()
    res.end()
  } catch (error) {
    if (res.destroyed || (signal.aborted && signal.reason !== timeout)) return
    // Express can only send a JSON error before the first media byte.
    if (res.headersSent) return res.destroy()
    if (signal.reason === timeout) throw timeout
    if (error?.status === 401) throw responseError('登录已失效，请重新扫码。', 401)
    if (error?.status === 429) throw responseError('音源请求过于频繁，请稍后重试。', 429)
    if (error?.status === 504) throw timeout
    if (error?.status === 404) throw responseError('在线音源没有返回播放地址。', 404)
    throw responseError(cover ? '音源封面读取失败。' : '在线音频读取失败。')
  } finally {
    clearTimeout(timer)
    recording?.cancel()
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
  const attempt = qqPlayback(session, trackId, req.query?.play, true) ?? {}
  const active = () =>
    sessions.get(sessionId) === session &&
    (!session.deviceKey || Date.now() < (session.validUntil || session.rememberUntil))
  const slot = playbackCache.track(
    session.deviceKey || sessionId,
    [session.type, String(trackId), record.mediaId, record.audioId, record.albumId, record.remoteUrl],
    session.deviceKey,
    active,
  )
  try {
    return await forwardMedia(session, req, res, {
      fetchImpl,
      cache: slot,
      attempt,
      resolveUrl: (options) => {
        if (!active()) throw responseError('音源已断开，请重新连接。', 401)
        if (session.type !== 'navidrome') return resolveGatewayUrl(session, record, options, attempt)
        const params = navidromeParams(session.apiKey, { id: record.id })
        return `${session.baseUrl}/rest/stream.view?${params}`
      },
    })
  } catch (error) {
    const reasons = { 401: 'expired', 429: 'busy', 504: 'timeout' }
    attempt.reason ??= reasons[error.status] || 'network'
    throw error
  }
}

export async function navidromeStream(sessionId, songId, req, res, options = {}) {
  return streamSource(sessionId, songId, req, res, options)
}

export async function sourceCover(sessionId, trackId, res, { fetchImpl = fetch, playlist = false } = {}) {
  const session = getSession(sessionId, 'gateway')
  const record = (playlist ? session.playlists : session.tracks)?.get(String(trackId))
  if (!session.direct || !record?.artworkUrl) throw responseError('未找到歌曲封面。', 404)
  return forwardMedia(session, res.req, res, {
    fetchImpl,
    cover: true,
    resolveUrl: () => record.artworkUrl,
  })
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

// Read only text fields. A gateway may return either a string or a nested
// { lyric } track, alongside a separate synchronized translation.
function lyricTracks(payload, source) {
  const text = (field) => {
    const value = typeof field === 'object' ? field?.lyric : field
    return typeof value === 'string' ? value : ''
  }
  const data = payload?.data || payload
  const timed = [data?.yrc, data?.qrc, data?.krc, data?.enhancedLrc]
    .map(text)
    .find((value) => /^\[(?:\d+,\d+|\d{1,3}:\d{2}[.:]\d+)\]/m.test(value))
  const lrc =
    timed || [payload, payload?.lrc, payload?.lyrics, data?.lyric, data?.lrc].map(text).find(Boolean) || ''
  const translation = [data?.trans, data?.tlyric, data?.translation, payload?.translation]
    .map(text)
    .find(Boolean)
  return { lrc, source, ...(translation && { translation }) }
}

export async function getGatewayLyrics(sessionId, trackId, { fetchImpl = fetch } = {}) {
  const session = getSession(sessionId)
  const record = session.tracks.get(String(trackId))
  if (!record) throw responseError('歌词匹配目标已失效，请重新搜索。', 404)
  if (session.type === 'navidrome') return navidromeLyrics(sessionId, record.id, { fetchImpl })
  if (session.direct) {
    const payload = await signedCall(
      session,
      (signal) => session.direct.lyrics(session.account, record, fetchImpl, signal),
      '未能获取这首歌的歌词。',
    )
    return lyricTracks(payload, session.direct.name)
  }
  const key = record.providerKey || 'id'
  const query = new URLSearchParams({ [key]: record.providerId })
  const response = await fetchImpl(`${session.baseUrl}/lyric?${query}`, {
    headers: authHeaders(session.token, session.cookie),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  const payload = await readJson(response, '在线歌词读取失败。')
  return lyricTracks(payload, session.type === 'qq' ? 'QQ 音乐网关' : '酷狗网关')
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
