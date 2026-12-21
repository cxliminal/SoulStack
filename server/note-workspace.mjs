// All multi-document operations run under the same write lock as ordinary
// saves. Re-check the displayed version before changing any content.
import { z } from 'zod'
import { check, one } from './db.mjs'
import {
  getNote,
  insertNote,
  libraryConfig,
  libraryIndex,
  manageNotes,
  noteLimit,
  relocate,
} from './notes.mjs'
import { noteKey, notePath, titleOf, noteIndex, transferLinks } from '../shared/note-links.mjs'

import { propertiesOf } from '../shared/note-document.mjs'
const choices = z.record(z.string().regex(/^\d+$/), z.uuid()).optional()
const ref = { id: z.uuid(), epoch: z.uuid(), version: z.int().positive() }
const field = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .refine((k) => !['__proto__', 'prototype', 'constructor'].includes(k))
const attributes = z.record(field, z.string().max(2000)).refine((v) => Object.keys(v).length <= 64)
const action = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('quick'),
    id: z.uuid(),
    epoch: z.uuid(),
    folder: z.string().max(640),
    title: z.string().max(200),
    markdown: z.string().max(noteLimit),
    agentAllowed: z.boolean(),
  }),
  z.strictObject({ op: z.literal('attributes'), ...ref, attributes }),
  z.strictObject({
    op: z.literal('extract'),
    choices,
    ...ref,
    path: z.string().max(640),
    from: z.int().nonnegative(),
    to: z.int().positive(),
  }),
  z.strictObject({
    op: z.literal('merge'),
    choices,
    ...ref,
    target: z.uuid(),
    targetVersion: z.int().positive(),
    allowCopy: z.boolean().default(false),
  }),
  z.strictObject({
    op: z.literal('organize'),
    revision: z.uuid(),
    ids: z.array(z.uuid()).min(1).max(500),
    folder: z.string().max(640).optional(),
    tag: z
      .string()
      .max(80)
      .regex(/^[\p{L}\p{M}\p{N}_/-]+$/u)
      .optional(),
    archive: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal('undo'),
    revision: z.uuid(),
    entries: z
      .array(
        z.strictObject({
          id: z.uuid(),
          path: z.string().max(640),
          archived: z.boolean(),
          suffix: z
            .string()
            .max(100)
            .regex(/^(\n\n#[\p{L}\p{M}\p{N}_/-]+\n)?$/u),
        }),
      )
      .min(1)
      .max(500),
  }),
])
function proposed(text) {
  const title = text.split(/\r?\n/).find((l) => l.trim()) || ''
  return (
    [
      ...title
        .normalize('NFKC')
        .replace(/^[\s#>*`_-]+/u, '')
        .replace(/[\x00-\x1f\x7f\\/:*?"<>|#\[\]^`]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^\.+|\.+$/g, ''),
    ]
      .slice(0, 66)
      .join('')
      .trim()
      .replace(/(\.md|\.+)$/i, '') || '未命名笔记'
  )
}
function path(value) {
  const p = notePath(value)
  check(p, '请检查笔记名称或路径。')
  return p
}
async function quick(db, b) {
  const cfg = await libraryConfig(db)
  check(b.epoch === cfg.epoch, '笔记库已变更，请重新打开。', 409)
  check(b.markdown.trim() || b.title.trim(), '空白内容无需保存。')
  const existing = await one(db, 'SELECT id FROM note_pages WHERE id=$1', [b.id])
  if (existing) {
    const note = await getNote(db, b.id)
    check(note.markdown === b.markdown && !note.deletedAt, '另一份内容已保存，请另存为副本。', 409)
    return { note }
  }
  const folder = b.folder ? path(b.folder) + '/' : ''
  const name = b.title.trim() ? path(b.title.trim()) : proposed(b.markdown)
  const base = path(folder + name)
  const used = await db.query(
    'SELECT "pathKey" FROM note_pages WHERE "deletedAt" IS NULL UNION ALL SELECT "pathKey" FROM note_assets',
  )
  const taken = new Set(used.rows.map((r) => r.pathKey))
  let target = base,
    n = 1
  while (taken.has(noteKey(target))) target = path(base + ' (' + ++n + ')')
  const note = await insertNote(db, {
    id: b.id,
    path: target,
    markdown: b.markdown,
    agentAllowed: b.agentAllowed && cfg.allowNew && cfg.agentEnabled,
  })
  return { note }
}
async function organize(db, b) {
  const cfg = await libraryConfig(db)
  check(cfg.revision === b.revision, '笔记库已有变化，请刷新后重试。', 409)
  const undo = b.op === 'undo'
  const rows = undo ? b.entries : b.ids.map((id) => ({ id }))
  const targets = new Map(),
    entries = []
  check(new Set(rows.map((r) => r.id)).size === rows.length, '笔记选择有重复。')
  for (const item of rows) {
    const n = await getNote(db, item.id)
    check(!n.deletedAt, '已删除的文档无法整理。', 409)
    const next = undo
      ? item.path
      : b.folder === undefined
        ? n.path
        : (b.folder ? path(b.folder) + '/' : '') + titleOf(n.path)
    if (next !== n.path) targets.set(n.id, path(next))
    const suffix = undo ? item.suffix : b.tag && !n.tags.includes(b.tag) ? '\n\n#' + b.tag + '\n' : ''
    if (suffix) {
      check(!undo || n.markdown.endsWith(suffix), '找不到新增标签，请重新检查。', 409)
      const markdown = undo ? n.markdown.slice(0, -suffix.length) : n.markdown + suffix
      await manageNotes(db, { op: 'update', id: n.id, epoch: n.epoch, version: n.version, markdown })
    }
    const archived = undo ? item.archived : (b.archive ?? n.archived)
    if (archived !== n.archived)
      await db.query('UPDATE note_pages SET archived=$2,version=version+1 WHERE id=$1', [n.id, archived])
    entries.push({ id: n.id, path: n.path, archived: n.archived, suffix })
  }
  if (targets.size) await relocate(db, targets)
  return {
    affected: rows.length,
    undo: undo ? null : { op: 'undo', revision: (await libraryConfig(db)).revision, entries },
  }
}
export async function updateWorkspace(db, raw) {
  const input = action.safeParse(raw)
  check(input.success, '请检查笔记、选择数量和属性内容。')
  const b = input.data
  if (b.op === 'quick') return quick(db, b)
  if (b.op === 'organize' || b.op === 'undo') return organize(db, b)
  const n = await getNote(db, b.id)
  const changed = '笔记已更新，请刷新后重新核对。'
  check(n.epoch === b.epoch && n.version === b.version && !n.deletedAt, changed, 409)
  if (b.op === 'attributes') {
    await db.query('UPDATE note_pages SET attributes=$2,version=version+1,"updatedAt"=now() WHERE id=$1', [
      b.id,
      b.attributes,
    ])
    return { note: await getNote(db, b.id) }
  }
  const { pages, assets } = await libraryIndex(db)
  const all = [...pages, ...assets]
  const before = noteIndex(all)
  const header = propertiesOf(n.markdown).end
  function moveContent(markdown, destination) {
    const result = transferLinks(markdown, n.path, destination, before, b.choices)
    check(!result.unresolved.length, '有多个同名链接，请先指定目标。', 409)
    return result.markdown
  }
  const edit = (note, markdown) =>
    manageNotes(db, { op: 'update', id: note.id, version: note.version, epoch: note.epoch, markdown })
  if (b.op === 'extract') {
    const part = n.markdown.slice(b.from, b.to)
    check(b.to <= n.markdown.length && b.from < b.to && part.trim(), '请重新选择要独立成篇的段落。')
    const next = path(b.path)
    check(!header || b.from >= header, '请选择文首属性之后的正文，避免破坏原笔记属性。')
    const note = await insertNote(db, {
      path: next,
      markdown: moveContent(part, next),
      agentAllowed: false,
    })
    const { note: source } = await edit(
      n,
      n.markdown.slice(0, b.from) + '[[/' + note.path + ']]' + n.markdown.slice(b.to),
    )
    return { note, source }
  }
  const target = await getNote(db, b.target)
  check(target.id !== n.id && !target.deletedAt && target.version === b.targetVersion, changed, 409)
  check(
    !target.agentAllowed || n.agentAllowed || b.allowCopy,
    '请确认是否将私密内容放进允许 Agent 访问的笔记。',
  )

  const { note } = await edit(
    target,
    target.markdown +
      '\n\n## ' +
      titleOf(n.path) +
      '\n\n' +
      moveContent(n.markdown.slice(header), target.path),
  )
  // Preserve incoming links, stable IDs and the full history of the source.
  const { note: source } = await edit(n, n.markdown.slice(0, header) + '已合并至 [[/' + target.path + ']]')
  return { note, source }
}
