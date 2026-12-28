// The local Mac cache is outside workspace backups. Only a remembered login
// has a stable, random device key. Never persist the grant, URL or song id here.
import { createHmac, randomBytes, subtle } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const fileName = /^[a-f0-9]{64}-[a-f0-9]{64}\.audio$/
const defaultRoot = () =>
  process.env.SOULSTACK_FOLIA_CACHE_DIR ||
  join(process.env.SOUL_HOME || join(homedir(), '.local/share/soulstack'), 'folia-cache')

// Keep disk work ordered. Signing out or clearing data must win even if a
// completed track is still being saved. An unavailable cache is just a miss.
export function playbackFiles({ root = defaultRoot, limit = 512 * 1024 * 1024, now = Date.now } = {}) {
  let pending = Promise.resolve()
  function run(task) {
    const dir = root()
    pending = pending.then(() => task(dir)).catch(() => undefined)
    return pending
  }

  async function trim(dir) {
    const files = []
    for (const name of await readdir(dir)) {
      if (!fileName.test(name)) continue
      const path = join(dir, name)
      const info = await stat(path).catch(() => null)
      if (info?.isFile()) files.push({ path, size: info.size, time: info.mtimeMs })
    }
    let size = 0
    for (const [index, file] of files.sort((a, b) => b.time - a.time).entries()) {
      size += file.size
      if (size > limit || index >= 256 || file.time < now() - 7 * 86400000)
        await rm(file.path, { force: true })
    }
  }

  // The authenticated filename binds the entry to both the login and the
  // media version. Replacing a file or a malformed header cannot yield audio.
  async function context(name, deviceKey, iv) {
    const secret = createHmac('sha256', Buffer.from(deviceKey, 'hex')).update('folia-cache-v1').digest()
    const key = await subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt'])
    return [{ name: 'AES-GCM', iv, additionalData: Buffer.from(name) }, key]
  }

  return {
    load(name, deviceKey, maxBytes) {
      return run(async (dir) => {
        const path = join(dir, name + '.audio')
        const info = await stat(path)
        try {
          if (!info.isFile() || info.size > maxBytes + 512) return
          const bytes = await readFile(path)
          const args = await context(name, deviceKey, bytes.subarray(0, 12))
          const plain = Buffer.from(await subtle.decrypt(...args, bytes.subarray(12)))
          const offset = plain.indexOf(10)
          const { type, token, until } = JSON.parse(plain.toString('utf8', 0, offset))
          if (
            until > now() &&
            offset > 0 &&
            plain.length > offset + 1 &&
            plain.length - offset - 1 <= maxBytes
          ) {
            await utimes(path, new Date(now()), new Date(now())).catch(() => {})
            return { type, token, until, bytes: plain.subarray(offset + 1) }
          }
        } catch {
          // A truncated or stale record must fall back to the authorized source.
        }
        await rm(path, { force: true })
      })
    },
    save(name, deviceKey, { type, token, until, bytes }) {
      return run(async (dir) => {
        if (bytes.length > limit || until <= now()) return
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const iv = randomBytes(12)
        const args = await context(name, deviceKey, iv)
        const header = Buffer.from(JSON.stringify({ type, token, until }) + '\n')
        const sealed = Buffer.from(await subtle.encrypt(...args, Buffer.concat([header, bytes])))
        const path = join(dir, name + '.audio')
        const tmp = path + '.tmp'
        try {
          await writeFile(tmp, Buffer.concat([iv, sealed]), { mode: 0o600, flag: 'wx' })
          await rename(tmp, path)
        } finally {
          await rm(tmp, { force: true })
        }
        await trim(dir)
      })
    },
    clear(prefix = '') {
      return run(async (dir) => {
        for (const name of await readdir(dir)) {
          if (fileName.test(name) && name.startsWith(prefix)) await rm(join(dir, name), { force: true })
        }
      })
    },
    flush: () => pending,
  }
}
