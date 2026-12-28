import { createHash, randomBytes } from 'node:crypto'
import { check } from '../db.mjs'
import { playbackCache } from './playback-cache.mjs'
import { MOBILE_HEADER } from '../mobile-access.mjs'
import { musicLoginStore, REMEMBER_MS } from './login-store.mjs'

const sources = ['qq', 'kugou']
const cookieName = (provider) => 'soul_folia_' + provider
const path = '/api/music/source'
const cookieOptions = { path, httpOnly: true, sameSite: 'strict' }

// An opaque cookie proves this is the same browser profile. A new phone
// pairing must authorize again even if the browser kept its old cookies.
function deviceKey(req, provider, raw) {
  if (!sources.includes(provider)) return null
  const prefix = cookieName(provider) + '='
  raw ??= req.headers.cookie
    ?.split(/;\s*/)
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length)
  if (!raw || !/^[a-f0-9]{64}$/.test(raw)) return null
  const scope = req.soulstackMobile ? 'paired:' + req.get(MOBILE_HEADER) : 'local'
  return createHash('sha256').update([provider, scope, raw].join('\0')).digest('hex')
}

function metadata(session) {
  return session.deviceKey ? { rememberUntil: session.rememberUntil, validUntil: session.validUntil } : {}
}

export function rememberedSources(pool, providers, { sessions, getSession, newSession, removeSession }) {
  function attach(session, login) {
    session.account = login.account
    session.deviceKey = login.key
    session.rememberUntil = login.until
    session.validUntil = login.validUntil
    session.revoke = () => store.forget(login.key)
  }
  function changed(key, login) {
    if (!login) void playbackCache.clear(key, true)
    for (const [id, session] of sessions) {
      if (session.deviceKey !== key) continue
      if (login) attach(session, login)
      else removeSession(id)
    }
  }
  const store = musicLoginStore(pool, providers, changed)

  function authorize(req, id) {
    const session = sessions.get(id)
    if (session?.deviceKey)
      check(session.deviceKey === deviceKey(req, session.type), '请在当前设备扫码登录。', 401)
  }

  async function finish(req, res, result) {
    const id = result.sessionId
    const session = sessions.get(id)
    if (!session || !sources.includes(session.type)) return result
    const type = session.type
    const previous = deviceKey(req, type)
    const name = cookieName(type)
    // API keys, custom gateways and scans on a shared computer are temporary.
    // Retire the previous remembered login only after a successful switch.
    if (!session.direct || req.body?.remember !== true) {
      if (previous) {
        await store.forget(previous)
        res.clearCookie(name, cookieOptions)
      }
      return result
    }
    const raw = randomBytes(32).toString('hex')
    const key = deviceKey(req, type, raw)
    const active = () => check(sessions.get(id) === session && !res.destroyed, '本次登录已取消。', 409)
    try {
      const login = await store.save(key, previous, type, session.account, active)
      if (res.destroyed || sessions.get(id) !== session) {
        await store.forget(key)
        active()
      }
      attach(session, login)
      res.cookie(name, raw, { ...cookieOptions, maxAge: REMEMBER_MS })
      return { ...result, ...metadata(session) }
    } catch (error) {
      removeSession(id)
      if ([401, 409].includes(error.status)) throw error
      check(false, '无法在这台设备保存登录，请重试或关闭「保持登录」。', 503)
    }
  }

  async function restore(req) {
    const connections = {}
    for (const type of [...sources, 'navidrome']) {
      const key = deviceKey(req, type)
      let id = req.body?.sessions?.[type]
      let current
      if (id) {
        try {
          // A heartbeat for a remembered service must not keep another
          // platform's temporary or gateway login alive.
          const touch = Boolean(key && sessions.get(id)?.deviceKey === key)
          current = getSession(id, 'connected', touch)
        } catch {
          // The tab may have survived a service restart.
        }
      }
      if (current?.type === type && !current.deviceKey && !key) {
        connections[type] = { sessionId: id }
        continue
      }
      if (!key) continue
      const login = await store.read(key)
      if (!login || login.provider !== type) {
        changed(key, null)
        continue
      }
      if (current?.deviceKey !== key) {
        // Give a new tab its own media and playlist cursors. An ordinary
        // reload with the same live handle keeps its existing index.
        const direct = providers[type]
        const baseUrl = direct.baseUrl
        const server = { type, baseUrl, authenticated: true }
        id = newSession({ type, baseUrl, direct, server, account: login.account })
        current = sessions.get(id)
      }
      attach(current, login)
      connections[type] = { sessionId: id, ...metadata(current) }
    }
    return { connections }
  }

  async function disconnect(req, res) {
    const { sessionId, provider } = req.body || {}
    const entry = sessions.get(sessionId)
    if (entry?.qrExpiresAt) return
    const type = entry?.type || provider
    const key = deviceKey(req, type)
    if (key && (entry?.deviceKey === key || (!entry && provider === type))) {
      // A late request from an obsolete tab must not sign out a new login.
      if (!entry)
        check(
          ![...sessions.values()].some((session) => session.deviceKey === key),
          '登录已变更，请刷新后重试。',
          409,
        )
      await store.forget(key)
      res.clearCookie(cookieName(type), cookieOptions)
    }
    removeSession(sessionId)
  }

  return { finish, restore, disconnect, authorize, maintain: store.maintain }
}
