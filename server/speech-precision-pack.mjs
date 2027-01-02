// Optional Apple Silicon pack. All inputs are pinned (including the runtime)
// and verified before unpacking. No package manager or user Python is used.
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, open, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import manifest from './speech-precision-manifest.json' with { type: 'json' }
import { check } from './db.mjs'

const exec = promisify(execFile)
const supported = process.platform === 'darwin' && process.arch === 'arm64' && parseInt(release()) >= 24
const disabled = (dir) => join(dir, '.precision-disabled')
export const precisionDir = (dir) => join(dir, manifest.version)
const exists = (path) => access(path).then(() => true, () => false)
const verified = new Map()
let progress = null
let lastError = ''
const total = [...manifest.model, ...manifest.runtime].reduce((sum, asset) => sum + asset.size, 0)
const markerName = '.verified'
const markerValue = createHash('sha256')
  .update(JSON.stringify({ version: manifest.version, model: manifest.model, required: manifest.required }))
  .digest('hex')

// The 2.46 GB model can be queried from the live caption path. Hash once per
// file identity, sharing in-flight checks without accepting incomplete files.
export async function verifiedFile(path, asset) {
  const s = await stat(path).catch(() => null)
  if (!s?.isFile() || s.size !== asset.size) return false
  const key = [s.dev, s.ino, s.mtimeMs, s.ctimeMs, s.size, asset.hash].join('/')
  if (verified.has(key)) return verified.get(key)
  if (verified.size > 96) verified.clear()
  const result = (async () => {
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(path, { highWaterMark: 1024 * 1024 })) hash.update(bytes)
    return hash.digest('hex') === asset.hash
  })().catch(() => false)
  verified.set(key, result)
  return result
}

async function complete(root) {
  if (!supported || !(await exists(root))) return false
  const marker = await readFile(join(root, markerName), 'utf8').catch(() => '')
  if (marker.trim() === markerValue) {
    const sizes = [
      ...manifest.model.map((file) => [join(root, 'model', file.file), file.size]),
      ...manifest.required.map((file) => [join(root, file.file), file.size]),
    ]
    return (await Promise.all(sizes.map(async ([path, size]) => (await stat(path).catch(() => null))?.size === size))).every(Boolean)
  }
  const checks = [
    ...manifest.model.map((file) => verifiedFile(join(root, 'model', file.file), file)),
    ...manifest.required.map((file) => verifiedFile(join(root, file.file), file)),
  ]
  return (await Promise.all(checks)).every(Boolean)
}

export async function precisionStatus(dir) {
  const installed = await complete(precisionDir(dir))
  return {
    precisionSupported: supported,
    precisionInstalled: installed,
    precision: installed && !(await exists(disabled(dir))),
    precisionProgress: progress,
    precisionError: lastError,
  }
}

export async function setPrecisionMode(dir, enabled) {
  check(typeof enabled === 'boolean' && (await complete(precisionDir(dir))), '请先安装高精度识别模型。')
  if (enabled) await rm(disabled(dir), { force: true })
  else await writeFile(disabled(dir), '', { mode: 0o600 })
}

async function download(url, dest, size, from) {
  const partial = dest + '.' + randomUUID()
  try {
    await exec('/usr/bin/curl', [
      '-q', '-fsSL', '--proto', '=https', '--proto-redir', '=https',
      '--max-filesize', String(size), '--connect-timeout', '20', '--max-time', '600', '--retry', '3',
      ...(from == null ? [] : ['--range', from + '-' + (from + size - 1)]),
      '-o', partial, url,
    ], { timeout: 1500000 })
    check((await stat(partial)).size === size, '下载不完整，重试时会继续下载。', 502)
    await rename(partial, dest)
  } finally {
    await rm(partial, { force: true })
  }
}

// Resume interrupted downloads at a 32 MiB boundary. A partial file cannot
// become executable or be selected for inference, even after a restart.
export async function weights(url, path, asset, advance, chunkMb = 32) {
  const size = chunkMb * 1024 * 1024
  const pending = [], parts = []
  for (let at = 0; at < asset.size; at += size) {
    const part = { path: path + '.part-' + at, n: Math.min(size, asset.size - at), at }
    parts.push(part)
    if ((await stat(part.path).catch(() => null))?.size === part.n) advance(part.n)
    else pending.push(part)
  }
  async function next() {
    while (pending.length) {
      const part = pending.shift()
      try {
        // Some release CDNs cache ranges under the full asset URL.
        const partUrl = asset.rangeKey ? url + '?part=' + part.at : url
        await download(partUrl, part.path, part.n, part.at)
        advance(part.n)
      } catch (e) {
        pending.length = 0
        throw e
      }
    }
  }
  const attempts = await Promise.allSettled([next(), next(), next()])
  const error = attempts.find((a) => a.status === 'rejected')
  if (error) throw error.reason
  const result = await open(path, 'w', 0o600)
  try {
    for (const p of parts) await result.write(await readFile(p.path))
  } finally {
    await result.close()
  }
  if (!(await verifiedFile(path, asset))) {
    await Promise.all(parts.map((p) => rm(p.path, {force:true})))
    check(false, '高精度模型校验失败，请重新下载。', 502)
  }
}

export async function installPrecision(dir, source) {
  check(supported, '高精度识别需要 Apple 芯片和 macOS 15 或更新版本。')
  const target = precisionDir(dir)
  if (await complete(target)) return setPrecisionMode(dir, true)
  const fs = await statfs(dir)
  check(fs.bavail * fs.bsize > (source ? 3100000000 : 5600000000), '磁盘空间不足，请预留至少 6 GB 后重试。')
  const cache = join(dir, '.' + manifest.version + '-downloads')
  const stage = await mkdtemp(join(dir, '.precision-install-'))
  let bytes = 0
  const advance = (n) => {
    bytes += n
    progress = Math.min(99, Math.floor(bytes / total * 100))
  }
  lastError = ''
  progress = 0
  try {
    if (!source) await mkdir(cache, {recursive:true, mode:0o700})
    const assets = async (file) => {
      const local = join(source || cache, file.file)
      const url = file.url || manifest.root + file.file
      if (!source && !(await verifiedFile(local, file))) {
        if (file.size > 128 * 1024 * 1024) {
          await weights(url, local, file, advance)
          return local
        }
        await download(url, local, file.size)
      }
      check(await verifiedFile(local, file), '高精度模型或运行组件校验失败。', 502)
      advance(file.size)
      return local
    }
    const lib = join(stage, 'py')
    const model = join(stage, 'model')
    await mkdir(lib)
    await mkdir(model)
    for (const file of manifest.runtime) {
      const archive = await assets(file)
      if (file.file.endsWith('.tar.gz')) {
        await exec('/usr/bin/tar', ['-xzf', archive, '-C', stage], {timeout:120000})
      } else if (file.file.endsWith('.whl')) {
        await exec('/usr/bin/unzip', ['-q', archive, '-d', lib], {timeout:120000})
      } else {
        check(false, '高精度识别运行组件格式无效。', 502)
      }
    }
    for (const file of manifest.model) {
      await copyFile(await assets(file), join(model,file.file), constants.COPYFILE_FICLONE)
    }
    check(await complete(stage), '未通过高精度识别组件完整性检查。', 502)
    await writeFile(join(stage, markerName), markerValue + '\n', { mode: 0o600 })
    if (await exists(target)) await rename(target, target + '.previous-' + Date.now())
    await rename(stage, target)
    await rm(disabled(dir), {force:true})
    if (!source) await rm(cache, {recursive:true,force:true})
  } catch (e) {
    lastError = e.status ? e.message : '未能安装高精度识别。请检查网络和磁盘空间，再继续下载。'
    check(false, lastError, e.status || 503)
  } finally {
    progress = null
    await rm(stage, {force:true,recursive:true})
  }
}
