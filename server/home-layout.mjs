import { z } from 'zod'
import { imageBytesInLayout, widgetImageLimit, widgetImageBudget } from '../shared/widget-images.mjs'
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

function isEmbeddedPicture(value) {
  const match = /^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(value)
  if (!match) return false
  const bytes = Buffer.from(match[2], 'base64')
  if (bytes.length > widgetImageLimit || bytes.toString('base64') !== match[2]) return false
  if (match[1] === 'jpeg') return bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
  if (match[1] === 'png') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  return bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
}

const custom = z.strictObject({
  title: text(80).min(1),
  body: richText(1200).default(''),
  accent: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .default('#0b8f87'),
  link: internalOrHttpUrl.nullable().default(null),
  image: z
    .union([
      z
        .string()
        .max(1200)
        .url()
        .refine((value) => /^https?:\/\//i.test(value)),
      z
        .string()
        .max(4 * Math.ceil(widgetImageLimit / 3) + 32)
        .refine(isEmbeddedPicture),
    ])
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
  fit: z.enum(['weather']).nullable().default(null),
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
  check(imageBytesInLayout(widgets) <= widgetImageBudget, '首页图片总量过大，请移除部分图片再保存。')
  check(new Set(widgets.map((item) => item.id)).size === widgets.length, '组件 ID 不能重复。')
  for (const item of widgets) {
    check(item.frame.x + item.frame.w <= columns, `组件「${item.label}」超出网格范围。`)
    if (item.kind === 'custom') check(item.custom, `自定义组件「${item.label}」缺少内容。`)
    if (item.kind === 'stack') check(item.children.length > 0, `智能堆叠「${item.label}」至少需要一个组件。`)
  }
  const visible = widgets.filter((item) => item.visible)
  const weather = visible.find((item) => item.id === 'weather')
  const effectiveFrames = new Map(
    visible.map((item) => {
      const weatherBottom = weather?.frame.y + weather?.frame.h
      const isFittedTask =
        item.id === 'tasks' && item.fit === 'weather' && weather && item.frame.y < weatherBottom
      return [
        item.id,
        isFittedTask ? { ...item.frame, h: Math.max(1, weatherBottom - item.frame.y) } : item.frame,
      ]
    }),
  )
  for (let index = 0; index < visible.length; index += 1) {
    for (let nextIndex = index + 1; nextIndex < visible.length; nextIndex += 1) {
      const first = effectiveFrames.get(visible[index].id)
      const second = effectiveFrames.get(visible[nextIndex].id)
      const overlaps =
        first.x < second.x + second.w &&
        first.x + first.w > second.x &&
        first.y < second.y + second.h &&
        first.y + first.h > second.y
      check(!overlaps, `组件「${visible[index].label}」与「${visible[nextIndex].label}」发生重叠。`)
    }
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
