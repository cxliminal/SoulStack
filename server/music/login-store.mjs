import { check, tx } from '../db.mjs'
import { decryptSecret, encryptSecret } from '../dbstudio-crypto.mjs'

export const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000
const WINDOW_MS = 6 * 60 * 60 * 1000
const RETRY_MS = 15 * 60 * 1000
const pending = new Map()
const context = (provider, key) => 'folia-login:' + provider + ':' + key

// Use the SDK's clock rather than treating an idle tab as a logged-out user.
// Non-renewable sessions keep their *actual* expiry. The 30-day local limit
// never moves, even when QQ issues a new credential.
async function renewed(direct, account, until, validUntil, now) {
  if (!direct.refresh) return { account, validUntil, next: null }
  const signal = AbortSignal.timeout(15000)
  let stop
  try {
    const deadline = new Promise((_, reject) => {
      stop = () => reject(signal.reason)
      signal.addEventListener('abort', stop, { once: true })
    })
    const result = await Promise.race([direct.refresh(account, signal), deadline])
    if (!result?.account || !Number.isSafeInteger(result.expiresAt)) throw new Error('Invalid expiry')
    if (result.expiresAt <= now) return null
    account = result.account
    validUntil = Math.min(until, result.expiresAt)
  } catch (error) {
    // Only an explicit login rejection ends a grant before its deadline.
    // Offline, rate-limited and timed-out machines retry without losing it.
    if (error?.status === 401) return null
  } finally {
    signal.removeEventListener('abort', stop)
  }
  const next = validUntil >= until ? null : Math.max(now + RETRY_MS, (validUntil || 0) - WINDOW_MS + 1000)
  return { account, validUntil, next }
}

const date = (ms) => (ms ? new Date(ms) : null)
const time = (stamp) => (stamp ? Date.parse(stamp) : null)

export function musicLoginStore(pool, providers, onChange, clock = Date.now) {
  async function forget(key, cipher) {
    if (!key) return
    const result = await pool.query(
      'DELETE FROM music_source_logins WHERE device_key=$1 AND ($2::text IS NULL OR account_cipher=$2)',
      [key, cipher ?? null],
    )
    if (!cipher || result.rowCount) {
      pending.delete(key)
      onChange(key, null)
    }
  }

  async function save(key, previous, provider, account, active) {
    const now = clock()
    const until = now + REMEMBER_MS
    const grant = await renewed(providers[provider], account, until, null, now)
    check(grant, '登录授权已失效，请重新扫码。', 401)
    const cipher = await encryptSecret(JSON.stringify(grant.account), context(provider, key))
    await tx(pool, async (db) => {
      active()
      const installed = await db.query(`SELECT 1 FROM installed_modules WHERE "moduleId"='music-player'`)
      check(installed.rowCount, 'Folia 已卸载。', 409)
      if (previous) await db.query('DELETE FROM music_source_logins WHERE device_key=$1', [previous])
      await db.query(
        `INSERT INTO music_source_logins
           (device_key,provider,account_cipher,remember_until,provider_until,refresh_at)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [key, provider, cipher, date(until), date(grant.validUntil), date(grant.next)],
      )
      active()
    })
    if (previous) {
      pending.delete(previous)
      onChange(previous, null)
    }
    return { key, provider, until, validUntil: grant.validUntil, account: grant.account }
  }

  async function load(key) {
    const {
      rows: [row],
    } = await pool.query('SELECT * FROM music_source_logins WHERE device_key=$1', [key])
    if (!row) return null
    const { provider, account_cipher: cipher } = row
    const now = clock()
    const until = time(row.remember_until)
    const validUntil = time(row.provider_until)
    if (now >= (validUntil || until) || now >= until) return forget(key, cipher)
    const direct = providers[provider]
    if (!direct) return null
    const secret = await decryptSecret(cipher, context(provider, key))
    if (!secret.ok) return forget(key, cipher)
    const account = JSON.parse(secret.value)
    if (!row.refresh_at || time(row.refresh_at) > now) return { key, provider, until, validUntil, account }

    // Do not hold a database lock across a provider request. A sign-out or
    // account change during the request must always win.
    const grant = await renewed(direct, account, until, validUntil, now)
    if (!grant || clock() >= Math.min(until, grant.validUntil || until)) return forget(key, cipher)
    const replacement = await encryptSecret(JSON.stringify(grant.account), context(provider, key))
    const updated = await pool.query(
      `UPDATE music_source_logins SET account_cipher=$3, provider_until=$4, refresh_at=$5
       WHERE device_key=$1 AND account_cipher=$2`,
      [key, cipher, replacement, date(grant.validUntil), date(grant.next)],
    )
    if (!updated.rowCount) return null
    const login = { key, provider, until, validUntil: grant.validUntil, account: grant.account }
    onChange(key, login)
    return login
  }

  // A restore, a foreground request and the service worker may meet at the
  // same deadline. Rotate once and give every caller the same result.
  function read(key) {
    if (pending.has(key)) return pending.get(key)
    const request = load(key)
      .then((result) => (pending.get(key) === request ? result : null))
      .finally(() => {
        if (pending.get(key) === request) pending.delete(key)
      })
    pending.set(key, request)
    return request
  }

  async function maintain() {
    const { rows } = await pool.query(
      `SELECT device_key FROM music_source_logins
       WHERE remember_until <= $1 OR provider_until <= $1 OR refresh_at <= $1
       ORDER BY refresh_at NULLS FIRST LIMIT 12`,
      [new Date(clock())],
    )
    await Promise.all(rows.map((row) => read(row.device_key)))
  }
  return { save, read, forget, maintain }
}
