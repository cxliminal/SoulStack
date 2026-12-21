import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { StringDecoder } from 'node:string_decoder'
import { check } from '../db.mjs'
import { archiveKey } from './spec.mjs'
import { archiveRoot, childEnv, mediaTools, outputRoot } from './tools.mjs'

const worker = fileURLToPath(new URL('./worker.py', import.meta.url))
const sandbox = fileURLToPath(new URL('./download.sb', import.meta.url))
const exec = promisify(execFile)
const privateDirectory = { recursive: true, mode: 0o700 }

async function directory(base, sub = '') {
  await mkdir(base, privateDirectory)
  let path = await realpath(base)
  for (const part of sub.split('/').filter(Boolean)) {
    check(!['.', '..'].includes(part) && !part.includes('\\'), '保存位置无效。')
    path = join(path, part)
    await mkdir(path, privateDirectory)
    check((await lstat(path)).isDirectory(), '保存位置不能经过符号链接。')
  }
  return path
}

export function inside(base, path) {
  const sub = relative(base, path)
  return !isAbsolute(sub) && sub !== '..' && !sub.startsWith('..' + sep)
}

export async function revealMedia(path) {
  const root = await directory(outputRoot())
  let target = root
  if (path) {
    target = await realpath(resolve(root, path)).catch(() => null)
    check(
      target && inside(root, target) && (await stat(target)).isFile(),
      '文件已移动或不在下载目录中。',
      404,
    )
  }
  check(process.platform === 'darwin', '请在文件管理器中打开下载目录。', 409)
  await exec('/usr/bin/open', path ? ['-R', target] : [root], { timeout: 10000 })
  return { ok: true }
}

export function friendlyMediaError(message) {
  const text = String(message || '')
    .slice(0, 700)
    .replace(/(?:https?|socks\d?h?):\/\/\S+/gi, '[链接]')
    .replace(/\b(?:authorization|cookie|auth_token|ct0|password|token|cursor)\b\s*[:=]\s*.+/gi, '[已隐藏]')
    .replace(/[\x00-\x1f]+/g, ' ')
    .slice(0, 350)
  if (
    /HTTP Error (401|403)|login required|sign in|not logged|authenticate|cookies? (?:database|file)|private (?:video|tweet)|authenticationerror/i.test(
      text,
    )
  )
    return '站点拒绝访问。请检查链接和账号权限，并在「网络与登录」选择已登录的浏览器。'
  if (/429|rate.?limit/i.test(text)) return '站点正在限流，请增大请求间隔或稍后续传。'
  if (/requested format is not available|no video formats/i.test(text))
    return '没有匹配的影音格式，请重新解析或放宽画质与编码条件。'
  if (/Unsupported URL|NoExtractorError/i.test(text))
    return '当前下载器不支持此链接，请检查地址或切换下载模式。'
  if (/no space left/i.test(text)) return '磁盘空间不足，释放空间后可以续传。'
  if (/timed out|connection refused|unable to connect|proxyerror|HTTP Error 502/i.test(text))
    return '连接失败或超时，请检查网络与代理设置后重试。'
  return text || '下载器未返回有效结果，请检查运行环境或来源链接。'
}

// Credentials, signed URLs and filter text are never placed in shell fragments or process arguments.
export async function runMediaProcess({
  operation,
  options,
  archiveId,
  signal,
  onEvent = () => {},
  allowLocal = false,
}) {
  const tools = await mediaTools()
  check(tools.ffmpegDir, '未检测到 FFmpeg 和 FFprobe，请检查运行环境。', 503)
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-media-')))
  try {
    const download = operation === 'download'
    const root = download ? await directory(outputRoot()) : temp
    const save = download ? await directory(root, options.folder) : temp
    const archive = download ? await directory(archiveRoot(), archiveId) : temp
    const payload = {
      options,
      operation,
      allowLocal,
      root,
      directory: save,
      archive: join(archive, archiveKey(options)),
      ffmpeg: tools.ffmpegDir,
      node: process.execPath,
    }
    signal?.throwIfAborted()
    const args = [tools.python, '-I', '-B', '-u', worker]
    if (process.platform === 'darwin') {
      args.unshift(
        '/usr/bin/sandbox-exec',
        '-D',
        'SAVE=' + save,
        '-D',
        'ARCHIVE=' + archive,
        '-D',
        'TEMP=' + temp,
        '-f',
        sandbox,
      )
    }
    return await new Promise((resolveTask, reject) => {
      const child = spawn(args[0], args.slice(1), {
        cwd: temp,
        env: childEnv(tools, temp),
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      })
      let reason,
        timer,
        killTimer,
        result,
        failure = '',
        buffer = ''
      const decoder = new StringDecoder('utf8')
      function send(sig) {
        if (!child.pid) return
        try {
          process.kill(-child.pid, sig)
        } catch {}
      }
      function stop(why) {
        if (reason) return
        reason = why || 'cancel'
        send('SIGINT')
        killTimer = setTimeout(() => send('SIGKILL'), why === 'finish' ? 15000 : 3000)
      }
      const abort = () => stop(signal.reason)
      signal?.addEventListener('abort', abort, { once: true })
      if (!download) timer = setTimeout(() => stop('timeout'), operation === 'probe' ? 90000 : 15000)
      child.stdin.on('error', () => {})
      child.stdin.end(JSON.stringify(payload))
      // Raw stderr may contain signed media URLs. Only the structured, redacted protocol is retained.
      child.stderr.resume()
      child.stdout.on('data', (chunk) => {
        buffer += decoder.write(chunk)
        if (buffer.length > 2_000_000) return stop('protocol')
        let end
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end)
          buffer = buffer.slice(end + 1)
          try {
            const item = JSON.parse(line)
            if (item.event === 'error' || item.level === 'error') failure ||= item.text
            if (item.event === 'probe' || item.event === 'validated') result = item
            else onEvent(item)
          } catch {
            stop('protocol')
          }
        }
      })
      child.once('error', () => {
        failure = '无法启动媒体下载器，请检查运行环境。'
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        clearTimeout(killTimer)
        signal?.removeEventListener('abort', abort)
        if (reason === 'timeout') failure = '解析超时，请检查网络、登录状态或代理。'
        if (reason === 'protocol') failure = '下载器返回了无法识别的数据。'
        if (signal?.aborted) return resolveTask({ interrupted: true })
        if (code !== 0 || reason || (!download && !result))
          return reject(Object.assign(new Error(friendlyMediaError(failure)), { status: 422 }))
        resolveTask(result || { ok: true })
      })
    })
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => {})
  }
}
