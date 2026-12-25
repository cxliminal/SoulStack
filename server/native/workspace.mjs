import { constants } from 'node:fs'
import { lstat, mkdtemp, open, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { check, one } from '../db.mjs'
import { getThread } from '../threads.mjs'
import { resolveThreadWorkspaceDirs } from '../workspaces.mjs'
import { walk } from '../workspace-files.mjs'
import { skipWorkspaceEntry } from '../cli-common.mjs'
import { containsCredential } from '../attachment-privacy.mjs'
import { validPath, localOnly } from '../../shared/attachments.mjs'

export const identity = z.strictObject({ threadId: z.uuid(), agentEpoch: z.uuid() })
export const located = identity.extend({ dirId: z.uuid().nullable() })
export const boundTurn = identity.extend({ turnId: z.uuid() })
export function parse(schema, data) {
  const parsed = schema.safeParse(data)
  check(parsed.success, '对话参数无效，请刷新页面后重试。')
  return parsed.data
}

export async function verify(db, body) {
  const thread = await getThread(db, body.threadId)
  check(thread?.agentMode === 'native' && body.agentEpoch === thread.agentEpoch,
    '原生对话的权限或目录已变化，请刷新后重新核对。', 409)
  return thread
}

export async function workspace(db, body, { create = false } = {}) {
  const thread = await verify(db, body)
  const dirs = await resolveThreadWorkspaceDirs(db, thread)
  const dir = dirs.find(d => d.id === body.dirId)
  check(dir || (!dirs.length && body.dirId === null), '请选择当前对话挂载的目录。', 409)
  let cwd = dir?.path
  if (!cwd) {
    const last = await one(db, 'SELECT n.cwd FROM native_chat n JOIN conversations c ON n."conversationId"=c.id ' +
      'WHERE c."threadId"=$1 AND c."agentEpoch"=$2 ORDER BY c."createdAt" DESC LIMIT 1',
      [thread.id, thread.agentEpoch])
    cwd = last?.cwd
    if (cwd) {
      const temp = await realpath(tmpdir())
      check(cwd.startsWith(temp + sep + 'soulstack-native-') && !relative(temp, cwd).includes(sep),
        '临时目录已变化，请重置上下文。', 409)
    } else if (create) cwd = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-native-')))
  }
  if (cwd) check(await realpath(cwd).catch(() => '') === cwd, '工作目录已更改或被清理，请重新选择或重置上下文。', 409)
  return { thread, cwd, dir }
}

export async function previousSession(db, { threadId, agentEpoch, selection, cwd }) {
  const row = await one(db,
    'SELECT n."sessionId" FROM native_chat n JOIN conversations c ON n."conversationId"=c.id ' +
    'WHERE c."threadId"=$1 AND c."agentEpoch"=$2 AND c.selection->>\'provider\'=$3 AND n.cwd=$4 ' +
    'AND n."sessionId" IS NOT NULL ORDER BY c."createdAt" DESC,c.id DESC LIMIT 1',
    [threadId, agentEpoch, selection.provider, cwd])
  return row?.sessionId
}

const fileTypes = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.pdf': 'application/pdf',
}
function allowed(path) {
  return validPath(path) && !localOnly(path) && !path.split('/').some(skipWorkspaceEntry) && !containsCredential(path)
}
export async function fileNames(db, data) {
  const body = parse(located.extend({ query: z.string().max(240) }), data)
  const { cwd } = await workspace(db, body)
  if (!cwd) return []
  const files = []
  const state = { deadline: Date.now() + 2000 }
  const query = body.query.toLowerCase()
  for await (const name of walk(cwd, state)) {
    if (Date.now() > state.deadline || files.length === 80) break
    if (allowed(name) && name.toLowerCase().includes(query)) files.push(name)
  }
  return files.sort((a, b) => a.length - b.length || a.localeCompare(b))
}

// A link in a model answer cannot expand the selected directory. Return data
// to the requesting renderer only, never an arbitrary file: URL or active HTML.
export async function readFilePreview(db, data) {
  const body = parse(located.extend({ path: z.string().min(1).max(3000) }), data)
  const { cwd } = await workspace(db, body)
  check(cwd, '当前还没有工作目录。', 404)
  const target = isAbsolute(body.path) ? body.path : resolve(cwd, body.path)
  const path = relative(cwd, target)
  const unavailable = '此文件不在当前工作目录、已移动或不适合预览。'
  check(allowed(path) && await realpath(target).catch(() => '') === target, unavailable, 403)
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
  check(handle, unavailable, 404)
  try {
    const info = await handle.stat()
    const current = await lstat(target)
    check(info.isFile() && info.nlink === 1 && info.ino === current.ino && info.dev === current.dev &&
      await realpath(target) === target, unavailable, 403)
    const ext = extname(target).toLowerCase()
    const mime = fileTypes[ext]
    const download = /\.(?:docx|pptx|xlsx|zip|pages|numbers|key)$/i.test(target)
    check(info.size <= (mime || download ? 64 : 2) * 1024 * 1024, '文件较大，请在工作目录中打开。', 413)
    const bytes = Buffer.alloc(info.size + 1)
    const { bytesRead } = await handle.read(bytes)
    check(bytesRead === info.size, '文件已变化，请重新打开。', 409)
    const raw = bytes.subarray(0, bytesRead)
    if (!mime && !download) {
      const text = raw.toString('utf8')
      check(!text.includes('\0') && !containsCredential(text), '内容可能包含凭据或不支持预览。', 403)
    }
    return { name: basename(path), mime: mime || (download ? 'application/octet-stream' : 'text/plain'), bytes: raw }
  } finally { await handle.close() }
}
