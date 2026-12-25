import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import { z } from 'zod'
import { check, one, zone } from './db.mjs'
import { mutate } from './store.mjs'
import { normalizeSearch } from '../shared/search.mjs'
import { parseNote } from '../shared/note-document.mjs'
import { folderOf, noteIndex, noteKey, notePath, resolveLink, rewriteLinks } from '../shared/note-links.mjs'
import { localOnly } from '../shared/attachments.mjs'
import { containsCredential } from './attachment-privacy.mjs'
export { searchNotes } from './note-retrieval.mjs'

export const noteLimit = 1024 * 1024
const metadata =
  'id,path,tags,aliases,links,snippet,attributes,archived,"dailyDate","openTasks","taskCount",pinned,"agentAllowed",sensitive,version,"createdAt","updatedAt","deletedAt"'
const conflict = '这篇笔记已在别处更新。请对照最新版本，或把草稿另存为新笔记。'
const taken = '这个位置已经有同名笔记或文件，请换一个名字。'
const id = z.uuid()
const version = z.int().positive()
const path = z.string().max(1024)
const markdown = z.string().max(noteLimit)
const options = { pinned: z.boolean().optional(), agentAllowed: z.boolean().optional() }
const existing = { id, version, epoch: id.optional() }
const operation = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('create'),
    id: id.optional(),
    path,
    markdown: markdown.default(''),
    ...options,
  }),
  z.strictObject({ op: z.literal('daily'), date: z.iso.date().optional() }),
  z.strictObject({ op: z.literal('clip'), id, path, markdown }),
  z.strictObject({
    op: z.literal('update'),
    ...existing,
    path: path.optional(),
    markdown: markdown.optional(),
    ...options,
    auto: z.boolean().optional(),
  }),
  z.strictObject({ op: z.literal('trash'), ...existing }),
  z.strictObject({ op: z.literal('restore'), ...existing, path: path.optional() }),
  z.strictObject({ op: z.literal('purge'), ...existing, confirm: path }),
  z.strictObject({ op: z.literal('restoreVersion'), ...existing, historyVersion: version }),
  z.strictObject({
    op: z.literal('batchAccess'),
    revision: id,
    ids: z.array(id).min(1).max(5000),
    agentAllowed: z.boolean(),
  }),
  z.strictObject({
    op: z.literal('settings'),
    revision: id,
    agentEnabled: z.boolean().optional(),
    allowNew: z.boolean().optional(),
  }),
  z.strictObject({ op: z.literal('removeAsset'), revision: id, id, confirm: path }),
  z.strictObject({ op: z.literal('addFolder'), revision: id, path }),
  z.strictObject({ op: z.literal('moveFolder'), revision: id, from: path, to: path }),
  z.strictObject({ op: z.literal('removeFolder'), revision: id, path }),
])

function checkedPath(value) {
  const path = notePath(value)
  check(path, '请使用有效的笔记名。用 / 分隔文件夹，不能以点开头或包含 #、方括号、竖线等特殊字符。')
  return path
}
function derived(path, markdown) {
  check(
    typeof markdown === 'string' && markdown.isWellFormed() && !markdown.includes('\0'),
    '笔记包含不支持的字符。',
  )
  check(Buffer.byteLength(markdown) <= noteLimit, '单篇笔记最多 1 MB，请拆分后保存。', 413)
  const parsed = parseNote(markdown)
  // The lightweight catalog contains only link targets and positions, never
  // the entire source or expanded embeds.
  const links = parsed.links.map(({ target, anchor, embed, syntax, line }) => ({
    target,
    anchor,
    embed,
    syntax,
    line,
  }))
  check(parsed.tags.length <= 1000 && links.length <= 8000, '本篇标签或链接过多，请拆分后再保存。')
  return [
    parsed.tags,
    parsed.aliases,
    JSON.stringify(links),
    parsed.snippet,
    parsed.tasks.filter((t) => !t.checked).length,
    parsed.tasks.length,
    localOnly(path) || containsCredential(path) || containsCredential(markdown),
    normalizeSearch([path, ...parsed.aliases, ...parsed.tags, markdown].join(' ')),
  ]
}
export function libraryConfig(db) {
  return one(db, 'SELECT revision,epoch,"agentEnabled","allowNew",folders FROM note_library WHERE singleton')
}
async function paths(db) {
  const { rows } = await db.query(`SELECT id,path,false AS asset FROM note_pages WHERE "deletedAt" IS NULL
  UNION ALL SELECT id,path,true FROM note_assets`)
  return rows
}
export async function libraryIndex(db, config = null) {
  config ??= await libraryConfig(db)
  const { rows: pages } = await db.query(
    // Keep the database's sub-millisecond write order when deletes share a timestamp.
    `SELECT ${metadata} FROM note_pages ORDER BY "deletedAt" DESC NULLS FIRST,
      CASE WHEN "deletedAt" IS NULL THEN pinned END DESC,"updatedAt" DESC,id`,
  )
  const { rows: assets } = await db.query(
    'SELECT id,path,true AS asset,size,"createdAt" FROM note_assets ORDER BY path',
  )
  const dirs = new Set(config.folders)
  for (const entry of [...pages, ...assets])
    if (!entry.deletedAt) {
      let parent = folderOf(entry.path)
      while (parent) {
        dirs.add(parent)
        parent = folderOf(parent)
      }
    }
  for (const folder of [...dirs]) {
    let parent = folderOf(folder)
    while (parent) {
      dirs.add(parent)
      parent = folderOf(parent)
    }
  }
  return { ...config, pages, assets, folders: [...dirs].sort((a, b) => a.localeCompare(b, 'zh-CN')) }
}
export async function getNote(db, noteId) {
  check(id.safeParse(noteId).success, '笔记编号无效。')
  const row = await one(
    db,
    `SELECT ${metadata},markdown,(SELECT epoch FROM note_library WHERE singleton) AS epoch FROM note_pages WHERE id=$1`,
    [noteId],
  )
  check(row, '笔记不存在，可能已被永久删除。', 404)
  return row
}
export async function noteHistory(db, noteId, previous) {
  check(id.safeParse(noteId).success, '笔记编号无效。')
  if (previous !== undefined) {
    check(version.safeParse(Number(previous)).success, '历史版本无效。')
    const result = await one(db, 'SELECT * FROM note_history WHERE "noteId"=$1 AND version=$2', [
      noteId,
      previous,
    ])
    check(result, '该版本已不在历史记录中。', 404)
    return result
  }
  return (
    await db.query(
      'SELECT version,path,reason,"savedAt",length(markdown) AS length FROM note_history WHERE "noteId"=$1 ORDER BY version DESC',
      [noteId],
    )
  ).rows
}

async function remember(db, note, reason) {
  await db.query(
    `INSERT INTO note_history("noteId",version,path,markdown,reason)
   SELECT $1,$2,$3,$4,$5 WHERE $5<>'自动保存' OR NOT EXISTS(
     SELECT 1 FROM note_history WHERE "noteId"=$1 AND reason='自动保存' AND "savedAt">now()-interval '2 minutes')
   ON CONFLICT DO NOTHING`,
    [note.id, note.version, note.path, note.markdown, reason],
  )
  await db.query(
    `DELETE FROM note_history WHERE "noteId"=$1 AND version IN
   (SELECT version FROM note_history WHERE "noteId"=$1 ORDER BY version DESC OFFSET 60)`,
    [note.id],
  )
}
async function freePath(db, path, skip = null) {
  const conflict = await one(
    db,
    `SELECT 1 FROM note_pages WHERE "deletedAt" IS NULL AND "pathKey"=$1 AND id IS DISTINCT FROM $2::uuid
   UNION ALL SELECT 1 FROM note_assets WHERE "pathKey"=$1 LIMIT 1`,
    [noteKey(path), skip],
  )
  check(!conflict, taken, 409)
}

export async function insertNote(
  db,
  { id = randomUUID(), path: raw, markdown = '', pinned = false, agentAllowed },
) {
  const path = checkedPath(raw)
  const old = await one(db, 'SELECT path,markdown,"deletedAt" FROM note_pages WHERE id=$1', [id])
  if (old) {
    check(
      !old.deletedAt && old.path === path && old.markdown === markdown,
      '同一请求已创建过其他内容，请先核对。',
      409,
    )
    return getNote(db, id)
  }
  await freePath(db, path)
  const allow = agentAllowed ?? (await libraryConfig(db)).allowNew
  const values = derived(path, markdown)
  return one(
    db,
    `INSERT INTO note_pages(id,path,"pathKey",markdown,pinned,"agentAllowed",tags,aliases,links,snippet,"openTasks","taskCount",sensitive,"searchText")
   VALUES($1,$2,$3,$4,$5,$6::boolean AND NOT $13::boolean,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING ${metadata},markdown,(SELECT epoch FROM note_library WHERE singleton) AS epoch`,
    [id, path, noteKey(path), markdown, pinned, allow, ...values],
  )
}

async function save(db, old, next, reason) {
  if (old.path !== next.path || old.markdown !== next.markdown) await remember(db, old, reason)
  const values = derived(next.path, next.markdown)
  return one(
    db,
    `UPDATE note_pages SET path=$2,"pathKey"=$3,markdown=$4,pinned=$5,"agentAllowed"=$6::boolean AND NOT $13::boolean,
 tags=$7,aliases=$8,links=$9,snippet=$10,"openTasks"=$11,"taskCount"=$12,sensitive=$13,"searchText"=$14,"deletedAt"=$15,
 version=version+1,"updatedAt"=now() WHERE id=$1 RETURNING ${metadata},markdown,(SELECT epoch FROM note_library WHERE singleton) AS epoch`,
    [
      old.id,
      next.path,
      noteKey(next.path),
      next.markdown,
      next.pinned,
      next.agentAllowed,
      ...values,
      next.deletedAt,
    ],
  )
}

// Resolve each edge twice against complete old/new catalogs. Rewriting by
// string replacement would break same-title notes, code, aliases and links
// to assets from a moving note. All affected revisions commit together.
export async function relocate(db, targets, edited = null) {
  const entries = await paths(db)
  const before = noteIndex(entries)
  const moved = entries.map((item) => (targets.has(item.id) ? { ...item, path: targets.get(item.id) } : item))
  const after = noteIndex(moved)
  check(after.byPath.size === entries.length, taken, 409)
  const moving = [...targets.keys()]
  const { rows } = await db.query(
    `SELECT id,path,links FROM note_pages WHERE "deletedAt" IS NULL AND
    (id=ANY($1::uuid[]) OR jsonb_array_length(links)>0)`,
    [moving],
  )
  const changes = []
  for (const { id, path, links } of rows) {
    if (
      !targets.has(id) &&
      !links.some((link) => {
        if (!link.target) return false
        const original = resolveLink(before, path, link.target, link.syntax)
        if (!original) return false
        return (
          targets.has(original.id) || resolveLink(after, path, link.target, link.syntax)?.id !== original.id
        )
      })
    )
      continue
    const old = await getNote(db, id)
    const updated = edited?.id === id ? { ...edited } : { ...old }
    updated.path = after.byId.get(id).path
    updated.markdown = rewriteLinks(updated.markdown, id, before, after)
    if (updated.path !== old.path || updated.markdown !== old.markdown) changes.push({ old, updated })
  }
  // Relocations can reuse a key held by another entry in the same operation.
  const prefix = ':' + randomUUID() + '/'
  await db.query(`UPDATE note_pages SET "pathKey"=$1||id::text WHERE id=ANY($2::uuid[])`, [prefix, moving])
  await db.query(`UPDATE note_assets SET "pathKey"=$1||id::text WHERE id=ANY($2::uuid[])`, [prefix, moving])
  for (const [id, path] of targets)
    if (before.byId.get(id)?.asset) {
      await db.query('UPDATE note_assets SET path=$2,"pathKey"=$3 WHERE id=$1', [id, path, noteKey(path)])
    }
  for (const { old, updated } of changes)
    await save(db, old, updated, targets.has(old.id) ? '移动或重命名' : '更新双链')
  return changes.length
}

async function folderAction(db, body, cfg) {
  const { folders, pages, assets } = await libraryIndex(db, cfg)
  const from = checkedPath(body.from ?? body.path)
  const inside = (path) => path === from || path.startsWith(from + '/')
  let next = [...cfg.folders],
    affected = 0
  if (body.op === 'addFolder') {
    check(!folders.some((name) => noteKey(name) === noteKey(from)), '文件夹已存在。', 409)
    next.push(from)
  } else {
    check(folders.includes(from), '文件夹已不存在。', 404)
    const entries = [...pages, ...assets].filter((p) => !p.deletedAt && p.path.startsWith(from + '/'))
    if (body.op === 'removeFolder') {
      check(!entries.length && !folders.some((f) => f !== from && inside(f)), '只能删除空文件夹。', 409)
      next = next.filter((f) => f !== from)
    } else {
      const to = checkedPath(body.to)
      check(to !== from && !noteKey(to).startsWith(noteKey(from) + '/'), '不能把文件夹移入自己。')
      check(
        !folders.some((name) => name !== from && noteKey(name) === noteKey(to)),
        '目标文件夹已存在。',
        409,
      )
      const replace = (path) => to + path.slice(from.length)
      const targets = new Map(entries.map((e) => [e.id, checkedPath(replace(e.path))]))
      affected = await relocate(db, targets)
      next = [...new Set([...next.map((f) => (inside(f) ? replace(f) : f)), to])]
    }
  }
  await db.query('UPDATE note_library SET folders=$1,revision=gen_random_uuid() WHERE singleton', [next])
  return { affected }
}

export async function unusedNotePath(db, base) {
  const used = new Set((await paths(db)).map((p) => noteKey(p.path)))
  let path = base,
    n = 1
  while (used.has(noteKey(path))) path = base + ' (' + ++n + ')'
  return checkedPath(path)
}

export async function manageNotes(db, raw, now = new Date()) {
  const parsed = operation.safeParse(raw)
  check(parsed.success, '请检查笔记操作、内容大小和版本号。')
  const body = parsed.data
  const { op } = body
  if (op === 'create') return { note: await insertNote(db, body) }
  if (op === 'clip') {
    const base = checkedPath(body.path)
    const existing = await one(db, 'SELECT path FROM note_pages WHERE id=$1', [body.id])
    if (existing) return { note: await insertNote(db, { ...body, path: existing.path, agentAllowed: false }) }
    const path = await unusedNotePath(db, base)
    return { note: await insertNote(db, { ...body, path, agentAllowed: false }) }
  }
  if (op === 'daily') {
    const day = body.date || DateTime.fromMillis(+now, { zone }).toISODate()
    const path = '日记/' + day
    const existing = await one(
      db,
      'SELECT id,"dailyDate" FROM note_pages WHERE ("dailyDate"=$1 OR ("dailyDate" IS NULL AND "pathKey"=$2)) AND "deletedAt" IS NULL ORDER BY "dailyDate" NULLS LAST LIMIT 1',
      [day, noteKey(path)],
    )
    if (existing?.dailyDate) return { note: await getNote(db, existing.id) }
    const entry = existing ?? (await insertNote(db, { path, markdown: '# ' + day + '\n\n' }))
    await db.query('UPDATE note_pages SET "dailyDate"=$2 WHERE id=$1', [entry.id, day])
    return { note: await getNote(db, entry.id) }
  }
  if ('revision' in body) {
    const cfg = await libraryConfig(db)
    check(body.revision === cfg.revision, '笔记目录有更新，请刷新后重新确认。', 409)
    if (op === 'batchAccess') {
      const ids = [...new Set(body.ids)]
      const { n } = await one(
        db,
        `SELECT count(*)::int n FROM note_pages
       WHERE id=ANY($1::uuid[]) AND "deletedAt" IS NULL AND (NOT $2::boolean OR NOT sensitive)`,
        [ids, body.agentAllowed],
      )
      check(n === ids.length, '包含已删除或受保护的笔记，请刷新后重新选择。', 409)
      const { rowCount } = await db.query(
        `UPDATE note_pages SET "agentAllowed"=$2,version=version+1
       WHERE id=ANY($1::uuid[]) AND "agentAllowed"<>$2`,
        [ids, body.agentAllowed],
      )
      return { affected: rowCount }
    }
    if (op === 'removeAsset') {
      const { pages, assets } = await libraryIndex(db, cfg)
      const asset = assets.find((a) => a.id === body.id)
      check(asset && body.confirm === asset.path, '附件目录有更新，请重新核对。', 409)
      const index = noteIndex([...pages, ...assets])
      check(
        !pages.some((page) =>
          page.links.some((link) => resolveLink(index, page.path, link.target, link.syntax)?.id === asset.id),
        ),
        '仍有笔记引用该附件，请先移除链接，并检查回收站。',
        409,
      )
      await db.query('DELETE FROM note_assets WHERE id=$1', [asset.id])
      return { removed: asset.id }
    }
    if (op === 'settings') {
      return one(
        db,
        `UPDATE note_library SET "agentEnabled"=$1,"allowNew"=$2,revision=gen_random_uuid() WHERE singleton
       RETURNING revision,"agentEnabled","allowNew"`,
        [body.agentEnabled ?? cfg.agentEnabled, body.allowNew ?? cfg.allowNew],
      )
    }
    return folderAction(db, body, cfg)
  }
  const old = await getNote(db, body.id)
  check(!body.epoch || body.epoch === old.epoch, conflict, 409)
  if (
    op === 'update' &&
    !old.deletedAt &&
    ['path', 'markdown', 'pinned', 'agentAllowed'].every(
      (key) => body[key] === undefined || body[key] === old[key],
    )
  )
    return { note: old }
  check(body.version === old.version, conflict, 409)
  if (op === 'purge') {
    check(old.deletedAt && body.confirm === old.path, '请在回收站核对完整笔记路径后再永久删除。', 409)
    await db.query('DELETE FROM note_pages WHERE id=$1', [old.id])
    return { purged: old.id }
  }
  if (op === 'restore') {
    check(old.deletedAt, '该笔记已恢复。', 409)
    const path = checkedPath(body.path ?? old.path)
    if (
      old.dailyDate &&
      (await one(db, 'SELECT id FROM note_pages WHERE "dailyDate"=$1 AND "deletedAt" IS NULL', [
        old.dailyDate,
      ]))
    ) {
      await db.query('UPDATE note_pages SET "dailyDate"=NULL WHERE id=$1', [old.id])
    }
    await freePath(db, path, old.id)
    return { note: await save(db, old, { ...old, path, deletedAt: null }, '恢复笔记') }
  }
  check(!old.deletedAt, '笔记已移入回收站，请先恢复。', 409)
  if (op === 'trash')
    return { note: await save(db, old, { ...old, deletedAt: new Date(+now) }, '移入回收站') }
  if (op === 'restoreVersion') {
    const prior = await noteHistory(db, body.id, body.historyVersion)
    return { note: await save(db, old, { ...old, markdown: prior.markdown }, '恢复历史版本') }
  }
  check(!body.agentAllowed || !old.sensitive, '这篇笔记受保护。请先移除疑似凭据并保存。', 409)
  const edited = {
    ...old,
    path: checkedPath(body.path ?? old.path),
    markdown: body.markdown ?? old.markdown,
    pinned: body.pinned ?? old.pinned,
    agentAllowed: body.agentAllowed ?? old.agentAllowed,
  }
  if (edited.path !== old.path) {
    const affected = await relocate(db, new Map([[old.id, edited.path]]), edited)
    return { note: await getNote(db, old.id), affected }
  }
  return { note: await save(db, old, edited, body.auto ? '自动保存' : '保存笔记') }
}

export async function noteToTask(db, input) {
  const parsed = z.strictObject({ ...existing, line: z.int().positive() }).safeParse(input)
  check(parsed.success, '请选择笔记里的待办行。')
  const { id, version, line } = parsed.data
  const note = await getNote(db, id)
  check(!parsed.data.epoch || parsed.data.epoch === note.epoch, conflict, 409)
  const exists = await one(
    db,
    'SELECT "taskId" FROM note_task_links WHERE "noteId"=$1 AND version=$2 AND line=$3',
    [id, version, line],
  )
  if (exists) return { note, taskId: exists.taskId }
  check(note.version === version && !note.deletedAt, conflict, 409)
  const item = parseNote(note.markdown).tasks.find((t) => t.line === line)
  check(item && !item.checked && !/\]\(#task\//.test(item.text), '请选择还未完成且没有关联待办的勾选项。')
  const title = item.text.replace(/\s+\^[a-zA-Z0-9-]+$/, '').trim()
  check(title && title.length <= 500, '请将待办内容缩短至 500 个字以内。')
  const { record: task, receipt } = await mutate(db, {
    kind: 'task',
    op: 'create',
    changes: {
      title,
      description: '来自笔记《' + note.path + '》\nhttp://127.0.0.1:4761/#notes/' + id + '/L' + line,
    },
  })
  const lines = note.markdown.split('\n')
  const link = ' [打开待办](#task/' + task.id + ')'
  lines[line - 1] = lines[line - 1].replace(
    /([ \t]+\^[\w-]+)?([ \t]*\r?)$/,
    (_, block = '', tail) => link + block + tail,
  )
  const updated = await save(db, note, { ...note, markdown: lines.join('\n') }, '转为待办')
  await db.query('INSERT INTO note_task_links("noteId",version,line,"taskId") VALUES($1,$2,$3,$4)', [
    id,
    version,
    line,
    task.id,
  ])
  return { note: updated, taskId: task.id, receipt }
}
