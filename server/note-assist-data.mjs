import { z } from 'zod'
import { check, one } from './db.mjs'
import { containsCredential } from './attachment-privacy.mjs'
import { localOnly } from '../shared/attachments.mjs'
import { extract } from './extract.mjs'
import { parseNote } from '../shared/note-document.mjs'
import { agentNote, agentMarkdown, pickerIds } from './note-retrieval.mjs'

// SQL counterpart of meetingLocalOnly. Check both the picker and the final
// source lookup, even when a caller already has a valid segment UUID.
const agentMeeting = `(m."speechOptions"->'localOnly'='false'::jsonb OR (
  NOT (m."speechOptions" ? 'localOnly') AND m.status NOT IN ('recording', 'paused')
  AND NOT EXISTS (SELECT 1 FROM meeting_audios a WHERE a."meetingId"=m.id)
))`
const conflict = '资料、版本或授权已变化。请重新选择来源后再提问。'
const confidential = '所选资料可能含敏感信息，已阻止发送。'
const ver = z.int().positive()
const pos = z.int().nonnegative()
const kind = z.enum(['note', 'task', 'project', 'segment', 'asset'])
export const planSchema = z
  .strictObject({
    epoch: z.uuid(),
    sources: z
      .array(
        z.strictObject({
          id: z.uuid(),
          kind,
          version: ver,
          // Only the active note may be narrowed to a text selection or heading.
          section: ver.optional(),
          selection: z.strictObject({ from: pos, to: ver }).optional(),
          offset: pos.optional(),
        }),
      )
      .min(1)
      .max(12),
  })
  .refine(
    ({ sources }) =>
      sources[0].kind === 'note' &&
      new Set(sources.map((s) => s.id)).size === sources.length &&
      sources.every((s, i) => (!s.selection && !s.section) || (i === 0 && !(s.selection && s.section))) &&
      sources.filter((s) => s.kind === 'asset').length <= 3,
  )

export function parsed(schema, body) {
  const result = schema.safeParse(body)
  check(result.success, '请核对所选范围、资料数量和输入内容。')
  return result.data
}
async function permission(db, epoch) {
  const library = await one(db, 'SELECT epoch,"agentEnabled" FROM note_library WHERE singleton')
  check(library?.agentEnabled && library.epoch === epoch, conflict, 409)
}
function time(ms) {
  return Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0')
}

// The picker is local. It returns identifiers, names, and timestamps only, never
// an implicit bundle of all associated records or files.
export async function choices(db, body) {
  const {
    epoch,
    id,
    query = '',
    type,
    skip = 0,
  } = parsed(
    z.strictObject({
      epoch: z.uuid(),
      id: z.uuid(),
      type: z.enum(['project', 'task', 'segment', 'linked', 'matches']),
      query: z.string().max(160).optional(),
      skip: pos.optional(),
    }),
    body,
  )
  await permission(db, epoch)
  check(await agentNote(db, id), conflict, 409)
  if (type === 'matches') return { items: await pickerIds(db, query) }
  if (type === 'linked') {
    const { rows } = await db.query(`SELECT r."noteId" AS id,r.route FROM note_relations r
     JOIN note_pages n ON n.id=r."noteId" WHERE n."deletedAt" IS NULL AND "agentAllowed" AND NOT sensitive
       AND r.route LIKE 'project/%'`)
    return { items: rows }
  }
  const sql =
    type === 'segment'
      ? `SELECT s.id,m.id as "meetingId",m.version,m.title,s."startMs",left(s.text,80) AS quote
    FROM meeting_segments s JOIN meetings m ON m.id=s."meetingId"
    WHERE m."deletedAt" IS NULL AND ${agentMeeting} AND (strpos(lower(m.title),lower($1))>0 OR strpos(lower(s.text),lower($1))>0)
    ORDER BY m."startedAt" DESC,s."startMs",s.id`
      : `SELECT id,title,version FROM ${type === 'project' ? 'projects' : 'tasks'}
     WHERE "deletedAt" IS NULL AND strpos(lower(title),lower($1))>0 ORDER BY "updatedAt" DESC,id`
  const { rows } = await db.query(sql + ' LIMIT 41 OFFSET $2', [query, skip])
  const items = rows
    .slice(0, 40)
    .filter((r) => !containsCredential(r.title) && !containsCredential(r.quote))
    .map((r) => ({
      id: r.id,
      version: r.version,
      kind: type,
      path: r.title + (type === 'segment' ? ' · ' + time(r.startMs) + ' ' + r.quote : ''),
    }))
  return { items, more: rows.length > 40 }
}

function sectionAt(doc, line) {
  const { headings } = parseNote(doc)
  const current = headings.find((h) => h.line === line)
  check(current, '所选章节已变更。', 409)
  const next = headings.find((h) => h.line > line && h.level <= current.level)
  return doc
    .split('\n')
    .slice(line - 1, next ? next.line - 1 : undefined)
    .join('\n')
}

async function readSource(db, spec, full) {
  const { kind, id, version, selection, section } = spec
  if (kind === 'note') {
    const row = await agentNote(db, id, selection)
    check(row?.version === version, conflict, 409)
    const text = section ? sectionAt(row.markdown, section) : row.markdown
    return { path: row.path, text, line: section || row.selectionLine || 1 }
  }
  if (kind === 'asset') {
    const row = await one(
      db,
      `SELECT path,size, "createdAt" ${full ? ', content' : ''} FROM note_assets WHERE id=$1 AND size<=16777216`,
      [id],
    )
    check(
      row && !localOnly(row.path) && !containsCredential(row.path),
      '请使用不含敏感信息且小于 16 MB 的附件。',
      409,
    )
    // Asset bytes are immutable. A reimport receives a new UUID.
    const meta = { path: row.path, stamp: row.createdAt, label: '笔记附件' }
    if (!full) return meta
    const data = await extract({ path: row.path, bytes: row.content })
    check(data.mode === 'text', data.note || '该附件无法提取文字，仅支持文本、PDF 和 Office 文档。')
    check(!containsCredential(data.text), confidential)
    return { ...meta, text: agentMarkdown(data.text), extraction: data.note }
  }
  if (kind === 'segment') {
    const row = await one(
      db,
      `SELECT m.id,m.title,m.version,s.text,s."startMs",s."updatedAt"
       FROM meeting_segments s JOIN meetings m ON m.id=s."meetingId"
       WHERE s.id=$1 AND m."deletedAt" IS NULL AND ${agentMeeting}`,
      [id],
    )
    check(row?.version === version, conflict, 409)
    check(!containsCredential(row.title) && !containsCredential(row.text), confidential)
    return {
      path: row.title,
      route: 'meetings/' + row.id + '/' + id,
      label: '发言 ' + time(row.startMs),
      stamp: row.updatedAt,
      text: row.text,
    }
  }
  const row = await one(
    db,
    `SELECT version,title,description,status,"dueDate",${kind === 'project' ? 'goal' : '"planDate"'}
     FROM ${kind === 'project' ? 'projects' : 'tasks'} WHERE id=$1 AND "deletedAt" IS NULL`,
    [id],
  )
  check(row?.version === version, conflict, 409)
  const text = [
    row.goal,
    row.description,
    '状态 ' + row.status,
    row.planDate && '计划 ' + row.planDate,
    row.dueDate && '截止 ' + row.dueDate,
  ]
    .filter(Boolean)
    .join('\n')
  check(!containsCredential(row.title) && !containsCredential(text), confidential)
  return { path: row.title, text, route: kind + '/' + id, label: kind === 'task' ? '待办' : '项目' }
}

export async function prepareAssist(db, plan) {
  await permission(db, plan.epoch)
  const limit = Math.min(32000, Math.floor(60000 / plan.sources.length))
  const notes = [],
    sources = []
  for (const spec of plan.sources) {
    const { id, kind, version, offset = 0 } = spec
    const { text, line = 1, ...meta } = await readSource(db, spec, true)
    check(offset <= text.length, '资料长度已变化。', 409)
    let end = Math.min(offset + limit, text.length)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--
    const fragment = text.slice(offset, end).toWellFormed()
    const firstLine = line + text.slice(0, offset).split('\n').length - 1
    const lastLine = firstLine + fragment.split('\n').length - 1
    const source = {
      ...meta,
      id,
      kind,
      version,
      epoch: plan.epoch,
      line: firstLine,
      firstLine,
      lastLine,
      truncated: offset > 0 || end < text.length || !!meta.extraction,
      length: fragment.length,
      total: text.length,
      offset,
      next: end < text.length ? end : null,
    }
    sources.push(source)
    notes.push({
      id,
      path: meta.path,
      kind,
      version,
      line: firstLine,
      firstLine,
      text: fragment,
      truncated: source.truncated,
      ...(meta.label ? { label: meta.label } : {}),
    })
  }
  return { notes, sources }
}

export async function verifyAssist(db, sources) {
  check(sources.length && sources[0].kind === 'note', conflict, 409)
  await permission(db, sources[0].epoch)
  for (const ref of sources) {
    const item = await readSource(db, ref, false)
    check(item.path === ref.path && item.stamp === ref.stamp, conflict, 409)
  }
}
