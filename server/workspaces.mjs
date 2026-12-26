import { execFile } from 'node:child_process'
import { access, constants, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { manageThread } from './threads.mjs'
import { check, one, tx } from './db.mjs'

const MAX_WORKSPACE_DIRS = 20

const blockedSystemRoots = new Set([
  '/',
  '/System',
  '/Library',
  '/usr',
  '/bin',
  '/sbin',
  '/etc',
  '/var',
  '/private',
  '/private/etc',
  '/private/var',
  '/dev',
  '/Volumes',
  '/Applications',
])

const blockedHomeSubdirs = new Set([
  '.ssh',
  '.gnupg',
  '.aws',
  '.codex',
  '.gemini',
  '.config',
  '.dsh',
  '.kube',
  '.docker',
  '.npm',
  '.local',
  'Library',
])

export function expandUserPath(rawPath) {
  const trimmed = String(rawPath || '').trim()
  if (!trimmed) return ''
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2))
  }
  return trimmed
}

export function displayPathFor(absPath) {
  const home = homedir()
  if (absPath === home) return '~'
  if (absPath.startsWith(home + sep)) return '~/' + absPath.slice(home.length + 1)
  return absPath
}

function isBlockedPath(resolved) {
  const home = resolve(homedir())
  if (resolved === home)
    return '为保护隐私安全，不能直接挂载整个用户主目录，请选择具体资料文件夹（如 ~/XiLin）。'
  if (blockedSystemRoots.has(resolved)) return '为保护系统安全，不能挂载系统根目录。'
  for (const sys of ['/System', '/Library', '/etc', '/private/etc', '/dev', '/usr', '/bin', '/sbin']) {
    if (resolved.startsWith(sys + sep)) return '为保护系统安全，不能挂载系统目录。'
  }
  for (const sub of blockedHomeSubdirs) {
    const blocked = resolve(home, sub)
    if (resolved === blocked || resolved.startsWith(blocked + sep)) {
      return `为保护凭据与隐私安全，不能挂载 ~/${sub} 目录。`
    }
  }
  return null
}

export async function validateWorkspacePath(rawPath) {
  check(
    typeof rawPath === 'string' && rawPath.trim().length > 0 && rawPath.length <= 1000,
    '请输入有效的本地文件夹路径。',
  )
  check(!rawPath.includes('\0'), '文件夹路径包含非法字符。')
  const expanded = expandUserPath(rawPath)
  check(isAbsolute(expanded), '请输入绝对路径，或以 ~/ 开头的路径（例如 ~/XiLin）。')
  let resolved
  try {
    resolved = await realpath(expanded)
  } catch {
    check(false, '文件夹不存在或无权访问，请检查路径是否正确。')
  }
  let info
  try {
    info = await stat(resolved)
    if (info.isDirectory()) await access(resolved, constants.R_OK | constants.X_OK)
  } catch {
    check(false, '无法读取该路径的状态，请检查访问权限。')
  }
  check(info.isDirectory(), '所选路径不是文件夹，请选择一个目录。')
  const blockedReason = isBlockedPath(resolved)
  check(!blockedReason, blockedReason)
  return resolved
}

async function pathExistsAsDir(target) {
  try {
    await access(target, constants.R_OK | constants.X_OK)
    if ((await realpath(target)) !== target || isBlockedPath(target)) return false
    const info = await stat(target)
    return info.isDirectory()
  } catch {
    return false
  }
}

export async function ensureDefaultWorkspaceDirs(pool) {
  const row = await one(pool, 'SELECT seeded FROM workspace_settings WHERE singleton')
  if (row?.seeded) return
  await tx(pool, async (db) => {
    const current = await one(db, 'SELECT seeded FROM workspace_settings WHERE singleton')
    if (current?.seeded) return
    // An explicit mount may have been created before the first state/chat
    // request (for example while importing a workspace). In that case it is
    // already the user's chosen starting point. Seeding the configured
    // machine default as an additional default would make otherwise
    // unambiguous relative paths appear in multiple roots. Preserve the
    // explicit mount and only seed when the workspace is still empty.
    const existing = await one(db, 'SELECT 1 FROM workspace_dirs LIMIT 1')
    if (existing) {
      await db.query('UPDATE workspace_settings SET seeded = true WHERE singleton')
      return
    }
    const configuredDefault =
      process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR !== undefined
        ? process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR
        : join(homedir(), 'XiLin')
    if (configuredDefault && configuredDefault.trim()) {
      try {
        const resolved = await validateWorkspacePath(configuredDefault)
        const label = basename(resolved) || 'XiLin'
        await db.query(
          `INSERT INTO workspace_dirs (path, label, "isDefault")
           VALUES ($1, $2, true)
           ON CONFLICT (path) DO NOTHING`,
          [resolved, label.slice(0, 80)],
        )
      } catch {
        // Default directory doesn't exist on this machine; still mark seeded so we don't retry every request.
      }
    }
    await db.query('UPDATE workspace_settings SET seeded = true WHERE singleton')
  })
}

export async function workspaceDirList(db) {
  const { rows } = await db.query(
    `SELECT id, path, label, "isDefault", "createdAt", "updatedAt", "updatedAt"::text AS revision
     FROM workspace_dirs
     ORDER BY "isDefault" DESC, "createdAt" ASC`,
  )
  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      label: row.label || basename(row.path) || row.path,
      displayPath: displayPathFor(row.path),
      exists: await pathExistsAsDir(row.path),
    })),
  )
}

export async function resolveThreadWorkspaceDirs(db, thread) {
  const all = await workspaceDirList(db)
  let chosen
  if (!thread || thread.workspaceDirIds === null || thread.workspaceDirIds === undefined) {
    chosen = all.filter((d) => d.isDefault)
  } else if (Array.isArray(thread.workspaceDirIds)) {
    const idSet = new Set(thread.workspaceDirIds)
    chosen = all.filter((d) => idSet.has(d.id))
  } else {
    chosen = []
  }
  const unavailable = chosen.filter((d) => !d.exists)
  if (
    unavailable.length ||
    (Array.isArray(thread?.workspaceDirIds) && chosen.length !== new Set(thread.workspaceDirIds).size)
  ) {
    const labels = unavailable.map((d) => d.label).join('、')
    throw Object.assign(
      new Error(
        `资料目录${labels ? '「' + labels + '」' : ''}不可用或路径已变化。请重新连接文件夹，或在当前对话取消挂载后重试。`,
      ),
      { status: 409, workspaceUnavailable: true },
    )
  }
  return chosen.map((d) => ({
    id: d.id,
    path: d.path,
    label: d.label,
    displayPath: d.displayPath,
  }))
}

// A CLI session can retain old mounts. Invalidate only sessions whose actual
// access changes. A renamed label or an unrelated directory must preserve context.
async function resetMountSessions(db, defaultsChanged, removedId = null) {
  const affected = `(($1 AND t."workspaceDirIds" IS NULL)
    OR ($2::uuid IS NOT NULL AND $2::uuid = ANY(t."workspaceDirIds")))`
  const args = [defaultsChanged, removedId]
  const busy = await one(
    db,
    `SELECT 1 FROM chat_threads t WHERE ${affected} AND (t."nativeActive" OR
    EXISTS (SELECT 1 FROM conversations c WHERE c."threadId"=t.id AND c.status='generating')) LIMIT 1`,
    args,
  )
  check(!busy, '正在生成的对话或原生会话使用了这些资料目录，请结束后再修改。', 409)
  await db.query(
    `UPDATE chat_threads t SET "agentEpoch"=gen_random_uuid(),"cliSessionId"=NULL,"cliSessions"='{}'::jsonb,
      "workspaceDirIds"=CASE WHEN $2::uuid IS NULL THEN t."workspaceDirIds" ELSE array_remove(t."workspaceDirIds", $2::uuid) END
    WHERE ${affected}`,
    args,
  )
}

export async function manageWorkspaceDir(db, body = {}) {
  const { op } = body || {}
  check(body?.isDefault === undefined || typeof body.isDefault === 'boolean', '默认挂载选项无效。')
  if (op === 'add') {
    const countRow = await one(db, 'SELECT count(*)::int AS count FROM workspace_dirs')
    check((countRow?.count || 0) < MAX_WORKSPACE_DIRS, `最多支持添加 ${MAX_WORKSPACE_DIRS} 个本地资料目录。`)
    const resolved = await validateWorkspacePath(body.path)
    const rawLabel = typeof body.label === 'string' ? body.label.replace(/\s+/g, ' ').trim() : ''
    check(rawLabel.length <= 80, '目录名称最多 80 个字符。')
    const label = rawLabel || basename(resolved) || resolved
    const isDefault = body.isDefault === undefined ? true : Boolean(body.isDefault)
    const existing = await one(db, 'SELECT id FROM workspace_dirs WHERE path = $1', [resolved])
    check(!existing, '这个文件夹已经添加过了。', 409)
    if (isDefault) await resetMountSessions(db, true)
    const created = await one(
      db,
      `INSERT INTO workspace_dirs (path, label, "isDefault")
       VALUES ($1, $2, $3)
       RETURNING id, path, label, "isDefault", "createdAt", "updatedAt", "updatedAt"::text AS revision`,
      [resolved, label, isDefault],
    )
    if (body.bindThreadId !== undefined) {
      check(Array.isArray(body.previousWorkspaceDirIds), '请核对本对话已挂载的资料目录。')
      await manageThread(db, body.bindThreadId, {
        op: 'setWorkspaces',
        previousWorkspaceDirIds: body.previousWorkspaceDirIds,
        workspaceDirIds: [...body.previousWorkspaceDirIds, created.id],
      })
    }
    return {
      item: { ...created, displayPath: displayPathFor(created.path), exists: true },
      workspaceDirs: await workspaceDirList(db),
    }
  }
  if (op === 'update') {
    check(z.uuid().safeParse(body.id).success, '目录编号无效。')
    const existing = await one(
      db,
      'SELECT *, "updatedAt"::text AS revision FROM workspace_dirs WHERE id = $1',
      [body.id],
    )
    check(existing, '未找到该本地资料目录。', 404)
    check(
      body.revision === undefined || body.revision === existing.revision,
      '资料目录设置已变化，请重新核对。',
      409,
    )
    const nextLabel =
      body.label !== undefined
        ? String(body.label || '')
            .replace(/\s+/g, ' ')
            .trim() || basename(existing.path)
        : existing.label
    check(nextLabel.length <= 80, '目录名称最多 80 个字符。')
    const nextDefault = body.isDefault !== undefined ? Boolean(body.isDefault) : existing.isDefault
    if (nextDefault !== existing.isDefault) await resetMountSessions(db, true)
    const updated = await one(
      db,
      `UPDATE workspace_dirs
       SET label = $2, "isDefault" = $3, "updatedAt" = now()
       WHERE id = $1
       RETURNING id, path, label, "isDefault", "createdAt", "updatedAt", "updatedAt"::text AS revision`,
      [body.id, nextLabel, nextDefault],
    )
    return {
      item: {
        ...updated,
        displayPath: displayPathFor(updated.path),
        exists: await pathExistsAsDir(updated.path),
      },
      workspaceDirs: await workspaceDirList(db),
    }
  }
  if (op === 'delete') {
    check(z.uuid().safeParse(body.id).success, '目录编号无效。')
    const existing = await one(
      db,
      'SELECT id,"isDefault","updatedAt"::text AS revision FROM workspace_dirs WHERE id = $1',
      [body.id],
    )
    check(existing, '未找到该本地资料目录。', 404)
    check(
      body.revision === undefined || body.revision === existing.revision,
      '资料目录设置已变化，请重新核对。',
      409,
    )
    await resetMountSessions(db, existing.isDefault, body.id)
    await db.query('DELETE FROM workspace_dirs WHERE id = $1', [body.id])
    return { deletedId: body.id, workspaceDirs: await workspaceDirList(db) }
  }
  check(false, '不支持的资料目录操作。')
}

export function pickLocalFolder() {
  if (process.platform !== 'darwin') {
    return Promise.resolve({ cancelled: true, unsupported: true })
  }
  return new Promise((resolvePromise) => {
    execFile(
      'osascript',
      ['-e', 'POSIX path of (choose folder with prompt "选择要在对话中挂载的本地资料文件夹")'],
      { timeout: 120_000 },
      (error, stdout) => {
        if (error) return resolvePromise({ cancelled: true })
        const raw =
          String(stdout || '')
            .trim()
            .replace(/\/+$/, '') || '/'
        resolvePromise({
          cancelled: false,
          path: raw,
          displayPath: displayPathFor(raw),
          label: basename(raw) || raw,
        })
      },
    )
  })
}
