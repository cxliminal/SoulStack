// Only the two MIT-licensed analysis assets in Folia v0.8.6's
// shared/modelManifest.json. No user-provided paths, addresses or headers.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { check } from '../db.mjs'

const exec = promisify(execFile)
const origin = 'https://github.com/chthollyphile/folia-major/releases/download/models-v1/'
const models = {
  beat_this: {
    bytes: 41102271,
    sha256: '6365ae5ba2e42922772da01fbfd0bde8dd20b7362a679018e78a5f251fe8a967',
  },
  htdemucs: {
    bytes: 91838176,
    sha256: '27d5331a74a4e23b18172b3d59d0378e698fd79bc0d0fed3316da77e3a37d8d1',
  },
}
const pending = new Map()

async function verified(path, model) {
  const stat = await lstat(path).catch(() => null)
  if (!stat?.isFile() || stat.size !== model.bytes) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex') === model.sha256
}

async function obtain(directory, filename, model) {
  const path = join(directory, filename)
  if (await verified(path, model)) return path
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const tmp = await mkdtemp(join(directory, 'install-'))
  const download = join(tmp, filename)
  try {
    // Retry in the same private directory. Only a validated complete file
    // can leave it. If a server declines Range, retry from the beginning.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await exec(
          process.platform === 'win32' ? 'curl.exe' : '/usr/bin/curl',
          [
            '-q',
            '--proto',
            '=https',
            '--proto-redir',
            '=https',
            '-fsSL',
            '--max-redirs',
            '4',
            '--max-filesize',
            String(model.bytes),
            '--connect-timeout',
            '20',
            '--max-time',
            '900',
            '--speed-limit',
            '1024',
            '--speed-time',
            '45',
            '--continue-at',
            '-',
            origin + filename,
            '-o',
            download,
          ],
          { timeout: 920000 },
        )
        break
      } catch (error) {
        if (attempt === 2 || ![18, 28, 33, 52, 55, 56, 92].includes(error.code)) throw error
        if (error.code === 33) await rm(download, { force: true })
      }
    }
    check(await verified(download, model), '动感模型校验失败。', 502)
    await rename(download, path)
    return path
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

// A paired client can ask for a named model, never upload an audio file.
// Multiple windows share one download. Publish only complete, verified bytes.
export async function foliaModel(name) {
  check(Object.hasOwn(models, name), '未知的动感模型。', 404)
  const directory = join(process.env.SOUL_HOME || join(homedir(), '.local/share/soulstack'), 'folia-models')
  const filename = name + '-wgsl.bin'
  const path = join(directory, filename)
  if (!pending.has(path)) {
    pending.set(
      path,
      obtain(directory, filename, models[name])
        .catch(() => check(false, '动感模型未能就绪，请检查网络或可用空间。', 503))
        .finally(() => pending.delete(path)),
    )
  }
  return pending.get(path)
}
