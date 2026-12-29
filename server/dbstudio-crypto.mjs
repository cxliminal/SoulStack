import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmod, link, mkdir, open, readFile, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

let cached = null

export function keyFilePath() {
  if (process.env.SOULSTACK_DBSTUDIO_KEY_FILE) return process.env.SOULSTACK_DBSTUDIO_KEY_FILE
  const home = process.env.SOUL_HOME || join(homedir(), '.local', 'share', 'soulstack')
  return join(home, '.dbstudio-master.key')
}

export function resetKeyCache() {
  cached = null
}

function loadOrCreateMasterKey() {
  const file = keyFilePath()
  if (cached?.file !== file) {
    // Batch imports start several writes together. Share initialization too.
    const ready = loadKey(file).catch((error) => {
      if (cached?.ready === ready) resetKeyCache()
      throw error
    })
    cached = { file, ready }
  }
  return cached.ready
}

async function loadKey(file) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  let raw
  try {
    raw = await readFile(file)
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    // Publish the complete file without replacing a concurrent writer's file.
    // All readers, including the losing writer, use the same validation below.
    const staged = join(dirname(file), '.dbstudio-' + randomUUID())
    const handle = await open(staged, 'wx', 0o600)
    try {
      await handle.writeFile(randomBytes(32))
      await handle.sync()
      await link(staged, file).catch((error) => {
        if (error.code !== 'EEXIST') throw error
      })
    } finally {
      await handle.close().catch(() => {})
      await unlink(staged)
    }
    raw = await readFile(file)
  }
  let key = raw
  if (raw.length !== 32) {
    const hex = raw.toString('utf8').trim()
    if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('Invalid dbstudio master key length')
    key = Buffer.from(hex, 'hex')
  }
  const st = await stat(file)
  if ((st.mode & 0o077) !== 0) await chmod(file, 0o600).catch(() => {})
  const keyId = createHash('sha256').update(key).digest('hex').slice(0, 16)
  return { key, keyId }
}

export async function encryptSecret(plaintext, connectionId) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return null
  const { key, keyId } = await loadOrCreateMasterKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(`soulstack-dbstudio-v1:${connectionId}`, 'utf8'))
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return JSON.stringify({
    v: 1,
    keyId,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  })
}

export async function decryptSecret(ciphertextJson, connectionId) {
  if (!ciphertextJson) return { ok: true, value: '' }
  let parsed
  try {
    parsed = JSON.parse(ciphertextJson)
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  if (!parsed || parsed.v !== 1 || !parsed.iv || !parsed.tag || !parsed.data) {
    return { ok: false, reason: 'invalid' }
  }
  const { key, keyId } = await loadOrCreateMasterKey()
  if (parsed.keyId && parsed.keyId !== keyId) {
    return { ok: false, reason: 'needs_reauth' }
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'base64'))
    decipher.setAAD(Buffer.from(`soulstack-dbstudio-v1:${connectionId}`, 'utf8'))
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'))
    const decrypted = Buffer.concat([decipher.update(Buffer.from(parsed.data, 'base64')), decipher.final()])
    return { ok: true, value: decrypted.toString('utf8') }
  } catch {
    return { ok: false, reason: 'needs_reauth' }
  }
}

export async function inspectSecretStatus(ciphertextJson) {
  if (!ciphertextJson) return 'none'
  try {
    const parsed = JSON.parse(ciphertextJson)
    if (!parsed || parsed.v !== 1) return 'needs_reauth'
    const { keyId } = await loadOrCreateMasterKey()
    if (parsed.keyId && parsed.keyId !== keyId) return 'needs_reauth'
    return 'ok'
  } catch {
    return 'needs_reauth'
  }
}
