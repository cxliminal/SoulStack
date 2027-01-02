import { cleanupOrphanAttachments } from './attachments.mjs'
import { z } from 'zod'
import { check, one } from './db.mjs'

const uuid = z.uuid()
const noteKinds = ['note', 'progress', 'decision', 'blocker', 'review']
const attachmentIdList = z.array(z.uuid().toLowerCase())

function validUrl(raw) {
  const value = String(raw || '').trim()
  if (!value || value.length > 2048) return null
  if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i.test(value) && !/^https?:\/\//i.test(value)) return null
  const normalized = /^https?:\/\//i.test(value) ? value : 'https://' + value
  try {
    const parsed = new URL(normalized)
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) return null
    return parsed.toString().length <= 2048 ? parsed.toString() : null
  } catch {
    return null
  }
}

async function requireTask(db, taskId) {
  check(uuid.safeParse(taskId).success, '待办编号无效。')
  const task = await one(db, 'SELECT id, "deletedAt" FROM tasks WHERE id = $1', [taskId])
  check(task, '未找到该待办。', 404)
  check(!task.deletedAt, '该待办在回收站中，请先恢复后再编辑。', 409)
  return task
}

export async function taskDetails(db, taskId) {
  check(uuid.safeParse(taskId).success, '待办编号无效。')
  const task = await one(db, 'SELECT id FROM tasks WHERE id = $1', [taskId])
  check(task, '未找到该待办。', 404)
  const subtasks = await db.query(
    `SELECT id, "taskId", title, done, ordinal, version, "completedAt", "createdAt"
     FROM task_subtasks WHERE "taskId" = $1 ORDER BY ordinal ASC, "createdAt" ASC, id`,
    [taskId],
  )
  const notes = await db.query(
    `SELECT n.id, n."taskId", n.kind, n.content, n.pinned, n.version, n."createdAt", n."updatedAt",
       COALESCE(
         (SELECT json_agg(json_build_object('id', a.id, 'path', a.path, 'size', a.size) ORDER BY link.ordinal, link."createdAt")
          FROM task_note_attachments link
          JOIN attachments a ON a.id = link."attachmentId"
          WHERE link."noteId" = n.id),
         '[]'::json
       ) AS attachments
     FROM task_notes n WHERE n."taskId" = $1 ORDER BY n.pinned DESC, n."createdAt" DESC, n.id`,
    [taskId],
  )
  const links = await db.query(
    `SELECT id, "taskId", title, url, note, "createdAt"
     FROM task_links WHERE "taskId" = $1 ORDER BY "createdAt" DESC, id`,
    [taskId],
  )
  const people = await db.query(
    `SELECT tp."taskId", tp."personId", tp.role, tp."createdAt",
      p.title AS name, p.organization, p."jobTitle", p."deletedAt"
     FROM task_people tp
     JOIN people p ON p.id = tp."personId"
     WHERE tp."taskId" = $1
     ORDER BY tp."createdAt" ASC`,
    [taskId],
  )
  const focusSessions = await db.query(
    `SELECT id, mode, "focusMode", status, label, "focusMinutes", "completedRounds", "elapsedSeconds", "startedAt", "endedAt"
     FROM focus_sessions
     WHERE "taskId" = $1
     ORDER BY "startedAt" DESC LIMIT 20`,
    [taskId],
  )
  const meetings = await db.query(
    `SELECT m.id, m.title, m.status, m.language, m."startedAt", m."endedAt", m."durationSeconds",
            m.notes, m.summary, m.version,
       (SELECT count(*)::int FROM meeting_audios a WHERE a."meetingId" = m.id) AS "audioCount",
       (SELECT count(*)::int FROM meeting_segments g WHERE g."meetingId" = m.id) AS "segmentCount"
     FROM meetings m
     WHERE m."taskId" = $1 AND m."deletedAt" IS NULL
     ORDER BY m."startedAt" DESC, m.id`,
    [taskId],
  )
  const { totalFocusSeconds } = await one(
    db,
    `SELECT coalesce(sum("elapsedSeconds"),0)::float8 AS "totalFocusSeconds"
     FROM focus_sessions WHERE "taskId"=$1 AND status='completed'`,
    [taskId],
  )
  return {
    taskId,
    subtasks: subtasks.rows,
    notes: notes.rows,
    links: links.rows,
    people: people.rows,
    focusSessions: focusSessions.rows,
    meetings: meetings.rows,
    totalFocusSeconds,
  }
}

export async function appendSubtask(db, taskId, title) {
  await requireTask(db, taskId)
  const clean = typeof title === 'string' ? title.trim() : ''
  check(clean.length >= 1 && clean.length <= 300, '子步骤内容需在 1 到 300 个字符之间。')
  return one(
    db,
    `INSERT INTO task_subtasks("taskId", title, ordinal)
     SELECT $1::uuid, $2, COALESCE(MAX(ordinal), -1) + 1 FROM task_subtasks WHERE "taskId"=$1
     RETURNING *`,
    [taskId, clean],
  )
}

export async function manageSubtask(db, taskId, body = {}) {
  const { op, id, title, done, direction } = body || {}
  if (op === 'create') {
    await appendSubtask(db, taskId, title)
    return taskDetails(db, taskId)
  }
  await requireTask(db, taskId)
  check(uuid.safeParse(id).success, '子步骤编号无效。')
  const item = await one(db, 'SELECT * FROM task_subtasks WHERE id = $1 AND "taskId" = $2', [id, taskId])
  check(item, '未找到该子步骤。', 404)
  check(body.version === undefined || item.version === body.version, '子步骤已变化，请刷新后再操作。', 409)
  if (op === 'toggle') {
    check(done === undefined || typeof done === 'boolean', '子步骤完成状态无效。')
    const next = done ?? !item.done
    if (next === item.done) return taskDetails(db, taskId)
    await db.query(
      'UPDATE task_subtasks SET version=version+1, done = $1, "completedAt" = $2 WHERE id = $3',
      [next, next ? new Date() : null, id],
    )
    return taskDetails(db, taskId)
  }
  if (op === 'update') {
    const clean = typeof title === 'string' ? title.trim() : ''
    check(clean.length >= 1 && clean.length <= 300, '子步骤内容需在 1 到 300 个字符之间。')
    await db.query('UPDATE task_subtasks SET version=version+1, title = $1 WHERE id = $2', [clean, id])
    return taskDetails(db, taskId)
  }
  if (op === 'reorder') {
    check(['up', 'down'].includes(direction), '移动方向无效。')
    const { rows } = await db.query(
      'SELECT id FROM task_subtasks WHERE "taskId" = $1 ORDER BY ordinal ASC, "createdAt" ASC, id',
      [taskId],
    )
    const idx = rows.findIndex((r) => r.id === id)
    const swap = direction === 'up' ? idx - 1 : idx + 1
    if (idx >= 0 && swap >= 0 && swap < rows.length) {
      const list = rows.map((r) => r.id)
      ;[list[idx], list[swap]] = [list[swap], list[idx]]
      await db.query(
        `UPDATE task_subtasks st SET ordinal = pos.ord-1, version=st.version+1
          FROM unnest($1::uuid[]) WITH ORDINALITY AS pos(id,ord)
          WHERE st.id=pos.id AND st.ordinal<>pos.ord-1`,
        [list],
      )
    }
    return taskDetails(db, taskId)
  }
  if (op === 'delete') {
    await db.query('DELETE FROM task_subtasks WHERE id = $1', [id])
    return taskDetails(db, taskId)
  }
  check(false, '不支持的子步骤操作。')
}

export async function manageNote(db, taskId, body = {}) {
  await requireTask(db, taskId)
  const { op, id, kind = 'note', content = '', pinned, files = [], removeAttachmentIds = [] } = body || {}
  check(pinned === undefined || typeof pinned === 'boolean', '置顶状态无效。')
  check(
    Array.isArray(files) &&
      files.every((file) => typeof file?.path === 'string' && Buffer.isBuffer(file.bytes)),
    '附件数据无效。',
  )
  const parsedRemovals = attachmentIdList.safeParse(removeAttachmentIds)
  check(
    parsedRemovals.success && new Set(parsedRemovals.data).size === parsedRemovals.data.length,
    '请检查需要移除的附件编号。',
  )
  const removedIds = parsedRemovals.data

  if (op === 'create') {
    check(noteKinds.includes(kind), '请选择有效的记录类型。')
    check(!removedIds.length, '新建进展记录时不能移除附件。')
    const clean = typeof content === 'string' ? content.trim() : ''
    check(clean.length <= 8000, '进展记录最多 8000 字。')
    check(clean.length >= 1 || files.length > 0, '请填写进展内容或添加至少一个附件。')
    const created = await one(
      db,
      'INSERT INTO task_notes("taskId", kind, content, pinned) VALUES ($1, $2, $3, $4) RETURNING id',
      [taskId, kind, clean, Boolean(pinned)],
    )
    for (const [i, file] of files.entries()) {
      await db.query(
        `WITH added AS (INSERT INTO attachments(path, content) VALUES ($1, $2) RETURNING id)
         INSERT INTO task_note_attachments("noteId", "attachmentId", ordinal)
         SELECT $3, id, $4 FROM added`,
        [file.path, file.bytes, created.id, i],
      )
    }
    return { ...(await taskDetails(db, taskId)), createdNoteId: created.id }
  }
  check(uuid.safeParse(id).success, '记录编号无效。')
  const item = await one(db, 'SELECT * FROM task_notes WHERE id = $1 AND "taskId" = $2', [id, taskId])
  check(item, '未找到该进展记录。', 404)
  check(body.version === undefined || item.version === body.version, '进展记录已变化，请核对后再操作。', 409)
  if (op === 'update') {
    const nextKind = body.kind === undefined ? item.kind : body.kind
    check(noteKinds.includes(nextKind), '请选择有效的记录类型。')
    const clean = typeof body.content === 'string' ? body.content.trim() : item.content
    check(clean.length <= 8000, '进展记录最多 8000 字。')
    const existingLinks = (
      await db.query('SELECT "attachmentId", ordinal FROM task_note_attachments WHERE "noteId" = $1', [id])
    ).rows
    const existingSet = new Set(existingLinks.map((row) => row.attachmentId))
    check(
      removedIds.every((aid) => existingSet.has(aid)),
      '附件不属于该条进展记录或已移除。',
      409,
    )
    const remainingCount = existingLinks.length - removedIds.length + files.length
    check(clean.length >= 1 || remainingCount > 0, '进展内容和附件不能同时为空。')

    if (removedIds.length) {
      await db.query(
        'DELETE FROM task_note_attachments WHERE "noteId" = $1 AND "attachmentId" = ANY($2::uuid[])',
        [id, removedIds],
      )
      await cleanupOrphanAttachments(db, removedIds)
    }
    const maxOrdinal = existingLinks.reduce((m, row) => Math.max(m, row.ordinal), -1)
    for (const [i, file] of files.entries()) {
      await db.query(
        `WITH added AS (INSERT INTO attachments(path, content) VALUES ($1, $2) RETURNING id)
         INSERT INTO task_note_attachments("noteId", "attachmentId", ordinal)
         SELECT $3, id, $4 FROM added`,
        [file.path, file.bytes, id, maxOrdinal + 1 + i],
      )
    }
    await db.query(
      'UPDATE task_notes SET version=version+1, kind = $1, content = $2, "updatedAt" = now() WHERE id = $3',
      [nextKind, clean, id],
    )
    return taskDetails(db, taskId)
  }
  if (op === 'pin') {
    const next = pinned ?? !item.pinned
    if (next === item.pinned) return taskDetails(db, taskId)
    await db.query(
      'UPDATE task_notes SET version=version+1, pinned = $1, "updatedAt" = now() WHERE id = $2',
      [next, id],
    )
    return taskDetails(db, taskId)
  }
  if (op === 'delete') {
    const linked = (
      await db.query('SELECT "attachmentId" FROM task_note_attachments WHERE "noteId" = $1', [id])
    ).rows.map((r) => r.attachmentId)
    await db.query('DELETE FROM task_notes WHERE id = $1', [id])
    await cleanupOrphanAttachments(db, linked)
    return taskDetails(db, taskId)
  }
  check(false, '不支持的进展记录操作。')
}

export async function manageLink(db, taskId, body = {}) {
  await requireTask(db, taskId)
  const { op, id, title, url, note = '' } = body || {}
  if (op === 'create') {
    const normalizedUrl = validUrl(url)
    check(normalizedUrl, '请输入有效的网页链接（http:// 或 https://）。')
    const cleanTitle = (typeof title === 'string' ? title.trim() : '') || new URL(normalizedUrl).hostname
    check(cleanTitle.length >= 1 && cleanTitle.length <= 200, '链接名称需在 1 到 200 个字符之间。')
    const cleanNote = typeof note === 'string' ? note.trim() : ''
    check(cleanNote.length <= 500, '备注最多 500 字。')
    await db.query('INSERT INTO task_links("taskId", title, url, note) VALUES ($1, $2, $3, $4)', [
      taskId,
      cleanTitle,
      normalizedUrl,
      cleanNote,
    ])
    return taskDetails(db, taskId)
  }
  check(uuid.safeParse(id).success, '链接编号无效。')
  const item = await one(db, 'SELECT * FROM task_links WHERE id = $1 AND "taskId" = $2', [id, taskId])
  check(item, '未找到该链接。', 404)
  if (op === 'delete') {
    await db.query('DELETE FROM task_links WHERE id = $1', [id])
    return taskDetails(db, taskId)
  }
  check(false, '不支持的链接操作。')
}

export async function manageTaskPerson(db, taskId, body = {}) {
  await requireTask(db, taskId)
  const { op, personId, role = '' } = body || {}
  check(uuid.safeParse(personId).success, '联系人编号无效。')
  if (op === 'add' || op === 'update') {
    const person = await one(db, 'SELECT id, "deletedAt" FROM people WHERE id = $1', [personId])
    check(person && !person.deletedAt, '联系人不存在或在回收站中。', 404)
    const cleanRole = typeof role === 'string' ? role.trim() : ''
    check(cleanRole.length <= 60, '角色说明最多 60 字。')
    await db.query(
      `INSERT INTO task_people("taskId", "personId", role) VALUES ($1, $2, $3)
       ON CONFLICT ("taskId", "personId") DO UPDATE SET role = EXCLUDED.role`,
      [taskId, personId, cleanRole],
    )
    return taskDetails(db, taskId)
  }
  if (op === 'remove') {
    await db.query('DELETE FROM task_people WHERE "taskId" = $1 AND "personId" = $2', [taskId, personId])
    return taskDetails(db, taskId)
  }
  check(false, '不支持的联系人关联操作。')
}
