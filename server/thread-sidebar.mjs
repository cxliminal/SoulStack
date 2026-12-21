import { z } from 'zod'
import { check, one } from './db.mjs'

const uuid = z.uuid().toLowerCase()
const ids = z
  .array(uuid)
  .nonempty()
  .refine((value) => value.length === new Set(value).size)
const placement = z.object({
  projectId: uuid.nullish(),
  sectionId: uuid.nullish(),
})
const title = z
  .string()
  .transform((v) => v.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(60)
      .regex(/^[^\u0000-\u001f]+$/),
  )
const action = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('createSection'), title }),
  z.strictObject({ op: z.literal('renameSection'), id: uuid, title }),
  z.strictObject({ op: z.literal('removeSection'), id: uuid }),
  z.strictObject({ op: z.literal('addProject'), id: uuid }),
  z.strictObject({ op: z.literal('removeProject'), id: uuid }),
  z.strictObject({
    op: z.literal('place'),
    id: uuid.optional(),
    ids: ids.optional(),
    pinned: z.boolean().optional(),
    ...placement.shape,
  }),
  z.strictObject({ op: z.literal('order'), kind: z.enum(['sections', 'projects', 'threads']), ids }),
])

// New groups are immediately visible above existing groups. New conversations
// follow any manually ordered threads. Activity never disturbs these positions.
const groupOrder = 's."sidebarRank" NULLS FIRST, s."createdAt" DESC, s.id'
const threadOrder = 's."sidebarRank" NULLS LAST, s."createdAt" DESC, s.id'

export async function threadSidebar(db) {
  return one(
    db,
    `SELECT
    (SELECT COALESCE(json_agg(json_build_object('id',s.id,'title',s.title) ORDER BY ${groupOrder}), '[]')
     FROM chat_sections s) AS sections,
    ARRAY(SELECT s.id FROM chat_sidebar_projects s JOIN projects p ON p.id=s.id
          WHERE p."deletedAt" IS NULL ORDER BY ${groupOrder}) AS "projectIds",
    ARRAY(SELECT s.id FROM chat_threads s WHERE s."archivedAt" IS NULL ORDER BY ${threadOrder}) AS "threadIds"`,
  )
}

// Called by thread creation and moves, inside the same write transaction. No
// project file, workspace grant, or assistant permission is inherited here.
export async function validateThreadPlacement(db, input) {
  const parsed = placement.safeParse(input)
  check(parsed.success, '请选择有效的项目或分区。')
  const { projectId = null, sectionId = null } = parsed.data
  if (sectionId) {
    const section = await one(db, 'SELECT id FROM chat_sections WHERE id=$1', [sectionId])
    check(section, '分区不存在或已被移除。', 404)
  }
  if (projectId) {
    const project = await one(db, 'SELECT id FROM projects WHERE id=$1 AND "deletedAt" IS NULL', [projectId])
    check(project, '项目不存在或已在回收站。', 404)
    await db.query('INSERT INTO chat_sidebar_projects (id) VALUES ($1) ON CONFLICT DO NOTHING', [projectId])
  }
  return { projectId, sectionId }
}

async function placeThreads(db, change) {
  const { id, ids, pinned, sectionId, projectId } = change
  check(Boolean(id) !== Boolean(ids), '请选择要整理的对话。')
  check(pinned !== undefined || projectId !== undefined || sectionId !== undefined, '请选择对话的整理方式。')
  const selected = ids ?? [id]
  const active = await db.query(
    'SELECT id FROM chat_threads WHERE id=ANY($1::uuid[]) AND "archivedAt" IS NULL',
    [selected],
  )
  check(active.rowCount === selected.length, '所选对话已归档或删除，请刷新后重试。', 409)
  await validateThreadPlacement(db, change)
  await db.query(
    `UPDATE chat_threads SET
       "projectId"=CASE WHEN $2 THEN $3 ELSE "projectId" END,
       "sectionId"=CASE WHEN $4 THEN $5 ELSE "sectionId" END,
       "pinnedAt"=CASE WHEN $6 THEN COALESCE("pinnedAt", now()) WHEN NOT $6 THEN NULL ELSE "pinnedAt" END
     WHERE id=ANY($1::uuid[]) AND "archivedAt" IS NULL`,
    [selected, projectId !== undefined, projectId, sectionId !== undefined, sectionId, pinned],
  )
  return { ids: selected }
}

// Reassign just the occupied slots of a filtered/grouped list. Other threads,
// including archived ones, keep their relative positions and can be restored.
async function reorder(db, { kind, ids }) {
  const table = { sections: 'chat_sections', projects: 'chat_sidebar_projects', threads: 'chat_threads' }[
    kind
  ]
  const source = {
    sections: 'SELECT s.id, true AS visible FROM chat_sections s',
    projects:
      'SELECT s.id, p."deletedAt" IS NULL AS visible FROM chat_sidebar_projects s JOIN projects p ON p.id=s.id',
    threads:
      'SELECT s.id, s."archivedAt" IS NULL AS visible FROM chat_threads s WHERE s."archivedAt" IS NULL OR s."hiddenAt" IS NOT NULL',
  }[kind]
  const { rows } = await db.query(`${source} ORDER BY ${kind === 'threads' ? threadOrder : groupOrder}`)
  const requested = new Set(ids)
  let index = 0
  const order = rows.map(({ id, visible }) => (visible && requested.has(id) ? ids[index++] : id))
  check(index === ids.length, '排序列表已变化，请刷新后重试。', 409)
  await db.query(
    `UPDATE ${table} s SET "sidebarRank"=pos.ord
     FROM unnest($1::uuid[]) WITH ORDINALITY AS pos(id,ord)
     WHERE s.id=pos.id AND s."sidebarRank" IS DISTINCT FROM pos.ord`,
    [order],
  )
  return { ok: true }
}

export async function manageThreadSidebar(db, body) {
  const parsed = action.safeParse(body)
  check(
    parsed.success,
    parsed.error?.issues.some((issue) => issue.path[0] === 'title')
      ? '分区名称需在 1 到 60 个字符之间。'
      : '请检查对话列表操作和所选内容。',
  )
  const { op, id, title } = parsed.data
  if (op === 'place') return placeThreads(db, parsed.data)
  if (op === 'order') return reorder(db, parsed.data)
  if (op === 'addProject') {
    await validateThreadPlacement(db, { projectId: id })
    return { id }
  }
  if (op === 'removeProject') {
    const used = await one(
      db,
      `SELECT count(*) FILTER (WHERE "archivedAt" IS NULL)::int AS active,
              count(*) FILTER (WHERE "hiddenAt" IS NOT NULL)::int AS archived
       FROM chat_threads WHERE "projectId"=$1`,
      [id],
    )
    check(!used.active, `请先移出项目中的 ${used.active} 个对话。`, 409)
    check(!used.archived, `还有 ${used.archived} 个已归档对话，请在「已归档」中恢复并移出项目。`, 409)
    const removed = await one(db, 'DELETE FROM chat_sidebar_projects WHERE id=$1 RETURNING id', [id])
    check(removed, '项目不在对话列表中。', 404)
    return removed
  }
  if (op === 'removeSection') {
    const removed = await one(db, 'DELETE FROM chat_sections WHERE id=$1 RETURNING id', [id])
    check(removed, '分区不存在或已被移除。', 404)
    return removed
  }
  const duplicate = await one(
    db,
    'SELECT 1 FROM chat_sections WHERE lower(title)=lower($1) AND id IS DISTINCT FROM $2',
    [title, id],
  )
  check(!duplicate, '已有同名分区，请换个名称。', 409)
  if (op === 'createSection')
    return one(db, 'INSERT INTO chat_sections (title) VALUES ($1) RETURNING id, title', [title])
  const renamed = await one(db, 'UPDATE chat_sections SET title=$2 WHERE id=$1 RETURNING id, title', [
    id,
    title,
  ])
  check(renamed, '分区不存在或已被移除。', 404)
  return renamed
}
