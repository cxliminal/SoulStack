import { z } from 'zod'
import { check, one } from './db.mjs'

const id = z.uuid().toLowerCase()
const version = z.number().int().positive()
const name = z
  .string()
  .normalize('NFKC')
  .trim()
  .min(1)
  .max(60)
  .regex(/[^\p{C}\p{Z}]/u)
  .regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u)
export const relationTypeFields = { title: name, typeId: id, typeVersion: version }

export async function relationTypes(db) {
  return (
    await db.query(`
    SELECT t.id,t.name,t.archived,t.version,count(r.id)::int AS "usageCount",
      count(r.id) FILTER (WHERE coalesce(r."deletedAt",a."deletedAt",b."deletedAt") IS NOT NULL)::int AS "trashedCount"
    FROM relation_types t LEFT JOIN relations r ON r."typeId"=t.id
    LEFT JOIN people a ON a.id=r."fromId" LEFT JOIN people b ON b.id=r."toId"
    GROUP BY t.id ORDER BY t.archived,t."createdAt" DESC,t.name
  `)
  ).rows
}

const byName = (db, title) =>
  one(db, 'SELECT * FROM relation_types WHERE lower(btrim(name))=lower(btrim($1))', [title])

// Resolve old free-text requests and current selections through the same catalog.
// A retired type stays on its original edge, including while that edge is in the trash.
async function resolveType(db, before, changes) {
  const { title, fromId, toId } = { ...before, ...changes }
  const type = await byName(db, title)
  if (changes.typeId || changes.typeVersion)
    check(
      changes.typeId === type?.id && type && (!changes.typeVersion || changes.typeVersion === type.version),
      '关系类型已变化，请重新选择。',
      409,
    )
  if (type?.archived) {
    const unchanged =
      before?.typeId === type.id &&
      ((fromId === before.fromId && toId === before.toId) ||
        (toId === before.fromId && fromId === before.toId))
    check(unchanged, '该关系类型已停用，请先在关系类型管理中启用。', 409)
  }
  return type
}

// Preparing a proposal must not create any shared definitions before approval.
export async function guardRelationType(db, proposal) {
  const { kind, op, changes, before } = proposal
  if (kind !== 'relation' || !['create', 'update'].includes(op)) return
  const type = await resolveType(db, before, changes)
  if (type && changes.title)
    Object.assign(changes, { title: type.name, typeId: type.id, typeVersion: type.version })
}

export async function attachRelationType(db, before, changes) {
  const type =
    (await resolveType(db, before, changes)) ||
    (await one(db, 'INSERT INTO relation_types(name) VALUES($1) RETURNING *', [changes.title]))
  changes.typeId = type.id
  changes.title = type.name
  delete changes.typeVersion
}

const batch = z.strictObject({
  ...relationTypeFields,
  typeId: id.optional(),
  typeVersion: version.optional(),
  fromId: id.nullable(),
  toIds: z.array(id).min(1),
  description: z.string().trim().max(4000).optional(),
})

// The caller opens one write transaction for the batch. Use the ordinary
// mutation path so validation, hidden contacts and receipts have one owner.
export async function createRelations(db, body, mutate) {
  const parsed = batch.safeParse(body)
  check(parsed.success, '请选择联系人并填写有效的关系名称。')
  const { toIds, ...common } = parsed.data
  check(new Set(toIds).size === toIds.length, '另一方不能重复选择同一位联系人。')
  check(!toIds.includes(common.fromId), '请选择不同的联系人。')
  const records = [],
    receipts = []
  for (const toId of toIds) {
    const { record, receipt } = await mutate(db, {
      kind: 'relation',
      op: 'create',
      changes: { ...common, toId },
    })
    records.push(record)
    receipts.push(receipt)
  }
  return { records, receipts }
}

const operation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('create'), name }),
  z.strictObject({ op: z.literal('rename'), id, version, name }),
  z.strictObject({ op: z.enum(['archive', 'restore']), id, version }),
  z.strictObject({ op: z.literal('delete'), id, version, confirm: id }),
])

const snapshot = (t) =>
  t && {
    kind: 'relationType',
    id: t.id,
    title: t.name,
    archived: t.archived,
    version: t.version,
  }

export async function manageRelationType(db, body) {
  const parsed = operation.safeParse(body)
  check(parsed.success, '请检查关系类型名称和操作。')
  const { op, id, version, name, confirm } = parsed.data
  const before = id ? await one(db, 'SELECT * FROM relation_types WHERE id=$1', [id]) : null
  if (id) check(before?.version === version, '关系类型已变化，请刷新后重试。', 409)
  if (name) {
    const existing = await byName(db, name)
    check(
      !existing || existing.id === id,
      existing?.archived ? '同名关系类型已停用，请直接启用。' : '同名关系类型已存在。',
      409,
    )
  }
  let after = null
  if (op === 'create') {
    after = await one(db, 'INSERT INTO relation_types(name) VALUES($1) RETURNING *', [name])
  } else if (op === 'delete') {
    check(confirm === id, '请单独确认删除关系类型。')
    check(
      !(await one(db, 'SELECT 1 FROM relations WHERE "typeId"=$1 LIMIT 1', [id])),
      '仍有关系使用该类型（含回收站），可选择停用。',
      409,
    )
    await db.query('DELETE FROM relation_types WHERE id=$1', [id])
  } else {
    const label = name ?? before.name
    const archived = op === 'rename' ? before.archived : op === 'archive'
    check(before.name !== label || before.archived !== archived, '关系类型没有变化。')
    after = await one(
      db,
      `
      UPDATE relation_types SET name=$2,archived=$3,version=version+1,"updatedAt"=now()
      WHERE id=$1 RETURNING *`,
      [id, label, archived],
    )
    // Invalidate any open editors and pending approvals; never rewrite their historical snapshots.
    await db.query(`UPDATE relations SET title=$2,version=version+1,"updatedAt"=now() WHERE "typeId"=$1`, [
      id,
      label,
    ])
  }
  const receipt = await one(
    db,
    `
    INSERT INTO receipts(actor,kind,op,"targetId",title,before,after)
    VALUES('manual','relationType',$1,$2,$3,$4,$5) RETURNING id,actor,kind,op,"targetId",title,"createdAt"`,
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
