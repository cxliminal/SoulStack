import { z } from 'zod'
import { agentModeIds } from '../shared/agent-modes.mjs'
import { DEFAULT_PROVIDER, providerIds } from '../shared/providers.mjs'
import { check, one } from './db.mjs'
import { validateThreadPlacement } from './thread-sidebar.mjs'
import { DEFAULT_THREAD_TITLE, deriveTitle } from '../shared/thread-title.mjs'

export { DEFAULT_THREAD_TITLE, deriveTitle }
const threadFields = `id, title, provider, "cliSessionId", "cliSessions", "workspaceDirIds",
  "agentMode", "agentEpoch", "nativeActive", "projectId", "sectionId", "pinnedAt", "sidebarRank",
  "createdAt", "updatedAt"`
const sessionIdPattern = /^[A-Za-z0-9._:-]{1,128}$/

export async function threadList(db) {
  const { rows } = await db.query(
    `SELECT ${threadFields},
      stats."turnCount", (t."nativeActive" OR stats.generating) AS running,
      (scheduled_threads.target IS NOT NULL) AS scheduled,
      (SELECT count(*)::int FROM proposals p JOIN conversations c ON c.id = p."conversationId"
       WHERE c."threadId" = t.id AND p.status IN ('pending', 'waiting')) AS "pendingCount",
      last_turn."lastTurnId", last_turn."lastText", last_turn."lastSummary", last_turn."lastStatus",
      COALESCE(last_turn.stamp, t."createdAt") AS "lastActivityAt"
    FROM chat_threads t
    LEFT JOIN (
      SELECT a."targetThreadId" AS target FROM automations a
      WHERE a."deletedAt" IS NULL AND a."targetThreadId" IS NOT NULL
      UNION
      SELECT r."threadId" FROM automation_runs r JOIN automations a ON a.id=r."automationId"
      WHERE a."deletedAt" IS NULL AND r."threadId" IS NOT NULL
    ) scheduled_threads ON scheduled_threads.target = t.id
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS "turnCount", count(*) FILTER (WHERE c.status='generating') > 0 AS generating
      FROM conversations c WHERE c."threadId" = t.id
    ) stats
    LEFT JOIN LATERAL (
      SELECT c.id AS "lastTurnId", c.text AS "lastText", c.summary AS "lastSummary", c.status AS "lastStatus",
        c."createdAt" AS stamp
      FROM conversations c WHERE c."threadId" = t.id
      ORDER BY c."createdAt" DESC, c.id DESC LIMIT 1
    ) last_turn ON true
    WHERE t."archivedAt" IS NULL
    ORDER BY t."updatedAt" DESC, t."createdAt" DESC`,
  )
  return rows
}

// Older versions used archivedAt alone for deletion. Only a deliberate
// archive sets both timestamps and can be opened again. Keep message bodies
// and CLI session data out of the archive listing.
export async function archivedThreadList(db) {
  const { rows } = await db.query(
    `SELECT t.id, t.title, t.provider, t."projectId", t."sectionId", t."pinnedAt", t."createdAt", t."archivedAt",
      stats."turnCount", COALESCE(stats.stamp, t."createdAt") AS "lastActivityAt"
     FROM chat_threads t
     CROSS JOIN LATERAL (
       SELECT count(*)::int AS "turnCount", max(c."createdAt") AS stamp
       FROM conversations c WHERE c."threadId" = t.id
     ) stats
     WHERE t."archivedAt" IS NOT NULL AND t."hiddenAt" IS NOT NULL
     ORDER BY t."archivedAt" DESC, t.id`,
  )
  return rows
}

export async function getThread(db, id) {
  if (!id) return null
  return one(
    db,
    `SELECT ${threadFields}
     FROM chat_threads WHERE id = $1 AND "archivedAt" IS NULL`,
    [id],
  )
}

async function normalizeWorkspaceDirIds(db, ids) {
  if (ids === undefined || ids === null) return null
  check(Array.isArray(ids), '资料目录列表格式无效。')
  const unique = [...new Set(ids)]
  check(unique.length <= 20, '单个对话最多挂载 20 个资料目录。')
  for (const dirId of unique) check(z.uuid().safeParse(dirId).success, '资料目录编号无效。')
  if (!unique.length) return []
  const { rows } = await db.query('SELECT id FROM workspace_dirs WHERE id = ANY($1::uuid[])', [unique])
  check(rows.length === unique.length, '包含不存在或已删除的本地资料目录，请刷新后重试。', 404)
  return unique
}

export async function createThread(
  db,
  { title, provider, workspaceDirIds, agentMode = 'readonly', projectId, sectionId } = {},
) {
  check(agentModeIds.includes(agentMode), '请选择有效的助手模式。')
  const chosenProvider = provider === undefined ? null : provider
  if (chosenProvider !== null) check(providerIds.includes(chosenProvider), '请选择有效的 AI 引擎。')
  let resolvedProvider = chosenProvider
  if (!resolvedProvider) {
    const def = await one(db, 'SELECT provider FROM model_defaults WHERE singleton')
    resolvedProvider = providerIds.includes(def?.provider) ? def.provider : DEFAULT_PROVIDER
  }
  const cleanTitle =
    title === undefined
      ? DEFAULT_THREAD_TITLE
      : String(title || '')
          .replace(/\s+/g, ' ')
          .trim()
  check(cleanTitle.length >= 1 && cleanTitle.length <= 80, '对话名称需在 1 到 80 个字符之间。')
  const dirs = await normalizeWorkspaceDirIds(db, workspaceDirIds)
  const placement = await validateThreadPlacement(db, { projectId, sectionId })
  return one(
    db,
    `INSERT INTO chat_threads (title, provider, "workspaceDirIds", "agentMode", "projectId", "sectionId")
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${threadFields}`,
    [cleanTitle, resolvedProvider, dirs, agentMode, placement.projectId, placement.sectionId],
  )
}

export async function assertThreadIdle(db, id) {
  const thread = await one(db, 'SELECT "nativeActive" FROM chat_threads WHERE id=$1', [id])
  check(!thread?.nativeActive, '请先结束此对话的原生 Agent 会话。', 409)
  const busy = await one(
    db,
    `SELECT 1 FROM conversations WHERE "threadId"=$1 AND status='generating' LIMIT 1`,
    [id],
  )
  check(!busy, '当前对话仍在生成中，请稍后再试。', 409)
}

export async function ensureThreadForTurn(
  db,
  { threadId = null, reuseFrom = null, text = '', hasFiles = false, provider = DEFAULT_PROVIDER },
) {
  if (reuseFrom) {
    check(!hasFiles && z.uuid().safeParse(reuseFrom).success, '重试请直接使用原有附件。')
    const prior = await one(db, 'SELECT "threadId" FROM conversations WHERE id=$1', [reuseFrom])
    check(prior?.threadId, '原对话已不存在。', 404)
    check(!threadId || threadId === prior.threadId, '请在原对话中重试，避免跨对话使用附件。', 409)
    threadId = prior.threadId
  }
  if (!threadId) return createThread(db, { title: deriveTitle(text, hasFiles), provider })
  const existing = await getThread(db, threadId)
  check(existing, '所选对话不存在或已删除。', 404)
  await assertThreadIdle(db, threadId)
  return existing
}

export async function recordThreadTurn(
  db,
  threadId,
  { text = '', hasFiles = false, provider, sessionId } = {},
) {
  const thread = await getThread(db, threadId)
  if (!thread) return null
  const nextTitle = thread.title === DEFAULT_THREAD_TITLE ? deriveTitle(text, hasFiles) : thread.title
  const nextProvider = providerIds.includes(provider) ? provider : thread.provider
  const sessions = { ...(thread.cliSessions || {}) }
  if (typeof sessionId === 'string' && sessionIdPattern.test(sessionId)) {
    sessions[nextProvider] = sessionId
  }
  const activeSession = sessions[nextProvider] || null
  return one(
    db,
    `UPDATE chat_threads
     SET title = $2, provider = $3, "cliSessionId" = $4, "cliSessions" = $5::jsonb, "updatedAt" = now()
     WHERE id = $1
     RETURNING ${threadFields}`,
    [threadId, nextTitle, nextProvider, activeSession, JSON.stringify(sessions)],
  )
}

export async function manageThread(db, id, body = {}) {
  check(z.uuid().safeParse(id).success, '对话编号无效。')
  const { op, title } = body || {}
  if (op === 'restore') {
    const restored = await one(
      db,
      `UPDATE chat_threads SET "archivedAt"=NULL, "hiddenAt"=NULL
       WHERE id=$1 AND "archivedAt" IS NOT NULL AND "hiddenAt" IS NOT NULL
       RETURNING ${threadFields}`,
      [id],
    )
    check(restored, '未找到可恢复的归档对话。', 404)
    return restored
  }
  const existing = await getThread(db, id)
  check(existing, '未找到该对话。', 404)
  if (op === 'rename') {
    const clean = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : ''
    check(clean.length >= 1 && clean.length <= 80, '对话名称需在 1 到 80 个字符之间。')
    return one(
      db,
      `UPDATE chat_threads SET title = $2, "updatedAt" = now() WHERE id = $1
       RETURNING ${threadFields}`,
      [id, clean],
    )
  }
  if (['setWorkspaces', 'reset', 'delete', 'archive', 'setAgentMode'].includes(op))
    await assertThreadIdle(db, id)
  if (op === 'setAgentMode') {
    check(agentModeIds.includes(body.agentMode), '请选择有效的助手模式。')
    check(body.previousEpoch === existing.agentEpoch, '对话权限或资料目录已变化，请刷新后核对。', 409)
    if (body.agentMode === existing.agentMode) return existing
    return one(
      db,
      `UPDATE chat_threads SET "agentMode"=$2, "agentEpoch"=gen_random_uuid(),
          "cliSessionId"=NULL, "cliSessions"='{}'::jsonb, "updatedAt"=now()
        WHERE id=$1 RETURNING ${threadFields}`,
      [id, body.agentMode],
    )
  }
  if (op === 'setWorkspaces') {
    const dirs = await normalizeWorkspaceDirIds(db, body.workspaceDirIds)
    const same = (a, b) =>
      a === null || b === null
        ? a === b
        : Array.isArray(a) && a.length === b.length && b.every((id) => a.includes(id))
    const current = existing.workspaceDirIds ?? null
    check(
      body.previousWorkspaceDirIds === undefined || same(body.previousWorkspaceDirIds, current),
      '此对话的资料目录已在其他页面修改，请刷新后核对。',
      409,
    )
    const changed = !same(dirs, current)
    return one(
      db,
      `UPDATE chat_threads
       SET "workspaceDirIds" = $2,
           "agentEpoch" = CASE WHEN $3 THEN gen_random_uuid() ELSE "agentEpoch" END,
           "cliSessionId" = CASE WHEN $3 THEN NULL ELSE "cliSessionId" END,
           "cliSessions" = CASE WHEN $3 THEN '{}'::jsonb ELSE "cliSessions" END,
           "updatedAt" = now()
       WHERE id = $1
       RETURNING ${threadFields}`,
      [id, dirs, changed],
    )
  }
  if (op === 'reset') {
    return one(
      db,
      `UPDATE chat_threads SET "agentEpoch"=gen_random_uuid(), "cliSessionId" = NULL, "cliSessions" = '{}'::jsonb, "updatedAt" = now() WHERE id = $1
       RETURNING ${threadFields}`,
      [id],
    )
  }
  if (op === 'delete' || op === 'archive') {
    const action = op === 'archive' ? '归档' : '删除'
    const pending = await one(
      db,
      `SELECT 1 FROM proposals p
       JOIN conversations c ON c.id = p."conversationId"
       WHERE c."threadId" = $1 AND p.status IN ('pending', 'waiting') LIMIT 1`,
      [id],
    )
    check(!pending, `此对话还有待审批提案，请先处理后再${action}。`, 409)
    const bound = await one(
      db,
      `SELECT name FROM automations WHERE "targetThreadId"=$1 AND "deletedAt" IS NULL LIMIT 1`,
      [id],
    )
    check(!bound, `请先在定时任务「${bound?.name}」中解除对话绑定，再${action}。`, 409)
    if (op === 'archive') {
      await db.query('UPDATE chat_threads SET "archivedAt"=now(), "hiddenAt"=now() WHERE id=$1', [id])
      return { id, archived: true }
    }
    const turns = await one(db, 'SELECT count(*)::int AS count FROM conversations WHERE "threadId" = $1', [
      id,
    ])
    if (!turns?.count) {
      await db.query('DELETE FROM chat_threads WHERE id = $1', [id])
    } else {
      await db.query('UPDATE chat_threads SET "archivedAt" = now() WHERE id = $1', [id])
    }
    return { id, deleted: true }
  }
  check(false, '不支持的对话操作。')
}
