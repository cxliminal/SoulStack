import { z } from 'zod'
import { check, one } from './db.mjs'
import {
  fieldKey,
  fieldNameError,
  normalizeFieldName,
  fieldTypes,
  defaultFieldType,
  fieldValueError,
  splitOptions,
} from '../shared/person-fields.mjs'
import { alertRules, scheduleBirthdays } from './birthdays.mjs'

const id = z.uuid().toLowerCase()
const name = z
  .string()
  .transform(normalizeFieldName)
  .refine((s) => !fieldNameError(s))
const value = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .refine((s) => !s.includes('\0'))
const type = z.enum(Object.keys(fieldTypes))
const options = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[^\0、,，\n\r]+$/u),
  )
  .refine((list) => new Set(list.map(fieldKey)).size === list.length)
const choice = (t) => t === 'single' || t === 'multi'
export const fieldPatch = z
  .array(
    z.strictObject({
      fieldId: id.optional(),
      name,
      value: value.nullable(),
      type: type.optional(),
      options: options.optional(),
      alerts: alertRules.nullable().optional(),
    }),
  )
  .min(1)

export const fieldProjection = `, (
  SELECT json_agg(jsonb_build_object('fieldId',f.id,'name',f.name,'value',v.value,'archived',f.archived,'type',f.type)
    || CASE WHEN f.type='birthday' THEN jsonb_build_object('alerts',coalesce(v.alerts,c.alerts),'useDefault',v.alerts IS NULL)
    ELSE '{}'::jsonb END ORDER BY v."createdAt", f.name, f.id)
  FROM person_field_values v JOIN person_fields f ON f.id=v."fieldId" CROSS JOIN birthday_config c
  WHERE v."personId"=t.id
) AS "customFields"`

export async function fieldDirectory(db) {
  return (
    await db.query(`
    SELECT f.id,f.name,f.type,f.options,f.archived,f.version, count(v."personId")::int AS "usageCount",
      count(p."deletedAt")::int AS "trashedCount"
    FROM person_fields f LEFT JOIN person_field_values v ON v."fieldId"=f.id
    LEFT JOIN people p ON p.id=v."personId"
    GROUP BY f.id ORDER BY f.archived, f."createdAt" DESC, f.name
  `)
  ).rows
}

function choices(preset, extra) {
  const known = new Map(preset.map((s) => [fieldKey(s), s]))
  for (const item of extra) if (!known.has(fieldKey(item))) known.set(fieldKey(item), item)
  return known
}

function checkValue(type, name, value) {
  const err = fieldValueError(type, value)
  check(!err, '「' + name + '」' + err)
}

// Resolve by stable identity and canonical name, without creating anything before approval.
async function resolvePatches(db, patches, previous = []) {
  const keys = patches.map((p) => fieldKey(p.name))
  check(new Set(keys).size === keys.length, '同一联系人不能重复填写同一个字段。')
  const { rows } = await db.query('SELECT * FROM person_fields WHERE canonical=ANY($1::text[])', [keys])
  const byKey = new Map(rows.map((r) => [r.canonical, r]))
  const existing = new Map(previous.map((v) => [v.fieldId, v]))
  return patches.map((patch, i) => {
    const { fieldId, name, value } = patch
    const field = byKey.get(keys[i])
    check(!fieldId || field?.id === fieldId, '字段已更名或删除，请重新选择。', 409)
    const old = existing.get(field?.id)
    check(value !== null || old, '这位联系人未填写该字段，无法移除。', 409)
    check(!field?.archived || old, '该字段已停用，请在字段管理中启用后再添加。', 409)
    const type = field?.type ?? patch.type ?? defaultFieldType(name)
    check(!patch.type || type === patch.type, '字段类型已变化，请重新选择。', 409)
    check(!patch.options?.length || choice(type), '只有单选或多选字段可设置选项。')
    check(patch.alerts === undefined || (type === 'birthday' && value !== null), '只有生日可以设置每年提醒。')
    const resolved = field ? { ...patch, fieldId: field.id, name: field.name } : { ...patch }
    if (value !== null) checkValue(type, resolved.name, value)
    const selected = choice(type) && value !== null ? splitOptions(value) : []
    const known = choices(field?.options || [], [...(patch.options || []), ...selected])
    if (selected.length) resolved.value = selected.map((item) => known.get(fieldKey(item))).join('、')
    return { field, type, old, canonical: keys[i], patch: resolved, options: [...known.values()] }
  })
}

// Snapshot the reminder impact locally, after inference. A new field may have
// appeared or changed type during approval, even on a different contact.
export async function guardFieldPatch(db, p, executing = false) {
  const resolved = await resolvePatches(db, p.changes.customFields, p.before?.customFields)
  const config = await one(db, 'SELECT version,alerts FROM birthday_config')
  const fields = resolved.map(({ type, old, patch, field }) => {
    const item = { type }
    if (type === 'birthday') {
      const enabled = patch.value !== null && !field?.archived
      const inherit = enabled && (!old || old.useDefault)
      item.alerts = enabled ? (inherit ? config.alerts : old.alerts) : []
      if (inherit) item.configVersion = config.version
    }
    return item
  })
  if (executing) {
    if (p.guards.contactFields)
      check(
        fields.every((f, i) => {
          const expected = p.guards.contactFields[i]
          return expected?.type === f.type && expected.configVersion === f.configVersion
        }),
        '字段类型或默认生日提醒已变化，请重新生成提案。',
        409,
      )
  } else {
    p.guards.contactFields = fields
    p.changes.customFields = resolved.map((row) => row.patch)
  }
}

// Bulk writes share the transaction of the contact, including new definitions and options.
export async function savePersonFields(db, personId, patches, previous) {
  const resolved = await resolvePatches(db, patches, previous)
  const additions = resolved.filter((r) => !r.field)
  if (additions.length) {
    const defs = additions.map(({ patch, canonical, type, options }) => ({
      name: patch.name,
      canonical,
      type,
      options,
    }))
    await db.query(
      `INSERT INTO person_fields (name,canonical,type,options)
       SELECT * FROM jsonb_to_recordset($1) AS d(name text,canonical text,type text,options text[])`,
      [JSON.stringify(defs)],
    )
  }
  for (const { field, options } of resolved) {
    if (field && options.length > field.options.length)
      await db.query('UPDATE person_fields SET options=$2,version=version+1,"updatedAt"=now() WHERE id=$1', [
        field.id,
        options,
      ])
  }
  const removed = resolved.filter((r) => r.patch.value === null).map((r) => r.field.id)
  if (removed.length)
    await db.query('DELETE FROM person_field_values WHERE "personId"=$1 AND "fieldId"=ANY($2::uuid[])', [
      personId,
      removed,
    ])
  const saved = resolved.filter((r) => r.patch.value !== null)
  if (!saved.length) return
  const values = saved.map(({ canonical, patch, old }) => ({
    canonical,
    value: patch.value,
    alerts: 'alerts' in patch ? patch.alerts : old?.useDefault ? null : (old?.alerts ?? null),
  }))
  const { rows } = await db.query(
    `INSERT INTO person_field_values ("personId","fieldId",value,alerts)
     SELECT $1,f.id,v.value,v.alerts FROM jsonb_to_recordset($2) v(canonical text,value text,alerts jsonb)
     JOIN person_fields f USING (canonical)
     ON CONFLICT ("personId","fieldId") DO UPDATE SET value=EXCLUDED.value,alerts=EXCLUDED.alerts
     RETURNING "fieldId"`,
    [personId, JSON.stringify(values)],
  )
  if (saved.some((r) => r.type === 'birthday')) {
    const birthdays = await db.query(
      "SELECT id FROM person_fields WHERE id=ANY($1::uuid[]) AND type='birthday'",
      [rows.map((r) => r.fieldId)],
    )
    for (const { id } of birthdays.rows) await scheduleBirthdays(db, { personId, fieldId: id })
  }
}

const target = { id, version: z.number().int().positive() }
const operation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('create'), name, type: type.optional(), options: options.optional() }),
  z.strictObject({ op: z.literal('configure'), ...target, type, options: options.optional() }),
  z.strictObject({ op: z.literal('rename'), ...target, name }),
  z.strictObject({ op: z.enum(['archive', 'restore']), ...target }),
  z.strictObject({ op: z.literal('delete'), ...target, confirm: id }),
])

const snapshot = (f) =>
  f && {
    kind: 'personField',
    id: f.id,
    title: f.name,
    archived: f.archived,
    version: f.version,
    type: f.type,
    options: f.options,
  }

async function configure(db, before, input) {
  const { id, type } = input
  const preset = input.options ?? (choice(type) ? before.options : [])
  const { rows } = await db.query('SELECT value FROM person_field_values WHERE "fieldId"=$1', [id])
  const used = new Map()
  for (const { value } of rows) {
    const error = fieldValueError(type, value)
    check(
      !error,
      '现有内容无法转换为' + fieldTypes[type] + '。请先修改不符合格式的值（含回收站）。' + error,
      409,
    )
    if (choice(type)) for (const item of splitOptions(value)) used.set(fieldKey(item), item)
  }
  const merged = choices(preset, used.values())
  // Converting text may discover new choices. Never silently remove a choice in use.
  if (choice(before.type) && choice(type))
    check(merged.size === preset.length, '有联系人正在使用被移除的选项，请先修改对应内容。', 409)
  const options = [...merged.values()]
  check(type !== before.type || JSON.stringify(options) !== JSON.stringify(before.options), '字段没有变化。')
  if (type !== 'birthday' && before.type === 'birthday')
    await db.query('UPDATE person_field_values SET alerts=NULL WHERE "fieldId"=$1', [id])
  return one(
    db,
    `UPDATE person_fields SET type=$2,options=$3,version=version+1,"updatedAt"=now() WHERE id=$1 RETURNING *`,
    [id, type, options],
  )
}

export async function manageField(db, body) {
  const parsed = operation.safeParse(body)
  check(parsed.success, '请检查字段名称、类型和选项。')
  const { op, id, version, name, confirm } = parsed.data
  const before = id ? await one(db, 'SELECT * FROM person_fields WHERE id=$1', [id]) : null
  if (id) check(before?.version === version, '字段已变化，请刷新后重试。', 409)
  if (name) {
    const duplicate = await one(
      db,
      'SELECT id,archived FROM person_fields WHERE canonical=$1 AND id IS DISTINCT FROM $2',
      [fieldKey(name), id],
    )
    check(!duplicate, duplicate?.archived ? '同名字段已停用，请直接启用。' : '同名字段已存在。', 409)
  }
  const type = parsed.data.type ?? (name && defaultFieldType(name))
  check(!parsed.data.options?.length || choice(type), '只有单选或多选字段可设置选项。')
  let after = null
  if (op === 'create') {
    after = await one(
      db,
      'INSERT INTO person_fields(name,canonical,type,options) VALUES($1,$2,$3,$4) RETURNING *',
      [name, fieldKey(name), type, parsed.data.options ?? []],
    )
  } else if (op === 'delete') {
    check(confirm === id, '请单独确认删除字段。')
    const used = await one(db, 'SELECT 1 FROM person_field_values WHERE "fieldId"=$1 LIMIT 1', [id])
    check(!used, '仍有联系人使用此字段（含回收站），可选择停用。', 409)
    await db.query('DELETE FROM person_fields WHERE id=$1', [id])
  } else {
    if (op === 'configure') after = await configure(db, before, parsed.data)
    else {
      const nextName = name ?? before.name
      const archived = op === 'rename' ? before.archived : op === 'archive'
      check(nextName !== before.name || archived !== before.archived, '字段没有变化。')
      after = await one(
        db,
        `
        UPDATE person_fields SET name=$2,canonical=$3,archived=$4,version=version+1,"updatedAt"=now()
        WHERE id=$1 RETURNING *`,
        [id, nextName, fieldKey(nextName), archived],
      )
    }
    if (before.type !== after.type || before.archived !== after.archived) {
      if (before.type === 'birthday' || after.type === 'birthday')
        await scheduleBirthdays(db, { fieldId: id })
    }
    await db.query(
      `UPDATE people SET version=version+1,"updatedAt"=now()
      WHERE id IN (SELECT "personId" FROM person_field_values WHERE "fieldId"=$1)`,
      [id],
    )
  }
  const receipt = await one(
    db,
    `INSERT INTO receipts(actor,kind,op,"targetId",title,before,after)
    VALUES('manual','personField',$1,$2,$3,$4,$5) RETURNING id,actor,kind,op,"targetId",title,"createdAt"`,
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
