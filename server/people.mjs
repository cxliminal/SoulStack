import { z } from 'zod'
import { check, one } from './db.mjs'
import { fieldPatch } from './person-fields.mjs'
import { relationTypeFields, attachRelationType } from './relation-types.mjs'

const detail = z.string().trim().max(200)
const description = z.string().trim().max(4000)
const endpoint = z.uuid().toLowerCase()
export const personFields = z.strictObject({
  title: z.string().trim().min(1).max(100),
  organization: detail,
  jobTitle: detail,
  phone: detail,
  email: detail,
  handle: detail,
  customFields: fieldPatch,
  description,
})
export const relationFields = z.strictObject({
  ...relationTypeFields,
  fromId: endpoint.nullable(),
  toId: endpoint,
  description,
})

export const relationProjection = `SELECT t.*, rt.archived AS "typeArchived", rt.version AS "typeVersion",
  coalesce(a.title,'我') AS "fromName",b.title AS "toName",
  (a."deletedAt" IS NOT NULL OR b."deletedAt" IS NOT NULL) AS hidden
  FROM relations t JOIN relation_types rt ON rt.id=t."typeId"
  LEFT JOIN people a ON a.id=t."fromId" JOIN people b ON b.id=t."toId"`

export function validateEndpoints({ fromId, toId }) {
  check(toId, '请选择要关联的联系人。')
  check(fromId !== toId, '请选择两位不同的联系人。')
}

export async function checkRelation(db, before, changes) {
  const { fromId = null, toId, title } = { ...before, ...changes }
  validateEndpoints({ fromId, toId })
  const ids = fromId ? [fromId, toId] : [toId]
  const people = await db.query('SELECT id FROM people WHERE id=ANY($1::uuid[]) AND "deletedAt" IS NULL', [
    ids,
  ])
  check(people.rowCount === ids.length, '联系人已删除或不存在。请先恢复联系人或重新选择。', 409)
  const duplicate = await one(
    db,
    `SELECT id FROM relations WHERE "deletedAt" IS NULL AND id IS DISTINCT FROM $4
    AND least("fromId","toId")=least($1::uuid,$2::uuid) AND greatest("fromId","toId")=greatest($1::uuid,$2::uuid)
    AND lower(btrim(title))=lower(btrim($3)) LIMIT 1`,
    [fromId, toId, title, before?.id],
  )
  check(!duplicate, '这两人之间已记录相同关系，请编辑已有关系。', 409)
  await attachRelationType(db, before, changes)
}

// An explicit permanent deletion also retires each affected edge. Keep the
// names in its receipt so the history is readable after the endpoints go away.
export async function purgePersonRelations(db, id) {
  await db.query(
    `INSERT INTO receipts(actor,kind,op,"targetId",title,before)
    SELECT 'manual','relation','purge',r.id,r.title,to_jsonb(r)||jsonb_build_object('kind','relation','purgedWith',$1::uuid)
    FROM (${relationProjection}) r WHERE r."fromId"=$1 OR r."toId"=$1`,
    [id],
  )
  await db.query('DELETE FROM relations WHERE "fromId"=$1 OR "toId"=$1', [id])
}
