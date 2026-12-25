import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { localOnly, validPath } from '../shared/attachments.mjs'
import { containsCredential } from './attachment-privacy.mjs'
import { skipWorkspaceEntry } from './cli-common.mjs'
import { rgBinary, rgFiles, walk } from './workspace-files.mjs'

const maxBytes = 64 * 1024
const textFile = /\.(?:md|markdown|txt)$/i
const normalize = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')

// Only enumerate names. Do not send a note until the exact title is unique.
export async function findWorkspaceNote(dirs, title) {
  const key = normalize(title)
  if (key.length < 2 || !validPath(key) || localOnly(key)) return null
  const filename = basename(key)
  const subdir = dirname(key)
  const hasExtension = textFile.test(filename)
  const bin = await rgBinary()
  const state = { deadline: Date.now() + 15000, partial: false }
  const matches = new Set()
  for (const { path: root } of dirs) {
    if ((await realpath(root).catch(() => null)) !== root) return null
    const files = bin ? rgFiles(bin, root, '', state) : walk(root, state)
    for await (const rel of files) {
      if (Date.now() > state.deadline) return null
      if (!textFile.test(rel)) continue
      const name = normalize(basename(rel))
      if ((hasExtension ? name : name.replace(textFile, '')) !== filename) continue
      if (!validPath(rel) || localOnly(rel) || rel.split('/').some(skipWorkspaceEntry)) continue
      if (subdir !== '.' && normalize(dirname(rel)) !== subdir) continue
      matches.add(join(root, rel))
      if (matches.size > 1) return { notice: '找到多份同名资料，请在标题前加上相对目录，或直接附上文件。' }
    }
    if (state.partial || Date.now() > state.deadline) return null
  }
  if (!matches.size) return null
  const [file] = matches
  return readNote(file)
}

export async function readNote(file, limit = maxBytes, { allowEmpty = false, preserveBOM = false } = {}) {
  const unavailable = { notice: '无法安全读取这份笔记，请核对文件位置和内容，或附上需要解读的部分。' }
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.nlink !== 1 || (await realpath(file)) !== file) return unavailable
    const current = await lstat(file)
    if (current.dev !== info.dev || current.ino !== info.ino) return unavailable
    if (info.size > limit)
      return { notice: `这份笔记超过 ${limit / 1024} KB，请作为附件发送或提供要解读的段落。` }
    const buffer = Buffer.alloc(info.size + 1)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead !== info.size) return unavailable
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: preserveBOM }).decode(
      buffer.subarray(0, bytesRead),
    )
    if (text.includes('\0') || (!allowEmpty && !text.trim())) return unavailable
    if (containsCredential(text))
      return { notice: '这份笔记可能含有凭据，正文未发送给模型。请先移除敏感信息。' }
    return { name: basename(file), text }
  } catch {
    return unavailable
  } finally {
    await handle?.close()
  }
}
