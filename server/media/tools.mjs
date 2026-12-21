import { access, mkdir, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { check } from '../db.mjs'

const run = promisify(execFile)
export const pythonPackages = ['yt-dlp[default]==2026.12.12', 'gallery-dl==1.32.22', 'PySocks==1.7.1']
const home = () => process.env.SOUL_HOME || join(homedir(), '.local', 'share', 'soulstack')
export const archiveRoot = () => join(home(), 'media-archives')
export const outputRoot = () =>
  resolve(process.env.SOULSTACK_MEDIA_DIR || join(homedir(), 'Downloads', 'SoulStack'))
export const runtimeRoot = () => join(home(), 'media-tools')
const paths = () => [
  join(runtimeRoot(), 'bin'),
  join(homedir(), '.local/bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  ...(process.env.PATH || '').split(delimiter).filter((p) => p.startsWith('/')),
  '/usr/bin',
]

async function executable(file) {
  try {
    await access(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function mediaTools() {
  const python = process.env.SOULSTACK_MEDIA_PYTHON || join(runtimeRoot(), 'venv', 'bin', 'python3')
  let ffmpegDir
  for (const dir of new Set([process.env.SOULSTACK_FFMPEG_DIR, ...paths()].filter(Boolean))) {
    if ((await executable(join(dir, 'ffmpeg'))) && (await executable(join(dir, 'ffprobe')))) {
      ffmpegDir = await realpath(dir)
      break
    }
  }
  return { python, ffmpegDir }
}

export function childEnv(tools, temp) {
  // Keep model tokens, database variables and credentials out of downloader processes.
  return {
    HOME: homedir(),
    TMPDIR: temp,
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    PATH: [tools.ffmpegDir, dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin']
      .filter(Boolean)
      .join(delimiter),
    YTDLP_NO_PLUGINS: '1',
  }
}

let cached
export async function inspectTools(refresh = false) {
  const tools = await mediaTools()
  const key = JSON.stringify(tools)
  if (!refresh && cached?.key === key && Date.now() - cached.time < 60000) return cached.value
  async function version(cmd, args) {
    try {
      const r = await run(cmd, args, { timeout: 15000, env: childEnv(tools), maxBuffer: 65536 })
      return r.stdout.trim().split('\n')[0]
    } catch {
      return ''
    }
  }
  const [py, ff, probe] = await Promise.all([
    version(tools.python, [
      '-I',
      '-B',
      '-c',
      'import sys, gallery_dl, yt_dlp, socks; print(sys.version.split()[0],yt_dlp.version.__version__,gallery_dl.__version__)',
    ]),
    ...['ffmpeg', 'ffprobe'].map((name) =>
      tools.ffmpegDir ? version(join(tools.ffmpegDir, name), ['-version']) : '',
    ),
  ])
  const [python = '', ytdlp = '', gallery = ''] = py.split(' ')
  const versions = {
    python,
    ytdlp,
    gallery,
    ffmpeg: ff.split(' ')[2] || '',
    ffprobe: probe.split(' ')[2] || '',
  }
  const value = {
    versions,
    ready: Object.values(versions).every(Boolean),
    directory: outputRoot(),
    canSetup: !py && !process.env.SOULSTACK_MEDIA_PYTHON,
  }
  cached = { key, time: Date.now(), value }
  return value
}

export async function setupMedia() {
  const root = runtimeRoot()
  check(!process.env.SOULSTACK_MEDIA_PYTHON, '当前使用自定义 Python，请在该环境内更新下载器。')
  const candidates = [...new Set(paths())].flatMap((dir) =>
    ['python3', 'python3.14', 'python3.13', 'python3.12', 'python3.11'].map((name) => join(dir, name)),
  )
  let python
  for (const candidate of candidates) {
    if (!(await executable(candidate))) continue
    try {
      await run(candidate, ['-I', '-c', 'import sys,venv; assert sys.version_info >= (3, 10)'], {
        timeout: 6000,
      })
      python = candidate
      break
    } catch {}
  }
  check(python, '请先安装 Python 3.10 或更新版本，建议使用 Python 3.12 至 3.14。')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const venv = join(root, 'venv')
  if (!(await executable(join(venv, 'bin/python3')))) {
    await run(python, ['-I', '-m', 'venv', venv], { timeout: 90000 })
  }
  try {
    await run(
      join(venv, 'bin/python3'),
      [
        '-I',
        '-m',
        'pip',
        '--disable-pip-version-check',
        'install',
        '--only-binary=:all:',
        '--retries',
        '2',
        '--timeout',
        '30',
        ...pythonPackages,
      ],
      { timeout: 300000 },
    )
  } catch {
    check(false, '未能在独立环境安装下载器。请检查 PyPI 网络连接和 Python 版本后重试。', 503)
  }
  return inspectTools(true)
}
