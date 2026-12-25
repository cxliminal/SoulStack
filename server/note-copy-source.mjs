import { lstat, opendir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { localOnly, validPath } from '../shared/attachments.mjs'
import { containsCredential } from './attachment-privacy.mjs'
import { skipWorkspaceEntry } from './cli-common.mjs'
import { check } from './db.mjs'
import { validNoteCopyPath } from './note-copy-path.mjs'
import { noteLimit } from './notes.mjs'
import { rgBinary, rgFiles, walk } from './workspace-files.mjs'
import { readNote } from './workspace-notes.mjs'

// Roots come exclusively from the current conversation's resolved mounts.
async function checkedRoot(dir) {
  const root = dir?.path
  check(
    typeof root === 'string' && isAbsolute(root) && (await realpath(root).catch(() => null)) === root,
    '资料目录已断开或位置发生变化，请重新连接后再复制。',
    409,
  )
  return root
}

// Look up names only. Duplicate relative paths must stay ambiguous, and a
// partial scan cannot establish that the requested title is unique.
export async function listNoteCopyPaths(dirs) {
  if (!dirs.length) return []
  const bin = await rgBinary()
  const state = { deadline: Date.now() + 15_000, partial: false }
  const paths = []
  for (const dir of dirs) {
    const root = await checkedRoot(dir)
    const files = bin ? rgFiles(bin, root, '', state) : walk(root, state)
    for await (const path of files) {
      if (Date.now() > state.deadline) break
      if (validNoteCopyPath(path)) paths.push(path)
    }
    check(
      !state.partial && Date.now() <= state.deadline,
      '资料目录未完整检索，请指定要复制的文件相对路径。',
      409,
    )
  }
  return paths
}

const directoryKey = (name) => name.normalize('NFC').toLowerCase()
const directoryOrder = new Intl.Collator('zh-CN', { numeric: true })
const ambiguousDirectory = '找到多个同名目录，请指定唯一的挂载目录名和文件夹相对路径。'

function validDirectory(path) {
  return (
    validPath(path) &&
    !containsCredential(path) &&
    path
      .split('/')
      .every(
        (name) =>
          name !== '~' &&
          !skipWorkspaceEntry(name.toLowerCase()) &&
          !localOnly(name) &&
          !containsCredential(name),
      )
  )
}

// Stream even the parent listings. A partial lookup cannot establish uniqueness.
async function* directoryEntries(path) {
  const unavailable = '无法完整核对来源目录，请检查目录位置和读取权限。'
  try {
    check((await realpath(path)) === path, unavailable, 409)
    yield* await opendir(path, { bufferSize: 128 })
    check((await realpath(path)) === path, unavailable, 409)
  } catch (error) {
    if (error.status === 409) throw error
    check(false, unavailable, 409)
  }
}

async function resolveDirectory(dir, folder) {
  const root = await checkedRoot(dir)
  let prefix = ''
  for (const part of folder.split('/')) {
    const key = directoryKey(part)
    let match
    for await (const entry of directoryEntries(join(root, prefix))) {
      if (directoryKey(entry.name) !== key) continue
      check(!entry.isSymbolicLink(), '来源目录含有符号链接，请选择实际文件夹。')
      if (!entry.isDirectory()) continue
      check(!match, ambiguousDirectory, 409)
      match = entry.name
    }
    if (!match) return null
    prefix = join(prefix, match)
    check(validDirectory(prefix), '请指定可读取的文件夹相对路径。')
  }
  return { dir, folder: prefix }
}

export async function listNoteDirectoryPaths(dirs, { mount = null, folder } = {}) {
  check(dirs.length, '请先在当前对话挂载本地资料目录。')
  check(validDirectory(folder), '请指定可读取的文件夹相对路径。')
  const byLabel = (name) => dirs.filter((d) => d.label && directoryKey(d.label) === directoryKey(name))
  let roots = dirs
  if (mount !== null) {
    check(validDirectory(mount) && !mount.includes('/'), '请指定有效的挂载目录名。')
    roots = byLabel(mount)
    check(roots.length, '当前对话未挂载指定的资料目录，请核对目录名。', 404)
    check(roots.length === 1, ambiguousDirectory, 409)
  }
  let source
  for (const dir of roots) {
    const match = await resolveDirectory(dir, folder)
    if (!match) continue
    check(!source, ambiguousDirectory, 409)
    source = match
  }
  // Only an explicitly named mount may stand for its entire root.
  if (!source && mount === null && !folder.includes('/')) {
    const matches = byLabel(folder)
    check(matches.length <= 1, ambiguousDirectory, 409)
    if (matches.length && validDirectory(basename(matches[0].path))) source = { dir: matches[0], folder: '' }
  }
  check(source, '未找到指定文件夹，请核对挂载目录名和文件夹相对路径。', 404)

  const paths = []
  let skipped = 0
  const pending = [source.folder]
  while (pending.length) {
    const prefix = pending.pop()
    for await (const entry of directoryEntries(join(source.dir.path, prefix))) {
      const path = join(prefix, entry.name)
      if (entry.isDirectory() && validDirectory(path)) {
        pending.push(path)
        continue
      }
      if (entry.isFile() && validNoteCopyPath(path)) {
        const info = await lstat(join(source.dir.path, path)).catch(() => null)
        if (info?.isFile() && info.nlink === 1) {
          paths.push(path)
          continue
        }
      }
      // An excluded subtree counts as one skipped entry. Never inspect its contents.
      skipped++
    }
  }
  paths.sort((a, b) => directoryOrder.compare(a, b) || (a < b ? -1 : Number(a > b)))
  return { ...source, paths, skipped }
}

async function locate(root, path) {
  let target = root
  try {
    for (const segment of path.split('/')) {
      target = join(target, segment)
      if ((await lstat(target)).isSymbolicLink()) return null
    }
    return target
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    check(false, '无法核对来源文件，请检查目录权限。')
  }
}

export async function readNoteCopySource(dirs, sourcePath) {
  check(dirs.length, '请先在当前对话挂载本地资料目录。')
  check(validNoteCopyPath(sourcePath), '请提供资料目录中可读取的 Markdown 或 TXT 文件的相对路径。')
  let file
  for (const dir of dirs) {
    const match = await locate(await checkedRoot(dir), sourcePath)
    if (!match) continue
    check(!file, '多个资料目录有同名文件，请在当前对话只挂载目标目录后重试。', 409)
    file = match
  }
  check(file, '未找到可复制的源文件，请核对当前对话的资料目录和相对路径。', 404)
  const { text, notice } = await readNote(file, noteLimit, { preserveBOM: true })
  check(!notice, notice)
  return { path: sourcePath, markdown: text }
}
