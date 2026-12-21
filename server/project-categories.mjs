import { z } from 'zod'
import { buildCategoryTree, isDescendant } from '../shared/project-categories.mjs'
import { check, one } from './db.mjs'

export const PROJECT_CATEGORY_COLORS = [
  '#6e60ea',
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#ec4899',
  '#8b5cf6',
  '#06b6d4',
  '#84cc16',
  '#64748b',
]

const id = z.uuid().toLowerCase()
const version = z.number().int().positive()
const name = z
  .string()
  .normalize('NFKC')
  .trim()
  .min(1)
  .max(40)
  .regex(/[^\p{C}\p{Z}]/u)
  .regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u)
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)

const operation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('create'), name, color: color.optional(), parentId: id.nullable().optional() }),
  z.strictObject({
    op: z.literal('update'),
    id,
    version,
    name: name.optional(),
    color: color.optional(),
    parentId: id.nullable().optional(),
  }),
  z.strictObject({
    op: z.literal('move'),
    id,
    version,
    parentId: id.nullable(),
    ordinal: z.number().int().min(0).max(10000).optional(),
  }),
  z.strictObject({ op: z.enum(['archive', 'restore']), id, version }),
  z.strictObject({ op: z.literal('delete'), id, version, confirm: id }),
])

const snapshot = (c) =>
  c && {
    kind: 'projectCategory',
    id: c.id,
    title: c.name,
    color: c.color,
    parentId: c.parentId || null,
    ordinal: c.ordinal ?? 0,
    archived: c.archived,
    version: c.version,
  }

async function rawCategories(db) {
  return (
    await db.query(`
      SELECT c.id, c.name, c.color, c."parentId", c.ordinal, c.archived, c.version,
        count(p.id)::int AS "usageCount",
        count(p.id) FILTER (WHERE p."deletedAt" IS NOT NULL)::int AS "trashedCount",
        (SELECT count(*)::int FROM project_categories ch WHERE ch."parentId"=c.id) AS "childCount"
      FROM project_categories c
      LEFT JOIN projects p ON p."categoryId"=c.id
      GROUP BY c.id
      ORDER BY c.archived ASC, c.ordinal ASC, c."createdAt" ASC, c.name ASC
    `)
  ).rows
}

export async function projectCategories(db) {
  const rows = await rawCategories(db)
  const { flat, byId } = buildCategoryTree(rows)
  return flat.map((n) => {
    const scopeIds = [n.id, ...n.descendantIds]
    const totalUsageCount = scopeIds.reduce((sum, cid) => sum + (byId.get(cid)?.usageCount || 0), 0)
    return {
      id: n.id,
      name: n.name,
      color: n.color,
      parentId: n.parentId,
      ordinal: n.ordinal,
      archived: n.archived,
      version: n.version,
      usageCount: n.usageCount,
      trashedCount: n.trashedCount,
      childCount: n.childCount,
      depth: n.depth,
      path: n.path,
      totalUsageCount,
    }
  })
}

export async function categoryPathMap(db) {
  const list = await projectCategories(db)
  return new Map(list.map((c) => [c.id, c]))
}

export async function checkProjectCategory(db, before, data) {
  if (data.categoryId === undefined || data.categoryId === null) return
  const cat = await one(db, 'SELECT * FROM project_categories WHERE id=$1', [data.categoryId])
  check(cat, '所选项目分类不存在。', 404)
  if (cat.archived) {
    check(before?.categoryId === cat.id, '该项目分类已停用，请先启用或选择其他分类。', 409)
  }
}

async function checkSiblingName(db, parentId, candidateName, excludeId = null) {
  const existing = await one(
    db,
    `SELECT * FROM project_categories
     WHERE COALESCE("parentId", '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($1::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
       AND lower(btrim(name)) = lower(btrim($2))`,
    [parentId || null, candidateName],
  )
  check(
    !existing || existing.id === excludeId,
    existing?.archived ? '同级下同名分类已停用，请直接启用。' : '同级下已存在同名项目分类。',
    409,
  )
}

async function validateParent(db, catId, nextParentId, previousParentId = null) {
  if (!nextParentId) return null
  check(nextParentId !== catId, '不能将分类设为自己的上级。', 409)
  const parent = await one(db, 'SELECT * FROM project_categories WHERE id=$1', [nextParentId])
  check(parent, '所选上级分类不存在。', 404)
  if (parent.archived && nextParentId !== previousParentId) {
    check(false, '所选上级分类已停用，请先启用后再设为上级。', 409)
  }
  if (catId) {
    const all = await rawCategories(db)
    const { byId } = buildCategoryTree(all)
    check(!isDescendant(byId, nextParentId, catId), '不能将分类移动到自身或其下级分类下。', 409)
  }
  return parent
}

async function normalizeSiblings(db, parentId, movedId = null, targetIndex = null) {
  const { rows } = await db.query(
    `SELECT id FROM project_categories
     WHERE COALESCE("parentId", '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($1::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
     ORDER BY ordinal ASC, "createdAt" ASC, name ASC`,
    [parentId || null],
  )
  let ids = rows.map((r) => r.id).filter((x) => x !== movedId)
  if (movedId) {
    const idx =
      targetIndex === null || targetIndex === undefined
        ? ids.length
        : Math.max(0, Math.min(targetIndex, ids.length))
    ids.splice(idx, 0, movedId)
  }
  for (let i = 0; i < ids.length; i++) {
    await db.query('UPDATE project_categories SET ordinal=$2 WHERE id=$1 AND ordinal<>$2', [ids[i], i])
  }
}

export async function manageProjectCategory(db, body) {
  const parsed = operation.safeParse(body)
  check(parsed.success, '请检查项目分类名称、上级、颜色和操作。')
  const { op, id: catId, version: ver, name: nextName, color: nextColor, parentId, ordinal, confirm } = parsed.data
  const before = catId ? await one(db, 'SELECT * FROM project_categories WHERE id=$1', [catId]) : null
  if (catId) check(before?.version === ver, '项目分类已变化，请刷新后重试。', 409)

  let after = null
  if (op === 'create') {
    const targetParentId = parentId ?? null
    const parent = await validateParent(db, null, targetParentId, null)
    await checkSiblingName(db, targetParentId, nextName, null)
    const chosenColor =
      nextColor ||
      parent?.color ||
      PROJECT_CATEGORY_COLORS[
        (await one(db, 'SELECT count(*)::int AS n FROM project_categories')).n % PROJECT_CATEGORY_COLORS.length
      ]
    const nextOrd = (
      await one(
        db,
        `SELECT COALESCE(MAX(ordinal), -1) + 1 AS n FROM project_categories
         WHERE COALESCE("parentId", '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($1::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
        [targetParentId],
      )
    ).n
    after = await one(
      db,
      `INSERT INTO project_categories(name, color, "parentId", ordinal) VALUES ($1, $2, $3, $4) RETURNING *`,
      [nextName, chosenColor, targetParentId, nextOrd],
    )
  } else if (op === 'move') {
    const targetParentId = parentId ?? null
    await validateParent(db, catId, targetParentId, before.parentId)
    if ((before.parentId || null) !== targetParentId) {
      await checkSiblingName(db, targetParentId, before.name, catId)
    }
    const oldParentId = before.parentId || null
    await db.query(
      `UPDATE project_categories SET "parentId"=$2, version=version+1, "updatedAt"=now() WHERE id=$1`,
      [catId, targetParentId],
    )
    if (oldParentId !== targetParentId) {
      await normalizeSiblings(db, oldParentId)
    }
    await normalizeSiblings(db, targetParentId, catId, ordinal)
    after = await one(db, 'SELECT * FROM project_categories WHERE id=$1', [catId])
  } else if (op === 'delete') {
    check(confirm === catId, '请单独确认删除项目分类。')
    check(
      !(await one(db, 'SELECT 1 FROM project_categories WHERE "parentId"=$1 LIMIT 1', [catId])),
      '该分类下仍有下级分类，请先移出或删除下级分类。',
      409,
    )
    check(
      !(await one(db, 'SELECT 1 FROM projects WHERE "categoryId"=$1 LIMIT 1', [catId])),
      '仍有项目使用该分类（含回收站），可先移除关联或选择停用。',
      409,
    )
    await db.query('DELETE FROM project_categories WHERE id=$1', [catId])
    await normalizeSiblings(db, before.parentId || null)
  } else {
    const targetParentId = parentId === undefined ? before.parentId || null : parentId
    const label = nextName ?? before.name
    const col = nextColor ?? before.color
    const archived = op === 'update' ? before.archived : op === 'archive'

    if (targetParentId !== (before.parentId || null)) {
      await validateParent(db, catId, targetParentId, before.parentId)
    }
    if (label !== before.name || targetParentId !== (before.parentId || null)) {
      await checkSiblingName(db, targetParentId, label, catId)
    }
    check(
      before.name !== label ||
        before.color !== col ||
        before.archived !== archived ||
        (before.parentId || null) !== targetParentId,
      '项目分类没有变化。',
    )

    const oldParentId = before.parentId || null
    after = await one(
      db,
      `UPDATE project_categories
       SET name=$2, color=$3, archived=$4, "parentId"=$5, version=version+1, "updatedAt"=now()
       WHERE id=$1 RETURNING *`,
      [catId, label, col, archived, targetParentId],
    )
    if (oldParentId !== targetParentId) {
      await normalizeSiblings(db, oldParentId)
      await normalizeSiblings(db, targetParentId, catId, null)
      after = await one(db, 'SELECT * FROM project_categories WHERE id=$1', [catId])
    }
  }

  const receipt = await one(
    db,
    `INSERT INTO receipts(actor,kind,op,"targetId",title,before,after)
     VALUES ('manual','projectCategory',$1,$2,$3,$4,$5)
     RETURNING id,actor,kind,op,"targetId",title,"createdAt"`,
    [
      !before ? 'create' : !after ? 'purge' : 'update',
      (after || before).id,
      (after || before).name,
      snapshot(before),
      snapshot(after),
    ],
  )
  return { receipt, record: snapshot(after) }
}
