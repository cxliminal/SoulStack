import { constants } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, rename, rm, statfs, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { check } from './db.mjs'
import { verifiedFile, weights } from './speech-precision-pack.mjs'
import { fireRedFolder } from './meeting-mandarin.mjs'

const exec = promisify(execFile)
const folder = 'sherpa-onnx-fire-red-asr2-zh_en-int8-2026-02-26'
const url = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/' + folder + '.tar.bz2'
const archive = {
  size: 838589068,
  hash: '43015b3f1643a5688b4821e8ed323473d38b798c4ec291471fe00df1bcfc4f1c',
  rangeKey: true,
}
const assets = {
  'encoder.int8.onnx': {
    size: 817286833,
    hash: '54048d66b6e8f3c80ea7ce95efe794587b0fd81d7271651d0decd3803852ae82',
  },
  'decoder.int8.onnx': {
    size: 417291928,
    hash: 'b840ce7196ae4a14d05ae84bbf56082b6b61ccec5610fda907dddbcea37354ff',
  },
  'tokens.txt': {
    size: 79172,
    hash: '1bc613de2112d257e61a349c3e72d1b1a9cf19c33d3ca954197ad2171e5ea07b',
  },
}
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  )
const disabled = (dir) => join(dir, '.fire-red-disabled')
let progress = null
let lastError = ''

async function complete(root) {
  for (const [name, asset] of Object.entries(assets))
    if (!(await verifiedFile(join(root, name), asset))) return false
  return true
}

export async function fireRedStatus(dir) {
  const installed = await complete(join(dir, fireRedFolder))
  return {
    fireRedInstalled: installed,
    fireRed: installed && !(await exists(disabled(dir))),
    fireRedProgress: progress,
    fireRedError: lastError,
  }
}

export async function setFireRedMode(dir, enabled) {
  check(typeof enabled === 'boolean' && (await complete(join(dir, fireRedFolder))), '请先安装中文会议模型。')
  if (enabled) await rm(disabled(dir), { force: true })
  else await writeFile(disabled(dir), '', { mode: 0o600 })
}

// Only the explicit install action downloads the pinned public model.
// The recognizer and the status endpoint have no download path.
export async function installFireRed(dir, source) {
  const target = join(dir, fireRedFolder)
  if (await complete(target)) return setFireRedMode(dir, true)
  const disk = await statfs(dir)
  check(disk.bavail * disk.bsize > (source ? 1300000000 : 3100000000), '磁盘空间不足，请预留 3.1 GB 后重试。')
  const cache = join(dir, '.' + fireRedFolder + '-downloads')
  const stage = await mkdtemp(join(dir, '.fire-red-install-'))
  lastError = ''
  progress = 0
  let bytes = 0
  try {
    const names = Object.keys(assets)
    if (source) {
      for (const name of names) {
        check(await verifiedFile(join(source, name), assets[name]), '中文会议模型校验失败。')
        await copyFile(join(source, name), join(stage, name), constants.COPYFILE_FICLONE)
      }
    } else {
      await mkdir(cache, { recursive: true, mode: 0o700 })
      const path = join(cache, 'model.tar.bz2')
      if (!(await verifiedFile(path, archive))) {
        await weights(
          url,
          path,
          archive,
          (n) => {
            bytes += n
            progress = Math.min(95, Math.floor((95 * bytes) / archive.size))
          },
          8,
        )
      }
      progress = 96
      await exec(
        '/usr/bin/tar',
        ['-xf', path, '-C', stage, '--strip-components', '1', ...names.map((n) => folder + '/' + n)],
        { timeout: 300000 },
      )
    }
    progress = 99
    check(await complete(stage), '中文会议模型校验失败，未启用。', 502)
    const previous = target + '.previous-' + Date.now()
    const replaced = await exists(target)
    if (replaced) await rename(target, previous)
    try {
      await rename(stage, target)
    } catch (error) {
      if (replaced) await rename(previous, target)
      throw error
    }
    await rm(disabled(dir), { force: true })
    if (!source) await rm(cache, { force: true, recursive: true })
  } catch (e) {
    lastError = e.status ? e.message : '中文会议模型安装失败，请检查空间和网络后重试。'
    check(false, lastError, e.status || 503)
  } finally {
    progress = null
    await rm(stage, { force: true, recursive: true })
  }
}
