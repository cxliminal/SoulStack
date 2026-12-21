import { randomUUID } from 'node:crypto'
import { link, lstat, open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { containsCredential } from './attachment-privacy.mjs'
import { check } from './db.mjs'
import { readWorkspaceText, workspaceTarget } from './workspace-search.mjs'

async function snapshot(dirs, target, path) {
  let stat
  try {
    stat = await lstat(path)
  } catch (error) {
    if (error.code === 'ENOENT') return { text: null }
    throw error
  }
  check(stat.isFile() && stat.nlink === 1 && stat.size <= 65536, '只支持替换不超过 64 KB 的普通文本文件。')
  return {
    text: await readWorkspaceText(dirs, target),
    dev: stat.dev,
    ino: stat.ino,
    version: stat.ctimeMs,
    mode: stat.mode & 0o777,
  }
}

export async function planWrite(dirs, target, after) {
  check(
    after.isWellFormed() &&
      !after.includes('\0') &&
      Buffer.byteLength(after) <= 65536 &&
      !containsCredential(after),
    '写入内容需为不超过 64 KB 且不含凭据的文本。',
  )
  const path = await workspaceTarget(dirs, target)
  const before = await snapshot(dirs, target, path)
  return {
    label: (before.text === null ? '新建 ' : '替换 ') + target,
    preview: { path, before: before.text, after },
    async execute(signal) {
      signal.throwIfAborted()
      check((await workspaceTarget(dirs, target)) === path, '目录已变化。', 409)
      const staged = join(dirname(path), '.soulstack-' + randomUUID())
      const handle = await open(staged, 'wx', before.mode ?? 0o600)
      try {
        await handle.writeFile(after, { signal })
        const current = await snapshot(dirs, target, await workspaceTarget(dirs, target))
        check(JSON.stringify(current) === JSON.stringify(before), '确认期间文件发生变化，已放弃写入。', 409)
        signal.throwIfAborted()
        if (before.text === null) await link(staged, path)
        else await rename(staged, path)
        return { written: target }
      } finally {
        await handle.close().catch(() => {})
        await unlink(staged).catch(() => {})
      }
    },
  }
}
