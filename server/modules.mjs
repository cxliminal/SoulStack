import { uninstallMedia } from './media/queue.mjs'
import { closeMusicSessions } from './music.mjs'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { afterCommit, check, one, tx } from './db.mjs'
import {
  EXTENSION_ICON_NAMES,
  EXTENSION_INDUSTRY_IDS,
  MODULE_CATALOG,
  getModule,
  isModuleAvailable,
  isValidCustomSlug,
  normalizeExtensionSchema,
  normalizeSlugCandidate,
  toCatalogEntry,
} from '../shared/modules.mjs'
import { resetDbStudioRuntime } from './dbstudio.mjs'

import { csvCell as safeCsvCell } from '../shared/dbstudio.mjs'

export async function listInstalledModules(db) {
  const { rows } = await db.query(
    'SELECT "moduleId", pinned, "installedAt", "updatedAt", revision FROM installed_modules LEFT JOIN module_revisions USING ("moduleId") ORDER BY "installedAt" ASC',
  )
  return rows
}

export async function listCustomExtensions(db) {
  const { rows } = await db.query(
    `SELECT id, uid, name, "shortName", industry, icon, summary, highlights, tags, schema, "createdBy", version, "createdAt", "updatedAt",
            (SELECT revision FROM module_revisions WHERE "moduleId"=custom_extensions.id) AS revision
     FROM custom_extensions
     ORDER BY "createdAt" ASC, id ASC`,
  )
  return rows
}

export async function getCustomExtension(db, id) {
  if (typeof id !== 'string' || !id.trim()) return null
  return one(
    db,
    `SELECT id, uid, name, "shortName", industry, icon, summary, highlights, tags, schema, "createdBy", version, "createdAt", "updatedAt",
            (SELECT revision FROM module_revisions WHERE "moduleId"=custom_extensions.id) AS revision
     FROM custom_extensions WHERE id = $1`,
    [id.trim()],
  )
}

export async function extensionContextForChat(db) {
  const [installed, customs] = await Promise.all([listInstalledModules(db), listCustomExtensions(db)])
  const installedMap = new Map(installed.map((r) => [r.moduleId, r]))
  const builtinEntries = MODULE_CATALOG.filter((m) => m.status === 'available').map((m) => {
    const inst = installedMap.get(m.id)
    return {
      id: m.id,
      name: m.name,
      shortName: m.shortName,
      industry: m.industry,
      builtin: true,
      revision: inst?.revision ?? null,
      installed: Boolean(inst),
      pinned: inst ? Boolean(inst.pinned) : false,
      summary: m.summary,
    }
  })
  const customEntries = customs.map((ext) => {
    const inst = installedMap.get(ext.id)
    const schema = normalizeExtensionSchema(ext.schema || {})
    return {
      id: ext.id,
      version: ext.version,
      uid: ext.uid,
      revision: ext.revision,
      name: ext.name,
      shortName: ext.shortName,
      industry: ext.industry,
      builtin: false,
      installed: Boolean(inst),
      pinned: inst ? Boolean(inst.pinned) : false,
      summary: ext.summary,
      defaultView: schema.defaultView,
      groupByField: schema.groupByField,
      fields: schema.fields,
    }
  })
  return [...builtinEntries, ...customEntries]
}

export async function getInstalledSet(pool) {
  const { rows } = await pool.query('SELECT "moduleId" FROM installed_modules')
  const set = new Set(rows.map((r) => r.moduleId))
  return set
}

export async function isModuleInstalled(pool, moduleId) {
  const set = await getInstalledSet(pool)
  return set.has(moduleId)
}

export function requireInstalledModule(pool, moduleIdOrResolver) {
  return async (req, res, next) => {
    try {
      const moduleId = typeof moduleIdOrResolver === 'function' ? moduleIdOrResolver(req) : moduleIdOrResolver
      const ok = Boolean(moduleId) && (await isModuleInstalled(pool, moduleId))
      if (!ok) {
        const meta = getModule(moduleId) || (await getCustomExtension(pool, moduleId))
        return res.status(404).json({
          error: `「${meta?.name || moduleId || '该扩展'}」尚未安装，请先前往「扩展中心」或在对话中安装后使用。`,
          code: 'MODULE_NOT_INSTALLED',
          moduleId: moduleId || '',
        })
      }
      next()
    } catch (err) {
      next(err)
    }
  }
}

async function resolveUniqueSlug(db, requestedId, name) {
  if (typeof requestedId === 'string' && requestedId.trim()) {
    const clean = requestedId.trim().toLowerCase()
    check(isValidCustomSlug(clean), '扩展标识需为 2-40 位小写字母/数字/短横线，且不能与内置模块重名。')
    const exists = await one(db, 'SELECT id FROM custom_extensions WHERE id = $1', [clean])
    check(!exists, `扩展标识「${clean}」已存在，请换一个标识。`, 409)
    return clean
  }
  const base = normalizeSlugCandidate(name) || `ext-${randomBytes(4).toString('hex')}`
  let candidate = isValidCustomSlug(base) ? base : `ext-${randomBytes(4).toString('hex')}`
  for (let i = 2; i <= 50; i++) {
    const exists = await one(db, 'SELECT id FROM custom_extensions WHERE id = $1', [candidate])
    if (!exists) return candidate
    candidate = `${base.slice(0, 34)}-${i}`
  }
  return `ext-${randomBytes(5).toString('hex')}`
}

function cleanStringArray(arr, maxItems, maxLen) {
  if (!Array.isArray(arr)) return []
  return [
    ...new Set(
      arr
        .map((s) =>
          String(s || '')
            .trim()
            .slice(0, maxLen),
        )
        .filter(Boolean),
    ),
  ].slice(0, maxItems)
}

export async function createCustomExtension(pool, payload, { db: existingDb = null } = {}) {
  check(payload && typeof payload === 'object' && !Array.isArray(payload), '自定义扩展参数无效。')
  const name = String(payload.name || payload.title || '').trim()
  check(name.length >= 1 && name.length <= 60, '扩展名称需在 1 至 60 字之间。')
  const shortName = String(payload.shortName || name)
    .trim()
    .slice(0, 20)
  check(shortName.length >= 1, '侧栏简称不能为空。')
  const industry = String(payload.industry || 'engineering').trim()
  check(EXTENSION_INDUSTRY_IDS.includes(industry), '请选择有效的行业分类。')
  const icon = EXTENSION_ICON_NAMES.includes(payload.icon) ? payload.icon : 'Blocks'
  const summary = String(payload.summary || '')
    .trim()
    .slice(0, 300)
  const highlights = cleanStringArray(payload.highlights, 6, 120)
  const tags = cleanStringArray(payload.tags, 8, 30)
  const schema = normalizeExtensionSchema({
    fields: payload.extensionFields ?? payload.fields ?? payload.schema?.fields ?? [],
    defaultView: payload.defaultView ?? payload.schema?.defaultView,
    groupByField: payload.groupByField ?? payload.schema?.groupByField,
  })
  const autoInstall = payload.autoInstall !== false
  const pinned = payload.pinned !== false
  const createdBy = payload.createdBy === 'manual' ? 'manual' : 'chat'

  const runInDb = async (db) => {
    const id = await resolveUniqueSlug(db, payload.moduleId || payload.id, name)
    const extension = await one(
      db,
      `INSERT INTO custom_extensions (id, name, "shortName", industry, icon, summary, highlights, tags, schema, "createdBy")
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10)
       RETURNING id, uid, name, "shortName", industry, icon, summary, highlights, tags, schema, "createdBy", version, "createdAt", "updatedAt"`,
      [
        id,
        name,
        shortName,
        industry,
        icon,
        summary,
        JSON.stringify(highlights),
        JSON.stringify(tags),
        JSON.stringify(schema),
        createdBy,
      ],
    )
    let installedRow = null
    if (autoInstall) {
      installedRow = await one(
        db,
        `INSERT INTO installed_modules ("moduleId", pinned)
         VALUES ($1, $2)
         ON CONFLICT ("moduleId") DO UPDATE SET pinned = EXCLUDED.pinned, "updatedAt" = now()
         RETURNING "moduleId", pinned, "installedAt", "updatedAt"`,
        [id, pinned],
      )
    }
    return { extension, installed: Boolean(installedRow), module: installedRow }
  }

  const result = existingDb ? await runInDb(existingDb) : await tx(pool, runInDb)
  return result
}

function checkExtensionVersion(ext, { version, uid }) {
  check(
    (version === undefined || Number(version) === ext.version) && (!uid || uid === ext.uid),
    '工作台结构已变化，请刷新后再试。',
    409,
  )
}

export async function updateCustomExtension(pool, id, patch, { db: existingDb = null } = {}) {
  check(typeof id === 'string' && id.trim(), '请指定要更新的扩展标识。')
  check(patch && typeof patch === 'object' && !Array.isArray(patch), '扩展更新参数无效。')

  const runInDb = async (db) => {
    const prev = await getCustomExtension(db, id)
    check(prev, '未找到该自定义扩展。', 404)
    checkExtensionVersion(prev, patch)
    const name =
      patch.name !== undefined || patch.title !== undefined
        ? String(patch.name ?? patch.title).trim()
        : prev.name
    check(name.length >= 1 && name.length <= 60, '扩展名称需在 1 至 60 字之间。')
    const shortName =
      patch.shortName !== undefined ? String(patch.shortName).trim().slice(0, 20) : prev.shortName
    check(shortName.length >= 1, '侧栏简称不能为空。')
    const industry = patch.industry !== undefined ? String(patch.industry).trim() : prev.industry
    check(EXTENSION_INDUSTRY_IDS.includes(industry), '请选择有效的行业分类。')
    const icon =
      patch.icon !== undefined && EXTENSION_ICON_NAMES.includes(patch.icon) ? patch.icon : prev.icon
    const summary =
      patch.summary !== undefined
        ? String(patch.summary || '')
            .trim()
            .slice(0, 300)
        : prev.summary
    const highlights =
      patch.highlights !== undefined ? cleanStringArray(patch.highlights, 6, 120) : prev.highlights
    const tags = patch.tags !== undefined ? cleanStringArray(patch.tags, 8, 30) : prev.tags

    const prevSchema = normalizeExtensionSchema(prev.schema || {})
    let nextFields = prevSchema.fields
    if (
      patch.extensionFields !== undefined ||
      patch.fields !== undefined ||
      patch.schema?.fields !== undefined
    ) {
      nextFields = patch.extensionFields ?? patch.fields ?? patch.schema?.fields
    } else if (Array.isArray(patch.addFields) && patch.addFields.length) {
      nextFields = [...prevSchema.fields, ...patch.addFields]
    }
    const schema = normalizeExtensionSchema({
      fields: nextFields,
      defaultView: patch.defaultView ?? patch.schema?.defaultView ?? prevSchema.defaultView,
      groupByField:
        patch.groupByField !== undefined
          ? patch.groupByField
          : patch.schema?.groupByField !== undefined
            ? patch.schema.groupByField
            : prevSchema.groupByField,
    })

    const extension = await one(
      db,
      `UPDATE custom_extensions
       SET name = $2, "shortName" = $3, industry = $4, icon = $5, summary = $6,
           highlights = $7::jsonb, tags = $8::jsonb, schema = $9::jsonb,
           version = version + 1, "updatedAt" = now()
       WHERE id = $1
       RETURNING id, uid, name, "shortName", industry, icon, summary, highlights, tags, schema, "createdBy", version, "createdAt", "updatedAt"`,
      [
        id,
        name,
        shortName,
        industry,
        icon,
        summary,
        JSON.stringify(highlights),
        JSON.stringify(tags),
        JSON.stringify(schema),
      ],
    )
    return { extension }
  }

  return existingDb ? runInDb(existingDb) : tx(pool, runInDb)
}

async function checkModuleRevision(db, id, revision) {
  if (revision === undefined) return
  const current = await one(db, 'SELECT revision FROM module_revisions WHERE "moduleId"=$1 FOR UPDATE', [id])
  check(current && current.revision === revision, '扩展配置或数据已变化，请刷新后重新确认。', 409)
}

export async function deleteCustomExtension(pool, id, { db: existingDb = null, version, uid, revision } = {}) {
  check(typeof id === 'string' && id.trim(), '请指定要删除的扩展标识。')
  const runInDb = async (db) => {
    const prev = await getCustomExtension(db, id)
    check(prev, '未找到该自定义扩展。', 404)
    checkExtensionVersion(prev, { version, uid })
    await checkModuleRevision(db, id, revision)
    await db.query('DELETE FROM installed_modules WHERE "moduleId" = $1', [id])
    await db.query('DELETE FROM custom_extensions WHERE id = $1', [id])
    return { deletedId: id, extension: prev }
  }
  const result = existingDb ? await runInDb(existingDb) : await tx(pool, runInDb)
  return result
}

export async function manageModule(pool, body, { db: existingDb = null } = {}) {
  check(body && typeof body === 'object' && !Array.isArray(body), '扩展模块参数无效。')
  const { op, moduleId, pinned, purgeData = false } = body
  check(typeof purgeData === 'boolean', '是否清除模块数据必须是布尔值。')
  check(typeof moduleId === 'string' && moduleId.trim(), '请指定扩展模块标识。')

  const resolveMeta = async (db) => {
    const builtin = getModule(moduleId)
    if (builtin) return builtin
    const custom = await getCustomExtension(db, moduleId)
    return custom ? toCatalogEntry(custom) : null
  }

  if (op === 'install') {
    const runInDb = async (db) => {
      const meta = await resolveMeta(db)
      check(meta, '未找到该扩展模块。', 404)
      check(
        meta.status === 'available' || isModuleAvailable(moduleId),
        `「${meta.name}」尚在规划中，暂未开放安装。`,
        400,
      )
      const row = await one(
        db,
        `INSERT INTO installed_modules ("moduleId", pinned)
         VALUES ($1, $2)
         ON CONFLICT ("moduleId") DO UPDATE SET pinned = EXCLUDED.pinned, "updatedAt" = now()
         RETURNING "moduleId", pinned, "installedAt", "updatedAt"`,
        [moduleId, pinned === undefined ? true : Boolean(pinned)],
      )
      return { module: row, meta }
    }
    const res = existingDb ? await runInDb(existingDb) : await tx(pool, runInDb)
    return res
  }

  if (op === 'pin') {
    check(typeof pinned === 'boolean', '请指定是否固定到侧边栏。')
    const runInDb = async (db) => {
      const row = await one(
        db,
        `UPDATE installed_modules SET pinned = $2, "updatedAt" = now()
         WHERE "moduleId" = $1
         RETURNING "moduleId", pinned, "installedAt", "updatedAt"`,
        [moduleId, pinned],
      )
      check(row, '该模块尚未安装。', 404)
      return { module: row }
    }
    const res = existingDb ? await runInDb(existingDb) : await tx(pool, runInDb)
    return res
  }

  if (op === 'uninstall') {
    const runInDb = async (db) => {
      const meta = await resolveMeta(db)
      check(meta, '未找到该扩展模块。', 404)
      await checkModuleRevision(db, moduleId, body.revision)
      const removed = await db.query('DELETE FROM installed_modules WHERE "moduleId" = $1', [moduleId])
      check(removed.rowCount, '该模块已卸载，不能重复清空数据。', 409)
      if (moduleId === 'media-downloads') await uninstallMedia(db, purgeData)
      if (moduleId === 'music-player') {
        const revoked = await db.query('DELETE FROM music_source_logins RETURNING device_key')
        if (purgeData) await db.query('DELETE FROM music_qq_playlists')
        afterCommit(db, () => closeMusicSessions(revoked.rows.map((row) => row.device_key)))
      }
      if (moduleId === 'video-encoder') {
        const busy = await one(db, "SELECT 1 FROM video_encodings WHERE status IN ('queued','running') LIMIT 1")
        check(!busy, '请等视频编码完成或取消任务后再卸载。', 409)
        if (purgeData) await db.query('DELETE FROM video_encodings')
      }
      if (purgeData) {
        if (moduleId === 'db-studio') {
          await db.query('DELETE FROM db_query_history')
          await db.query('DELETE FROM db_console_tabs')
          await db.query('DELETE FROM db_saved_queries')
          await db.query('DELETE FROM db_connections')
        } else if (moduleId === 'mcp') {
          await db.query('DELETE FROM mcp_audit_logs')
          await db.query('DELETE FROM mcp_servers')
          await db.query(
            `UPDATE mcp_config SET enabled=false, "writeMode"=DEFAULT, scopes=DEFAULT, token=$1, "updatedAt"=now() WHERE singleton`,
            [randomBytes(32).toString('hex')],
          )
        } else if (moduleId === 'github-stars') {
          await db.query('DELETE FROM github_star_repos')
          await db.query('DELETE FROM github_star_categories')
          await db.query(
            `UPDATE github_stars_config
             SET username='', "tokenEnc"=NULL, "lastSyncedAt"=NULL, "lastSyncCount"=0,
                 "rateLimitRemaining"=NULL, "rateLimitResetAt"=NULL, "updatedAt"=now()
             WHERE singleton=true`,
          )
        } else if (!meta.builtin) {
          await db.query('DELETE FROM custom_extension_items WHERE "extensionId" = $1', [moduleId])
        }
      }
      if (moduleId === 'db-studio') afterCommit(db, resetDbStudioRuntime)
      return { uninstalledId: moduleId, purged: purgeData, meta }
    }
    return existingDb ? runInDb(existingDb) : tx(pool, runInDb)
  }

  check(false, '不支持的模块操作。')
}

export async function manageCustomExtension(pool, body) {
  check(body && typeof body === 'object' && !Array.isArray(body), '自定义扩展请求无效。')
  const { op } = body
  if (op === 'create') return createCustomExtension(pool, body)
  if (op === 'update') return updateCustomExtension(pool, body.id || body.moduleId, body)
  if (op === 'delete')
    return deleteCustomExtension(pool, body.id || body.moduleId, { version: body.version, uid: body.uid, revision: body.revision })
  check(false, '不支持的自定义扩展操作。')
}

// ===== Custom Extension Records CRUD & CSV Export =====

function sanitizeItemData(rawData, fields) {
  const input = rawData ?? {}
  check(typeof input === 'object' && !Array.isArray(input), '记录内容格式无效。')
  const out = {}
  for (const field of fields) {
    const val = input[field.key]
    const empty = val === undefined || val === null || val === ''
    if (field.required) {
      check(
        field.type === 'boolean'
          ? typeof val === 'boolean'
          : field.type === 'tags'
            ? Array.isArray(val) && val.length > 0
            : !empty && String(val).trim().length > 0,
        `请填写必填字段「${field.label}」。`,
      )
    }
    if (empty && field.type !== 'boolean') {
      out[field.key] = field.type === 'tags' ? [] : null
      continue
    }
    if (field.type === 'number' || field.type === 'currency') {
      const text = String(val)
        .trim()
        .replace(/^[¥￥]\s*/, '')
      const n = Number(text.replace(/,/g, ''))
      check(
        (typeof val === 'number' ||
          (typeof val === 'string' &&
            /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text))) &&
          Number.isFinite(n),
        `「${field.label}」必须是有效数字。`,
      )
      out[field.key] = n
    } else if (field.type === 'rating') {
      const n = Number(val)
      check(
        ['number', 'string'].includes(typeof val) && Number.isInteger(n) && n >= 1 && n <= 5,
        `「${field.label}」评分需在 1 到 5 之间。`,
      )
      out[field.key] = n
    } else if (field.type === 'boolean') {
      check(empty || typeof val === 'boolean', `「${field.label}」需为是或否。`)
      out[field.key] = val === true
    } else if (field.type === 'date') {
      const s = String(val).trim()
      check(z.iso.date().safeParse(s).success, `「${field.label}」日期格式需为 YYYY-MM-DD。`)
      out[field.key] = s
    } else if (field.type === 'select') {
      const s = String(val).trim()
      check(!s || field.options.includes(s), `「${field.label}」请选择有效的选项。`)
      out[field.key] = s || null
    } else if (field.type === 'tags') {
      const list = Array.isArray(val)
        ? val
        : String(val)
            .split(/[,，、\s]+/)
            .filter(Boolean)
      out[field.key] = cleanStringArray(list, 12, 30)
      check(!field.required || out[field.key].length, `请填写必填字段「${field.label}」。`)
    } else if (field.type === 'url') {
      const s = String(val).trim()
      check(
        s.length <= 1000 && (!s || (/^https?:\/\//i.test(s) && URL.canParse(s))),
        `「${field.label}」需为 http:// 或 https:// 开头的链接。`,
      )
      out[field.key] = s || null
    } else {
      const text = String(val).trim()
      check(
        text.length <= (field.type === 'textarea' ? 4000 : 400),
        `「${field.label}」内容过长，请缩短后再保存。`,
      )
      out[field.key] = text
    }
  }
  return out
}

export async function listExtensionItems(db, extensionId, { q = '', limit = 500, cursor = '' } = {}) {
  const ext = await getCustomExtension(db, extensionId)
  check(ext, '未找到该自定义扩展。', 404)
  const extension = toCatalogEntry(ext)
  const keys = extension.schema.fields.map((f) => f.key)
  const cap = Math.max(1, Math.min(1000, Math.trunc(Number(limit)) || 500))
  const search = String(q || '').trim()
  const [at, id, extra] = String(cursor).split('|')
  check(
    !cursor ||
      (z.iso.datetime().safeParse(at).success && z.uuid().safeParse(id).success && extra === undefined),
    '无效的分页位置。',
  )
  // Preserve PostgreSQL microseconds and break timestamp ties with the id, even after a deletion.
  const { rows } = await db.query(
    `SELECT id, "extensionId", title, data, version, "createdAt", "updatedAt",
       to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS stamp
     FROM custom_extension_items
     WHERE "extensionId" = $1
       AND ($2 = '' OR strpos(lower(title),lower($2)) > 0 OR EXISTS (
         SELECT 1 FROM jsonb_each_text(data) WHERE key=ANY($3) AND strpos(lower(value),lower($2)) > 0))
       AND ($4::timestamptz IS NULL OR ("createdAt",id) < ($4::timestamptz,$5::uuid))
     ORDER BY "createdAt" DESC, id DESC LIMIT $6`,
    [extensionId, search, keys, at || null, id || null, cap + 1],
  )
  const nextCursor = rows.length > cap ? rows[cap - 1].stamp + '|' + rows[cap - 1].id : null
  const items = rows.slice(0, cap).map(({ stamp, ...row }) => ({
    ...row,
    data: Object.fromEntries(Object.entries(row.data).filter(([key]) => keys.includes(key))),
  }))
  return { extension, items, nextCursor }
}

export async function mutateExtensionItem(db, extensionId, body) {
  check(body && typeof body === 'object' && !Array.isArray(body), '记录操作参数无效。')
  const ext = await getCustomExtension(db, extensionId)
  check(ext, '未找到该自定义扩展。', 404)
  checkExtensionVersion(ext, { version: body.schemaVersion, uid: body.uid })
  const schema = normalizeExtensionSchema(ext.schema || {})
  const { op } = body
  if (body.data !== undefined)
    check(body.data && typeof body.data === 'object' && !Array.isArray(body.data), '记录内容格式无效。')

  if (op === 'create') {
    const title = String(body.title || '').trim()
    check(title.length >= 1 && title.length <= 240, '标题需在 1 至 240 字之间。')
    const data = sanitizeItemData(body.data, schema.fields)
    const item = await one(
      db,
      `INSERT INTO custom_extension_items ("extensionId", title, data)
       VALUES ($1, $2, $3::jsonb)
       RETURNING id, "extensionId", title, data, version, "createdAt", "updatedAt"`,
      [extensionId, title, JSON.stringify(data)],
    )
    return { item }
  }

  if (op === 'update' || op === 'delete') {
    check(z.uuid().safeParse(body.id).success, '记录编号无效。')
    const prev = await one(db, 'SELECT * FROM custom_extension_items WHERE id = $1 AND "extensionId" = $2', [
      body.id,
      extensionId,
    ])
    check(prev, '未找到该记录。', 404)
    if (body.version !== undefined) {
      check(Number(body.version) === prev.version, '该记录已被其他操作修改，请刷新后再试。', 409)
    }
    if (op === 'delete') {
      await db.query('DELETE FROM custom_extension_items WHERE id = $1 AND "extensionId" = $2', [
        body.id,
        extensionId,
      ])
      return { deletedId: prev.id }
    }
    const title = body.title !== undefined ? String(body.title).trim() : prev.title
    check(title.length >= 1 && title.length <= 240, '标题需在 1 至 240 字之间。')
    const mergedRaw = body.data !== undefined ? { ...(prev.data || {}), ...body.data } : prev.data || {}
    // A hidden field remains recoverable when its key is added back. Only allow writes to active fields.
    const data = { ...prev.data, ...sanitizeItemData(mergedRaw, schema.fields) }
    const item = await one(
      db,
      `UPDATE custom_extension_items
       SET title = $3, data = $4::jsonb, version = version + 1, "updatedAt" = now()
       WHERE id = $1 AND "extensionId" = $2
       RETURNING id, "extensionId", title, data, version, "createdAt", "updatedAt"`,
      [body.id, extensionId, title, JSON.stringify(data)],
    )
    return { item }
  }
  check(false, '不支持的记录操作。')
}

function csvCell(val) {
  return safeCsvCell(Array.isArray(val) ? val.join(' / ') : val)
}

export async function exportExtensionItemsCsv(db, extensionId) {
  const extension = await getCustomExtension(db, extensionId)
  check(extension, '未找到该自定义扩展。', 404)
  const { rows: items } = await db.query(
    'SELECT title, data, "createdAt" FROM custom_extension_items WHERE "extensionId"=$1 ORDER BY "createdAt" DESC, id DESC',
    [extensionId],
  )
  const fields = normalizeExtensionSchema(extension.schema).fields
  const header = ['标题', ...fields.map((f) => f.label), '创建时间']
  const lines = [
    header.map(csvCell).join(','),
    ...items.map((item) =>
      [
        item.title,
        ...fields.map((f) => {
          const v = item.data?.[f.key]
          if (f.type === 'boolean') return v ? '是' : '否'
          return v ?? ''
        }),
        item.createdAt || '',
      ]
        .map(csvCell)
        .join(','),
    ),
  ]
  return {
    filename: `soul-stack-${extension.id}.csv`,
    contentType: 'text/csv; charset=utf-8',
    body: '\uFEFF' + lines.join('\r\n'),
  }
}
