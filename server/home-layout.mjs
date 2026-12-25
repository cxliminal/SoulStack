import { z } from 'zod'
import { check, one, tx } from './db.mjs'

// The home surface uses eight real grid columns. A 1x1 preset occupies one
// column and one row directly, without a visual-to-internal scale factor.
const columns = 8
const maxY = 72
const maxH = 32

const text = (max) =>
  z
    .string()
    .max(max)
    .refine((value) => value.isWellFormed() && !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(value))
    .trim()

const richText = (max) =>
  z
    .string()
    .max(max)
    .refine(
      (value) =>
        value.isWellFormed() &&
        !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value),
    )
    .trim()

const frame = z.strictObject({
  x: z
    .number()
    .int()
    .min(0)
    .max(columns - 1),
  y: z.number().int().min(0).max(maxY),
  w: z.number().int().min(1).max(columns),
  h: z.number().int().min(1).max(maxH),
})

const internalOrHttpUrl = z
  .string()
  .max(500)
  .refine((value) => /^https?:\/\//i.test(value) || /^#?[a-z0-9/_-]+$/i.test(value))

const customAction = z.strictObject({
  label: text(24).min(1),
  url: internalOrHttpUrl,
})

const custom = z.strictObject({
  title: text(80).min(1),
  body: richText(1200).default(''),
  accent: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .default('#0b8f87'),
  link: internalOrHttpUrl.nullable().default(null),
  image: z
    .string()
    .url()
    .max(1200)
    .refine((value) => /^https?:\/\//i.test(value), '图片地址必须使用 http 或 https。')
    .nullable()
    .default(null),
  imageAlt: text(120).default(''),
  actions: z.array(customAction).max(3).default([]),
})

const sizeFrames = {
  '1x1': { w: 1, h: 1 },
  '2x1': { w: 2, h: 1 },
  '2x2': { w: 2, h: 2 },
  'task-compact': { w: 4, h: 4 },
  'task-standard': { w: 4, h: 6 },
  'task-large': { w: 8, h: 8 },
}

function normalizeWidgetFrame(item) {
  const preset = sizeFrames[item.size]
  if (!preset) return item
  return {
    ...item,
    frame: {
      ...item.frame,
      x: Math.min(item.frame.x, columns - preset.w),
      w: preset.w,
      h: preset.h,
    },
  }
}

const widget = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
  kind: z.enum(['builtin', 'custom', 'stack']),
  type: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
  label: text(40).min(1),
  hint: text(120).default(''),
  size: z.enum(['1x1', '2x1', '2x2', 'task-compact', 'task-standard', 'task-large']).default('2x2'),
  frame,
  visible: z.boolean(),
  locked: z.boolean().default(false),
  custom: custom.nullable().default(null),
  children: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/))
    .max(16)
    .default([]),
})

const update = z.strictObject({
  revision: z.uuid().nullable(),
  widgets: z.array(widget).max(96),
  // Accept the previous four-column payload during one migration window.
  // New clients always write eight literal columns.
  columns: z.union([z.literal(4), z.literal(columns)]).default(columns),
  rowHeight: z.number().int().min(48).max(96).default(64),
  gap: z.number().int().min(4).max(40).default(14),
})

const defaultState = () => ({
  widgets: [],
  columns,
  rowHeight: 64,
  gap: 14,
  revision: null,
})

async function read(db) {
  return (
    (await one(
      db,
      'SELECT widgets,columns,"rowHeight",gap,revision FROM home_layout_settings WHERE singleton',
    )) ?? defaultState()
  )
}

function validateWidgets(widgets) {
  check(new Set(widgets.map((item) => item.id)).size === widgets.length, '组件 ID 不能重复。')
  for (const item of widgets) {
    check(item.frame.x + item.frame.w <= columns, `组件「${item.label}」超出网格范围。`)
    if (item.kind === 'custom') check(item.custom, `自定义组件「${item.label}」缺少内容。`)
    if (item.kind === 'stack') check(item.children.length > 0, `智能堆叠「${item.label}」至少需要一个组件。`)
  }
}

export async function homeLayoutState(db) {
  return await read(db)
}

export async function saveHomeLayout(pool, raw) {
  const parsed = update.safeParse(raw)
  check(parsed.success, '请检查组件名称、尺寸和自定义卡片内容。')
  const { columns: width, rowHeight, gap, revision } = parsed.data
  const widgets = parsed.data.widgets.map(normalizeWidgetFrame)
  validateWidgets(widgets)
  return tx(pool, async (db) => {
    const current = await read(db)
    check(revision === current.revision, '其他设备更新了首页组件，请载入最新布局后再保存。', 409)
    const row = await one(
      db,
      `INSERT INTO home_layout_settings(singleton,widgets,columns,"rowHeight",gap)
       VALUES(true,$1::jsonb,$2,$3,$4)
       ON CONFLICT(singleton) DO UPDATE SET widgets=excluded.widgets,columns=excluded.columns,
         "rowHeight"=excluded."rowHeight",gap=excluded.gap,revision=gen_random_uuid()
       RETURNING widgets,columns,"rowHeight",gap,revision`,
      [JSON.stringify(widgets), width, rowHeight, gap],
    )
    return row
  })
}
