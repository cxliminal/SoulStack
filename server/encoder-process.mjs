import { fileURLToPath } from 'node:url'
import { realpath, mkdtemp, rm } from 'node:fs/promises'
import { check } from './db.mjs'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { join, delimiter } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { childEnv, mediaTools } from './media/tools.mjs'

const exec = promisify(execFile)
function probeFailure(error) {
  if (error.code === 'ENOENT') return '找不到可执行文件'
  if (['EACCES', 'EPERM'].includes(error.code)) return '没有执行权限'
  if (error.killed && error.signal === 'SIGTERM') return '检测超时，请重新检测'
  if (error.signal) return '进程被中断（' + error.signal + '）'
  if (typeof error.code === 'number') return '进程退出码为 ' + error.code
  return '无法运行（' + (error.code || '未知错误') + '）'
}

async function environment(tools) {
  const env = childEnv(tools)
  const options = { env, timeout: 12000, maxBuffer: 1024 * 1024 }
  const candidates = [tools.python]
  if (!process.env.SOULSTACK_MEDIA_PYTHON) {
    for (const folder of [
      join(homedir(), '.local/bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      ...(process.env.PATH || '').split(delimiter).filter((p) => p.startsWith('/')),
    ])
      candidates.push(join(folder, 'python3'))
  }
  let python = ''
  for (const candidate of new Set(candidates)) {
    const result = await exec(
      candidate,
      ['-I', '-B', '-c', 'import sys; assert sys.version_info >= (3,10);print(sys.version.split()[0])'],
      options,
    ).catch(() => null)
    python = result?.stdout.trim() || ''
    if (python) {
      tools.python = candidate
      break
    }
  }
  async function probe(name, args, label, pattern) {
    if (!tools.ffmpegDir) return { value: '' }
    const command = join(tools.ffmpegDir, name)
    try {
      // A cold launch can time out. Retry only the timed-out read, never an encode.
      const { stdout, stderr } = await exec(command, args, options).catch((error) => {
        if (error.killed && error.signal === 'SIGTERM') return exec(command, args, options)
        throw error
      })
      const text = stdout.trim() || stderr.trim()
      const value = pattern ? text.match(pattern)?.[1] : text
      return value ? { value } : { value: '', error: label + '失败，未返回有效信息。' }
    } catch (error) {
      return { value: '', error: label + '失败，' + probeFailure(error) + '。' }
    }
  }
  const [f, p, list] = await Promise.all([
    probe('ffmpeg', ['-version'], 'FFmpeg 版本检测', /^ffmpeg\s+version\s+(\S+)/im),
    probe('ffprobe', ['-version'], 'FFprobe 版本检测', /^ffprobe\s+version\s+(\S+)/im),
    probe('ffmpeg', ['-hide_banner', '-encoders'], '读取 FFmpeg 编码器列表'),
  ])
  const encoders = list.value
  const hardware = ['none']
  for (const backend of ['videotoolbox', 'nvenc'])
    if (['h264', 'hevc'].some((codec) => encoders.includes(codec + '_' + backend))) hardware.push(backend)
  let error = f.error || p.error || list.error || ''
  if (!python) error = '请安装 Python 3.10 或更高版本。'
  else if (!tools.ffmpegDir) error = '未在同一目录找到可执行的 FFmpeg 和 FFprobe，请检查安装目录和执行权限。'
  else if (!error && !['libx264', 'libx265', 'aac'].every((n) => encoders.includes(' ' + n + ' ')))
    error = '需要支持 libx264、libx265 与 AAC 的 FFmpeg。'
  return { tools, info: { ready: !error, python, ffmpeg: f.value, ffprobe: p.value, hardware, error } }
}
let cached
async function runtime(refresh = false) {
  const tools = await mediaTools()
  const key = JSON.stringify(tools)
  // Share a running probe, but never retain a failure for the next request.
  if (cached?.key === key && (cached.pending || (!refresh && Date.now() < cached.expires)))
    return cached.value
  const entry = { key, pending: true, value: environment(tools) }
  cached = entry
  try {
    const result = await entry.value
    if (result.info.ready) entry.expires = Date.now() + 30000
    return result
  } finally {
    entry.pending = false
    if (!entry.expires && cached === entry) cached = undefined
  }
}
export async function inspectEncoder(refresh = false) {
  return (await runtime(refresh)).info
}

export async function pickEncodingPath(kind) {
  if (process.platform !== 'darwin') return null
  const choice =
    kind === 'file'
      ? 'choose file with prompt "选择要编码的视频"'
      : kind === 'output'
        ? 'choose folder with prompt "选择成品保存位置"'
        : 'choose folder with prompt "选择素材文件夹"'
  const reply = await exec('/usr/bin/osascript', ['-e', 'POSIX path of (' + choice + ')'], {
    timeout: 120000,
  }).catch(() => null)
  return reply?.stdout.replace(/\n$/, '').replace(/\/$/, '') || null
}
export async function openEncodingOutput(path) {
  await exec(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [path], { timeout: 10000 })
}

const script = fileURLToPath(new URL('./encoder-worker.py', import.meta.url))
const sandbox = fileURLToPath(new URL('./encoder.sb', import.meta.url))
export async function runEncoder({ input, output, options, folder, signal }) {
  const { tools, info } = await runtime()
  check(info.ready, info.error, 503)
  signal.throwIfAborted()
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'ss-encode-job-')))
  try {
    const args = [tools.python, '-I', '-B', script]
    if (process.platform === 'darwin') {
      const destination = options.dry_run ? temp : await realpath(folder)
      args.unshift('/usr/bin/sandbox-exec', '-D', 'DEST=' + destination, '-D', 'TEMP=' + temp, '-f', sandbox)
    }
    signal.throwIfAborted()
    return await new Promise((resolve, reject) => {
      const child = spawn(args[0], args.slice(1), {
        detached: true,
        env: childEnv(tools, temp),
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const kill = (sig) => {
        if (!child.pid) return
        try {
          process.kill(-child.pid, sig)
        } catch {}
      }
      let timer
      function abort() {
        kill('SIGTERM')
        timer = setTimeout(() => kill('SIGKILL'), 2500)
        timer.unref()
      }
      signal.addEventListener('abort', abort, { once: true })
      let text = '',
        error = '',
        overflow = false
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (block) => {
        if (overflow) return
        text += block
        if (text.length > 8 * 1024 * 1024) {
          overflow = true
          abort()
        }
      })
      child.stderr.on('data', (block) => {
        error = (error + block).slice(-900)
      })
      child.stdin.on('error', () => {})
      child.once('error', reject)
      child.once('close', (code) => {
        signal.removeEventListener('abort', abort)
        clearTimeout(timer)
        if (signal.aborted) return reject(signal.reason)
        if (overflow) return reject(Error('视频标签过大，无法生成报告。'))
        if (code !== 0) return reject(Error(error.trim() || '本地编码进程已退出。'))
        try {
          resolve(JSON.parse(text))
        } catch {
          reject(Error('无法读取编码报告。'))
        }
      })
      child.stdin.end(JSON.stringify({ input, output, options }))
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
