import { z } from 'zod'
import { check, one } from './db.mjs'
import { DEFAULT_PROJECT_SORT, PROJECT_SORT_KEYS } from '../shared/project-order.mjs'

const ids = z.array(z.uuid().toLowerCase()).refine((items) => items.length === new Set(items).size)
const update = z
  .strictObject({
    version: z.number().int().nonnegative(),
    pinned: ids.optional(),
    order: ids.optional(),
    sort: z.strictObject({ key: z.enum(PROJECT_SORT_KEYS), dir: z.enum(['asc', 'desc']) }).optional(),
  })
  .refine(({ pinned, order, sort }) => pinned || order || sort)

async function read(db) {
  return (
    (await one(
      db,
      'SELECT version,pinned,manual AS "order",sort FROM project_order_settings WHERE singleton',
    )) ?? { version: 0, pinned: [], order: [], sort: DEFAULT_PROJECT_SORT }
  )
}

function visible(settings, live) {
  const include = (id) => live.has(id)
  return { ...settings, pinned: settings.pinned.filter(include), order: settings.order.filter(include) }
}

export async function projectOrder(db, records) {
  const settings = await read(db)
  if (!settings.pinned.length && !settings.order.length) return settings
  const live = new Set(records.filter((r) => r.kind === 'project' && !r.deletedAt).map((r) => r.id))
  return visible(settings, live)
}

// A reorder replaces only the visible list. A project in the trash keeps
// its place until it is restored or permanently removed.
function replaceLive(previous, next, live) {
  if (!next) return previous
  check(
    next.every((id) => live.has(id)),
    '有项目已移入回收站或不存在，请刷新后重试。',
    409,
  )
  const result = []
  let cursor = 0
  for (const id of previous) {
    if (!live.has(id)) result.push(id)
    else if (cursor < next.length) result.push(next[cursor++])
  }
  return result.concat(next.slice(cursor))
}

// The route runs this inside the same serialized write transaction as project edits.
export async function saveProjectOrder(db, raw) {
  const parsed = update.safeParse(raw)
  check(parsed.success, '请检查项目排序设置，项目编号不能重复。')
  const { version, pinned, order, sort } = parsed.data
  const current = await read(db)
  check(current.version === version, '项目顺序已变化，请刷新后重试。', 409)
  const { rows } = await db.query('SELECT id FROM projects WHERE "deletedAt" IS NULL')
  const live = new Set(rows.map((p) => p.id))
  const saved = await one(
    db,
    `INSERT INTO project_order_settings (pinned,manual,sort) VALUES ($1,$2,$3)
     ON CONFLICT (singleton) DO UPDATE SET pinned=excluded.pinned,manual=excluded.manual,
       sort=excluded.sort,version=project_order_settings.version+1
     RETURNING version,pinned,manual AS "order",sort`,
    [
      replaceLive(current.pinned, pinned, live),
      replaceLive(current.order, order, live),
      sort ?? current.sort,
    ],
  )
  return visible(saved, live)
}
