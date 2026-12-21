import { previewKind } from '../shared/preview.mjs'
import { execFile } from 'node:child_process'
import { basename, extname, join } from 'node:path'
import { homedir } from 'node:os'
import { mkdir, realpath, lstat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const native = fileURLToPath(new URL('../native/build/Extract', import.meta.url))
const office = fileURLToPath(new URL('./extract-office.mjs', import.meta.url))
const maxText = 32000
const file = (note) => ({ mode: 'file', note })

function text(value, note) {
  const cut = value.length > maxText
  const content = value
    .slice(0, maxText)
    .replace(/[\uD800-\uDBFF]$/, '')
    .replaceAll('\0', '')
  if (!content.trim()) return file('文件没有可读正文。')
  if (cut) note = '正文较长，仅读取前 32,000 个字符。'
  return { mode: 'text', text: content, ...(note && { note }) }
}

function plain(bytes) {
  // Decoding at most 128 KiB bounds work for very long lines and large code files.
  const head = bytes.subarray(0, maxText * 4 + 8)
  const bom = head.length >= 2 ? head.readUInt16BE(0) : 0
  const encodings = bom === 0xfeff ? ['utf-16be'] : bom === 0xfffe ? ['utf-16le'] : ['utf-8', 'gb18030']
  for (const encoding of encodings) {
    let value
    try {
      value = new TextDecoder(encoding, { fatal: true }).decode(head, { stream: head.length < bytes.length })
    } catch {
      continue
    }
    if (/[\x00-\x08\x0e-\x1f\x7f]/.test(value)) break
    return text(value)
  }
  return file('内容是二进制数据或不支持的文字编码。')
}

// No shell or attachment paths, no inherited application secrets. Both helpers read stdin.
function run(command, args, bytes, cache = null) {
  const env = { PATH: '/usr/bin:/bin' }
  if (process.platform === 'darwin') {
    const policy = '(version 1)(allow default)(deny network*)(deny file-write*)'
    if (cache) {
      // Vision compiles models once. Only its private cache is writable,
      // never the library, an attachment path or the user's home.
      Object.assign(env, { HOME: cache, CFFIXED_USER_HOME: cache, TMPDIR: cache + '/' })
      args = [
        '-D',
        'CACHE=' + cache,
        '-p',
        policy + '(allow file-write* (subpath (param "CACHE")))',
        command,
        ...args,
      ]
    } else args = ['-p', policy, command, ...args]
    command = '/usr/bin/sandbox-exec'
  }
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        env,
        cwd: '/',
        encoding: 'buffer',
        maxBuffer: 4 * 1024 * 1024,
        timeout: cache ? 150000 : 8000,
        killSignal: 'SIGKILL',
      },
      (error, output) => (error ? reject(error) : resolve(output)),
    )
    // A rejecting decoder may exit before consuming the full buffer.
    child.stdin.on('error', () => {})
    child.stdin.end(bytes)
  })
}

export async function runExtract(mode, bytes) {
  if (!/^(?:preview|ocr)(?::[1-9]\d{0,5})?$/.test(mode)) throw new Error('无效的读取方式。')
  if (process.platform === 'darwin' && mode.startsWith('ocr')) {
    const path = join(process.env.SOUL_HOME || join(homedir(), '.local/share/soulstack'), 'vision-cache')
    await mkdir(path, { recursive: true, mode: 0o700 })
    const stat = await lstat(path)
    if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
      throw new Error('文字识别缓存目录不可用。')
    return run(native, [mode], bytes, await realpath(path))
  }
  return run(native, [mode], bytes)
}

function isImage(b) {
  const magic = b.toString('latin1', 0, 12)
  return (
    /^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|II\*\0|MM\0\*|BM[\s\S]{4}\0\0\0\0|RIFF[\s\S]{4}WEBP)/.test(
      magic,
    ) || /^ftyp(heic|heix|hevc|hevx|mif1|msf1|avif|avis)/.test(magic.slice(4))
  )
}

export async function extract({ path, bytes }) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) return file('空文件没有可读内容。')
  if (bytes.length > 64 * 1024 * 1024) return file('文件超过 64 MiB，未解析。')
  const name = basename(path).toLowerCase()
  const ext = extname(name).slice(1) || (name.startsWith('.') ? name.slice(1) : '')
  const pdf = bytes.toString('latin1', 0, 5) === '%PDF-'
  const doc = ['docx', 'pptx', 'xlsx'].includes(ext)
  try {
    if (doc) {
      if (bytes.toString('latin1', 0, 4) !== 'PK\x03\x04') return file('文档已加密或格式不匹配。')
      const output = await run(process.execPath, ['--max-old-space-size=128', office, ext], bytes)
      return text(output.toString('utf8'))
    }
    if (pdf) {
      const output = JSON.parse(await run(native, ['pdf'], bytes))
      return text(output.text, output.pageLimit ? 'PDF 较长，仅读取前 150 页。' : undefined)
    }
    if (isImage(bytes)) {
      const image = await run(native, ['image'], bytes)
      if (image.length < 4 || image.readUInt16BE(0) !== 0xffd8) return file('未能解码图片。')
      return { mode: 'image', image, extension: 'jpg' }
    }
    if (previewKind(path) === 'text') return plain(bytes)
    return file('暂不支持提取此格式的内容。')
  } catch (e) {
    if (e.killed || e.signal) return file('解析超时或超出资源限制。')
    if (pdf && e.code === 2) return file('PDF 已加密或禁止复制正文。')
    if (pdf && e.code === 3) return file('PDF 无可提取文字，暂不对扫描页进行文字识别。')
    if (e.code === 4) return file(doc ? '文档解压量超出安全限制。' : '图片像素超出安全限制。')
    return file(doc ? '文档损坏、已加密或结构不支持。' : '无法解析附件，请检查格式与本机提取组件。')
  }
}
