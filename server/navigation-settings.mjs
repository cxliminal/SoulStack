import { z } from 'zod'
import { check, one, tx } from './db.mjs'
import { listCustomExtensions, listInstalledModules } from './modules.mjs'
import { availableButtons, defaultDockItems, dockLimit, dockIcons } from '../shared/dock.mjs'

const button = z.strictObject({
  key: z.string().min(1).max(128),
  label: z
    .string()
    .max(24)
    .refine((s) => s.isWellFormed() && !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(s))
    .trim()
    .min(1)
    .refine((s) => [...s].length <= 12)
    .optional(),
  icon: z.enum(dockIcons).optional(),
})
const update = z
  .strictObject({
    revision: z.uuid().nullable(),
    items: z.array(button).max(dockLimit).optional(),
    compact: z.boolean().optional(),
  })
  .refine((body) => body.items !== undefined || body.compact !== undefined)

async function read(db) {
  return (
    (await one(db, 'SELECT items,compact,revision FROM navigation_settings WHERE singleton')) ?? {
      items: defaultDockItems(),
      compact: null,
      revision: null,
    }
  )
}

function resolve(config, keys) {
  return { ...config, items: config.items.filter((item) => keys.has(item.key)) }
}
export async function navigationState(db, modules, extensions) {
  return resolve(await read(db), availableButtons(modules, extensions))
}

export async function saveNavigation(pool, raw) {
  const parsed = update.safeParse(raw)
  check(parsed.success, '请检查导航按钮、图标和名称，名称最多 12 个字。')
  const { items, compact, revision } = parsed.data
  return tx(pool, async (db) => {
    const current = await read(db)
    const keys = availableButtons(await listInstalledModules(db), await listCustomExtensions(db))
    check(revision === current.revision, '其他窗口更新了导航，请载入最新设置后再编辑。', 409)
    if (items) {
      check(
        items.every((item) => keys.has(item.key)),
        '部分入口不可用，请检查扩展安装状态。',
      )
      check(new Set(items.map((item) => item.key)).size === items.length, '同一入口只能添加一次。')
    }
    const row = await one(
      db,
      `INSERT INTO navigation_settings(singleton,items,compact)
   VALUES(true,$1::jsonb,$2) ON CONFLICT(singleton) DO UPDATE SET items=excluded.items,compact=excluded.compact,
    revision=gen_random_uuid() RETURNING items,compact,revision`,
      [JSON.stringify(items ?? current.items), compact ?? current.compact],
    )
    return resolve(row, keys)
  })
}
