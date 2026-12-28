import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import { check, one, tx } from './db.mjs'
import {
  DB_ENGINES,
  DB_ENGINE_IDS,
  DB_ENV_IDS,
  DB_SSL_MODES,
  EXPORT_FORMATS,
  FILTER_OP_IDS,
  formatExport,
  parseCsvText,
  sanitizeFilename,
} from '../shared/dbstudio.mjs'
import { analyzeSqlRisk, validateCustomWhere } from '../shared/dbstudio-sql.mjs'
import { decryptSecret, encryptSecret, inspectSecretStatus, resetKeyCache } from './dbstudio-crypto.mjs'
import {
  cancelActiveQuery,
  closeAllDbStudioPools,
  closeConnectionPools,
  executeQueryDriver,
  explainDriver,
  fetchTableRowsDriver,
  importRowsDriver,
  introspectDriver,
  mutateTableDriver,
  testConnectionDriver,
} from './dbstudio-drivers.mjs'

const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii')
const HISTORY_RETENTION = 2000
const META_CACHE_TTL_MS = 3 * 60 * 1000
const CONFIRM_TTL_MS = 120 * 1000
const MAX_CONFIRM_TOKENS = 256

let confirmSecret = randomBytes(32)
const confirmTokens = new Map() // token -> { connectionId, actionType, payloadSha256, activeDatabase, activeSchema, requireNameMatch, expiresAt }
const schemaCache = new Map() // `${id}:${version}:${db}:${schema}` -> { fetchedAt, data }

export async function resetDbStudioRuntime() {
  schemaCache.clear()
  confirmTokens.clear()
  confirmSecret = randomBytes(32)
  resetKeyCache()
  await closeAllDbStudioPools()
}

function invalidateSchemaCache(connectionId) {
  for (const key of schemaCache.keys()) {
    if (key.startsWith(`${connectionId}:`)) schemaCache.delete(key)
  }
}

function pruneConfirmTokens() {
  const now = Date.now()
  for (const [tok, meta] of confirmTokens.entries()) {
    if (meta.expiresAt <= now) confirmTokens.delete(tok)
  }
  while (confirmTokens.size >= MAX_CONFIRM_TOKENS) {
    const oldest = confirmTokens.keys().next().value
    if (!oldest) break
    confirmTokens.delete(oldest)
  }
}

function issueConfirmToken({ connectionId, actionType, payloadSha256, activeDatabase = '', activeSchema = '', requireNameMatch = false }) {
  pruneConfirmTokens()
  const nonce = randomBytes(16).toString('hex')
  const mac = createHmac('sha256', confirmSecret)
    .update(`${nonce}|${connectionId}|${actionType}|${payloadSha256}|${activeDatabase}|${activeSchema}`)
    .digest('hex')
    .slice(0, 32)
  const token = `${nonce}.${mac}`
  confirmTokens.set(token, {
    connectionId,
    actionType,
    payloadSha256,
    activeDatabase,
    activeSchema,
    requireNameMatch,
    expiresAt: Date.now() + CONFIRM_TTL_MS,
  })
  return token
}

function verifyAndConsumeConfirmToken({
  token,
  connectionId,
  actionType,
  payloadSha256,
  activeDatabase = '',
  activeSchema = '',
  connectionName = '',
  confirmConnectionName = '',
}) {
  if (!token || typeof token !== 'string') return { ok: false, error: '缺少高危操作确认令牌。' }
  const entry = confirmTokens.get(token)
  if (!entry) return { ok: false, error: '确认令牌无效或已被使用，请重新确认。' }
  if (entry.expiresAt <= Date.now()) {
    confirmTokens.delete(token)
    return { ok: false, error: '确认令牌已过期（120 秒），请重新确认。' }
  }
  const [nonce, mac] = token.split('.')
  const expectedMac = createHmac('sha256', confirmSecret)
    .update(`${nonce}|${connectionId}|${actionType}|${payloadSha256}|${activeDatabase}|${activeSchema}`)
    .digest('hex')
    .slice(0, 32)
  const validMac =
    mac &&
    mac.length === expectedMac.length &&
    timingSafeEqual(Buffer.from(mac, 'utf8'), Buffer.from(expectedMac, 'utf8'))
  if (
    !validMac ||
    entry.connectionId !== connectionId ||
    entry.actionType !== actionType ||
    entry.payloadSha256 !== payloadSha256 ||
    entry.activeDatabase !== activeDatabase ||
    entry.activeSchema !== activeSchema
  ) {
    return { ok: false, error: '确认令牌与当前操作内容不匹配，已拦截。' }
  }
  if (entry.requireNameMatch && String(confirmConnectionName || '').trim() !== String(connectionName || '').trim()) {
    return { ok: false, error: `生产环境高危操作需准确输入连接名称「${connectionName}」方可放行。` }
  }
  // Strictly single-use
  confirmTokens.delete(token)
  return { ok: true }
}

// ===== Self-DB Protection & SQLite Path Guard =====
function soulHomeDir() {
  return process.env.SOUL_HOME || join(homedir(), '.local', 'share', 'soulstack')
}

async function isSoulStackSelfPg(host, port, mainPool) {
  const selfPort = Number(mainPool?.options?.port || process.env.PGPORT || 54836)
  const targetPort = Number(port || 5432)
  if (targetPort !== selfPort) return false
  const h = String(host || '').trim()
  if (!h) return false
  if (['127.0.0.1', 'localhost', '::1'].includes(h.toLowerCase())) return true
  const selfHost = String(mainPool?.options?.host || soulHomeDir())
  try {
    const [r1, r2] = await Promise.all([realpath(h).catch(() => resolve(h)), realpath(selfHost).catch(() => resolve(selfHost))])
    return r1 === r2
  } catch {
    return resolve(h) === resolve(selfHost)
  }
}

async function validateSqlitePath(rawPath, { createIfMissing = false } = {}) {
  const target = String(rawPath || '').trim()
  check(target && isAbsolute(target), 'SQLite 文件路径必须是绝对路径。')
  check(!target.includes('\0') && !target.split('/').includes('..'), 'SQLite 文件路径不合法。')

  const realHome = await realpath(homedir())
  const allowedRoots = [realHome]
  if (process.env.SOULSTACK_DBSTUDIO_ALLOW_TMP_SQLITE === '1' || process.env.SOULSTACK_BACKUP_DIR) {
    try {
      allowedRoots.push(await realpath(tmpdir()))
    } catch {}
  }

  // Walk up to nearest existing ancestor verifying zero symlinks along path
  let probe = resolve(target)
  const missing = []
  let resolvedFinal = null
  let exists = false
  while (true) {
    try {
      const st = await lstat(probe)
      check(!st.isSymbolicLink(), 'SQLite 文件及其父目录不允许是符号链接。')
      const realAncestor = await realpath(probe)
      resolvedFinal = missing.length ? join(realAncestor, ...missing.reverse()) : realAncestor
      exists = missing.length === 0
      break
    } catch (err) {
      if (err.status) throw err
      const parent = dirname(probe)
      if (parent === probe) check(false, '无法校验 SQLite 文件路径。')
      missing.push(basename(probe))
      probe = parent
    }
  }

  const insideAllowed = allowedRoots.some((root) => {
    const rel = relative(root, resolvedFinal)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  })
  check(insideAllowed, 'SQLite 文件必须位于当前用户主目录内。')

  // Denylist sensitive directories and SoulStack internal directory
  const deniedDirs = [
    await realpath(soulHomeDir()).catch(() => resolve(soulHomeDir())),
    join(realHome, '.ssh'),
    join(realHome, '.gnupg'),
    join(realHome, '.aws'),
    join(realHome, '.codex'),
    join(realHome, '.gemini'),
  ]
  for (const denied of deniedDirs) {
    const rel = relative(denied, resolvedFinal)
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
      check(false, '安全限制：禁止打开 SoulStack 内部数据目录或系统敏感凭据目录中的文件。', 403)
    }
  }
  check(!basename(resolvedFinal).startsWith('.dbstudio-master'), '禁止打开密钥文件。', 403)

  if (!exists) {
    check(createIfMissing, '指定的 SQLite 文件不存在。如需新建空库，请显式勾选「不存在时新建文件」。', 400)
    return resolvedFinal
  }

  const st = await stat(resolvedFinal)
  check(st.isFile(), '目标路径不是普通文件。')
  if (st.size > 0) {
    const fh = await open(resolvedFinal, 'r')
    try {
      const buf = Buffer.alloc(16)
      const { bytesRead } = await fh.read(buf, 0, 16, 0)
      check(bytesRead === 16 && buf.equals(SQLITE_MAGIC), '该文件不是有效的 SQLite 3 数据库文件（魔数校验失败）。', 400)
    } finally {
      await fh.close()
    }
  }
  return resolvedFinal
}

// ===== Connection Serialization & Sanitization =====
async function sanitizeConnectionRow(row) {
  const passwordStatus = await inspectSecretStatus(row.secretCiphertext)
  const { secretCiphertext, ...pub } = row
  return {
    ...pub,
    hasPassword: Boolean(secretCiphertext),
    passwordStatus,
  }
}

async function resolveRuntimeConfig(pool, connectionId) {
  check(z.uuid().safeParse(connectionId).success, '连接编号无效。')
  const row = await one(pool, 'SELECT * FROM db_connections WHERE id = $1 AND "deletedAt" IS NULL', [connectionId])
  check(row, '未找到该数据库连接。', 404)
  let password = ''
  if (row.secretCiphertext) {
    const dec = await decryptSecret(row.secretCiphertext, row.id)
    if (!dec.ok) {
      check(false, '该连接的加密凭据与当前本机主密钥不匹配（可能来自跨机备份恢复），请编辑连接重新输入密码。', 409)
    }
    password = dec.value
  }
  let effectiveReadOnly = Boolean(row.readOnly)
  let effectiveDatabase = row.databaseName
  if (row.engine === 'postgres') {
    const isSelf = await isSoulStackSelfPg(row.host, row.port, pool)
    if (isSelf && !process.env.SOULSTACK_DBSTUDIO_TEST_ALLOW_LOCAL_PG) {
      effectiveReadOnly = true
      effectiveDatabase = pool?.options?.database || 'soul_stack'
    }
  }
  if (row.engine === 'sqlite') {
    await validateSqlitePath(row.filePath, { createIfMissing: false })
  }
  return {
    ...row,
    readOnly: effectiveReadOnly,
    databaseName: effectiveDatabase,
    password,
  }
}

// ===== Validation Schemas =====
const connectionFieldsSchema = z.object({
  name: z.string().trim().min(1, '请填写连接名称。').max(80),
  engine: z.enum(DB_ENGINE_IDS),
  environment: z.enum(DB_ENV_IDS).default('local'),
  groupName: z.string().trim().max(60).default(''),
  projectId: z.uuid().nullable().optional(),
  host: z.string().trim().max(500).default(''),
  port: z.number().int().min(1).max(65535).nullable().optional(),
  databaseName: z.string().trim().max(200).default(''),
  schemaName: z.string().trim().max(200).default(''),
  username: z.string().trim().max(200).default(''),
  filePath: z.string().trim().max(1024).default(''),
  sslMode: z.enum(DB_SSL_MODES).default('disable'),
  readOnly: z.boolean().default(true),
  queryTimeoutMs: z.number().int().min(1000).max(120000).default(15000),
  maxRows: z.number().int().min(10).max(5000).default(500),
  password: z.string().max(1000).optional(),
  clearPassword: z.boolean().optional(),
  createIfMissing: z.boolean().optional(),
})

// Preserve PostgreSQL microseconds when sending the revision through JSON.
// Date.toISOString() would conflate distinct saves within one millisecond.
const tabRevision = 'EXTRACT(EPOCH FROM "updatedAt")::text'

function consoleContent(value) {
  const text = String(value ?? '')
  if (text.length > 500000) check([...text].length <= 500000, 'SQL 超过 50 万个字符，请缩短后再保存。')
  return text
}

// ===== 1. GET /api/db/state =====
export async function dbStudioState(pool) {
  const { connections, tabs, savedQueries, history } = await tx(
    pool,
    async (db) => {
      const connRes = await db.query(
        'SELECT * FROM db_connections WHERE "deletedAt" IS NULL ORDER BY "isBuiltin" DESC, "groupName" ASC, name ASC',
      )
      const tabRes = await db.query(`SELECT *, ${tabRevision} AS revision FROM db_console_tabs ORDER BY ordinal ASC, "createdAt" ASC`)
      const sqRes = await db.query('SELECT * FROM db_saved_queries ORDER BY "updatedAt" DESC LIMIT 200')
      const histRes = await db.query('SELECT * FROM db_query_history ORDER BY "executedAt" DESC LIMIT 80')
      return {
        connections: connRes.rows,
        tabs: tabRes.rows,
        savedQueries: sqRes.rows,
        history: histRes.rows,
      }
    },
    false,
  )
  const sanitized = await Promise.all(connections.map(sanitizeConnectionRow))
  return { connections: sanitized, tabs, savedQueries, history }
}

// ===== 2. CONNECTIONS CRUD + BUILTIN + TEST =====
export async function manageConnection(pool, body) {
  check(body && typeof body === 'object' && !Array.isArray(body), '连接参数无效。')
  const op = body.op

  if (op === 'ensure_builtin') {
    const host = String(pool?.options?.host || soulHomeDir())
    const port = Number(pool?.options?.port || process.env.PGPORT || 54836)
    const databaseName = String(pool?.options?.database || 'soul_stack')
    const username = String(pool?.options?.user || 'soulstack')
    const row = await tx(pool, async (db) => {
      const existing = await one(
        db,
        'SELECT * FROM db_connections WHERE "isBuiltin" = true AND "deletedAt" IS NULL LIMIT 1',
      )
      if (existing) return existing
      return one(
        db,
        `INSERT INTO db_connections
           (name, engine, environment, "groupName", host, port, "databaseName", "schemaName", username, "sslMode", "readOnly", "isBuiltin", "queryTimeoutMs", "maxRows")
         VALUES ($1, 'postgres', 'local', '内置', $2, $3, $4, 'public', $5, 'disable', true, true, 15000, 500)
         ON CONFLICT ("isBuiltin") WHERE "isBuiltin" = true AND "deletedAt" IS NULL
         DO UPDATE SET "updatedAt" = now()
         RETURNING *`,
        ['SoulStack 本机库（只读）', host, port, databaseName, username],
      )
    })
    return { connection: await sanitizeConnectionRow(row) }
  }

  if (op === 'delete') {
    check(z.uuid().safeParse(body.id).success, '连接编号无效。')
    const deleted = await tx(pool, async (db) => {
      const row = await one(
        db,
        'UPDATE db_connections SET "deletedAt" = now(), "secretCiphertext" = NULL, "updatedAt" = now() WHERE id = $1 AND "deletedAt" IS NULL RETURNING id',
        [body.id],
      )
      check(row, '未找到该连接。', 404)
      return row
    })
    invalidateSchemaCache(body.id)
    await closeConnectionPools(body.id)
    return { deletedId: deleted.id }
  }

  if (op === 'create') {
    const parsed = connectionFieldsSchema.safeParse(body)
    check(parsed.success, parsed.error?.issues?.[0]?.message || '连接表单字段无效。')
    const data = parsed.data
    let filePath = data.filePath
    let readOnly = data.readOnly
    let databaseName = data.databaseName
    let port = data.port ?? DB_ENGINES[data.engine].defaultPort

    if (data.engine === 'sqlite') {
      filePath = await validateSqlitePath(data.filePath, { createIfMissing: Boolean(data.createIfMissing) })
      if (data.createIfMissing) {
        // Touch/initialize empty SQLite file safely via worker when requested
        await testConnectionDriver({ engine: 'sqlite', filePath, readOnly: false, queryTimeoutMs: 5000 })
      }
      port = null
    } else {
      check(data.host.trim().length > 0, '请填写数据库主机地址。')
      if (data.engine === 'postgres') {
        const isSelf = await isSoulStackSelfPg(data.host, port, pool)
        if (isSelf && !process.env.SOULSTACK_DBSTUDIO_TEST_ALLOW_LOCAL_PG) {
          readOnly = true
          databaseName = pool?.options?.database || 'soul_stack'
        }
      }
    }

    const row = await tx(pool, async (db) => {
      const inserted = await one(
        db,
        `INSERT INTO db_connections
           (name, engine, environment, "groupName", "projectId", host, port, "databaseName", "schemaName", username, "filePath", "sslMode", "readOnly", "queryTimeoutMs", "maxRows")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         RETURNING *`,
        [
          data.name,
          data.engine,
          data.environment,
          data.groupName,
          data.projectId ?? null,
          data.engine === 'sqlite' ? '' : data.host,
          port,
          databaseName,
          data.schemaName || DB_ENGINES[data.engine].defaultSchema,
          data.username,
          filePath,
          data.engine === 'sqlite' ? 'disable' : data.sslMode,
          readOnly,
          data.queryTimeoutMs,
          data.maxRows,
        ],
      )
      if (data.password) {
        const cipher = await encryptSecret(data.password, inserted.id)
        return one(db, 'UPDATE db_connections SET "secretCiphertext" = $2 WHERE id = $1 RETURNING *', [inserted.id, cipher])
      }
      return inserted
    })
    return { connection: await sanitizeConnectionRow(row) }
  }

  if (op === 'update') {
    check(z.uuid().safeParse(body.id).success, '连接编号无效。')
    const existing = await one(pool, 'SELECT * FROM db_connections WHERE id = $1 AND "deletedAt" IS NULL', [body.id])
    check(existing, '未找到该连接。', 404)
    const parsed = connectionFieldsSchema.safeParse({
      name: body.name ?? existing.name,
      engine: existing.isBuiltin ? existing.engine : (body.engine ?? existing.engine),
      environment: body.environment ?? existing.environment,
      groupName: body.groupName ?? existing.groupName,
      projectId: body.projectId === undefined ? existing.projectId : body.projectId,
      host: existing.isBuiltin ? existing.host : (body.host ?? existing.host),
      port: existing.isBuiltin ? existing.port : (body.port === undefined ? existing.port : body.port),
      databaseName: existing.isBuiltin ? existing.databaseName : (body.databaseName ?? existing.databaseName),
      schemaName: body.schemaName ?? existing.schemaName,
      username: existing.isBuiltin ? existing.username : (body.username ?? existing.username),
      filePath: body.filePath ?? existing.filePath,
      sslMode: body.sslMode ?? existing.sslMode,
      readOnly: existing.isBuiltin ? true : (body.readOnly ?? existing.readOnly),
      queryTimeoutMs: body.queryTimeoutMs ?? existing.queryTimeoutMs,
      maxRows: body.maxRows ?? existing.maxRows,
      password: body.password,
      clearPassword: body.clearPassword,
      createIfMissing: body.createIfMissing,
    })
    check(parsed.success, parsed.error?.issues?.[0]?.message || '连接更新参数无效。')
    const data = parsed.data
    let filePath = data.filePath
    let readOnly = existing.isBuiltin ? true : data.readOnly
    let databaseName = data.databaseName
    let port = data.port ?? DB_ENGINES[data.engine].defaultPort

    if (data.engine === 'sqlite') {
      filePath = await validateSqlitePath(data.filePath, { createIfMissing: Boolean(data.createIfMissing) })
      port = null
    } else if (data.engine === 'postgres') {
      const isSelf = await isSoulStackSelfPg(data.host, port, pool)
      if (isSelf && !process.env.SOULSTACK_DBSTUDIO_TEST_ALLOW_LOCAL_PG) {
        readOnly = true
        databaseName = pool?.options?.database || 'soul_stack'
      }
    }

    let nextCipher = existing.secretCiphertext
    if (data.clearPassword) {
      nextCipher = null
    } else if (typeof data.password === 'string' && data.password.length > 0) {
      nextCipher = await encryptSecret(data.password, existing.id)
    }

    const updated = await tx(pool, (db) =>
      one(
        db,
        `UPDATE db_connections
         SET name=$2, engine=$3, environment=$4, "groupName"=$5, "projectId"=$6, host=$7, port=$8,
             "databaseName"=$9, "schemaName"=$10, username=$11, "filePath"=$12, "sslMode"=$13,
             "readOnly"=$14, "queryTimeoutMs"=$15, "maxRows"=$16, "secretCiphertext"=$17,
             version = version + 1, "updatedAt" = now()
         WHERE id = $1 AND "deletedAt" IS NULL
         RETURNING *`,
        [
          existing.id,
          data.name,
          data.engine,
          data.environment,
          data.groupName,
          data.projectId ?? null,
          data.engine === 'sqlite' ? '' : data.host,
          port,
          databaseName,
          data.schemaName,
          data.username,
          filePath,
          data.engine === 'sqlite' ? 'disable' : data.sslMode,
          readOnly,
          data.queryTimeoutMs,
          data.maxRows,
          nextCipher,
        ],
      ),
    )
    invalidateSchemaCache(existing.id)
    await closeConnectionPools(existing.id)
    return { connection: await sanitizeConnectionRow(updated) }
  }

  check(false, '不支持的连接操作。')
}

export async function testUnsavedConnection(pool, body) {
  check(body && typeof body === 'object' && !Array.isArray(body), '连接参数无效。')
  // SECURITY: Never load any stored secretCiphertext from DB on ad-hoc pre-test!
  const parsed = connectionFieldsSchema.safeParse({
    ...body,
    name: body.name || '预测试连接',
  })
  check(parsed.success, parsed.error?.issues?.[0]?.message || '连接参数无效。')
  const data = parsed.data
  let filePath = data.filePath
  if (data.engine === 'sqlite') {
    filePath = await validateSqlitePath(data.filePath, { createIfMissing: false })
  }
  const res = await testConnectionDriver({
    engine: data.engine,
    host: data.host,
    port: data.port ?? DB_ENGINES[data.engine].defaultPort,
    databaseName: data.databaseName,
    username: data.username,
    password: data.password || '',
    filePath,
    sslMode: data.sslMode,
    readOnly: true,
    queryTimeoutMs: Math.min(data.queryTimeoutMs, 15000),
  })
  return res
}

export async function testSavedConnection(pool, connectionId, overrides = {}) {
  const cfg = await resolveRuntimeConfig(pool, connectionId)
  // SECURITY: If caller attempts to override host/port/username/filePath/sslMode, NEVER reuse stored secret!
  const targetMutated = ['host', 'port', 'username', 'filePath', 'sslMode'].some(
    (k) => overrides && overrides[k] !== undefined && overrides[k] !== cfg[k],
  )
  if (targetMutated && !overrides.password && cfg.password) {
    check(false, '修改连接目标参数后需重新输入密码才能测试连接。', 403)
  }
  try {
    const res = await testConnectionDriver({ ...cfg, readOnly: true })
    await pool.query(
      'UPDATE db_connections SET "lastTestedAt" = now(), "lastTestStatus" = $2, "lastServerVersion" = $3, "lastError" = NULL WHERE id = $1',
      [connectionId, 'ok', res.serverVersion || null],
    )
    return res
  } catch (err) {
    const msg = err?.message || '连接测试失败。'
    await pool.query(
      'UPDATE db_connections SET "lastTestedAt" = now(), "lastTestStatus" = $2, "lastError" = $3 WHERE id = $1',
      [connectionId, 'error', msg.slice(0, 500)],
    )
    throw Object.assign(new Error(msg), { status: err?.status || 400 })
  }
}

// ===== 3. SCHEMA INTROSPECTION & TABLE DDL =====
export async function getConnectionSchema(pool, connectionId, { database = '', schema = '', refresh = false } = {}) {
  const cfg = await resolveRuntimeConfig(pool, connectionId)
  const cacheKey = `${cfg.id}:${cfg.version}:${database}:${schema}`
  if (!refresh) {
    const hit = schemaCache.get(cacheKey)
    if (hit && Date.now() - hit.fetchedAt < META_CACHE_TTL_MS) {
      return hit.data
    }
  }
  const data = await introspectDriver(cfg, { database, schema })
  schemaCache.set(cacheKey, { fetchedAt: Date.now(), data })
  return data
}

export async function getTableDetail(pool, connectionId, { database = '', schema = '', table = '', refresh = false } = {}) {
  check(table && typeof table === 'string', '请指定表名。')
  const meta = await getConnectionSchema(pool, connectionId, { database, schema, refresh })
  const found = [...meta.tables, ...meta.views].find((t) => t.name === table)
  check(found, `未找到表或视图「${table}」。`, 404)
  return { table: found, activeDatabase: meta.activeDatabase, activeSchema: meta.activeSchema }
}

// ===== 4. HISTORY LOGGING =====
async function recordHistory(pool, entry) {
  try {
    await pool.query(
      `INSERT INTO db_query_history
         ("connectionId", "connectionName", engine, environment, "activeDatabase", "activeSchema", sql, source, "riskLevel", status, "durationMs", "rowCount", "affectedRows", "errorMessage")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        entry.connectionId ?? null,
        entry.connectionName || '',
        entry.engine || '',
        entry.environment || 'local',
        entry.activeDatabase || '',
        entry.activeSchema || '',
        String(entry.sql || '').slice(0, 50000),
        entry.source || 'console',
        entry.riskLevel || 'READ',
        entry.status || 'ok',
        Math.max(0, Math.round(Number(entry.durationMs) || 0)),
        entry.rowCount ?? null,
        entry.affectedRows ?? null,
        entry.errorMessage ? String(entry.errorMessage).slice(0, 1000) : null,
      ],
    )
    // Trim history beyond retention cap
    await pool.query(
      `DELETE FROM db_query_history WHERE id IN (
         SELECT id FROM db_query_history ORDER BY "executedAt" DESC OFFSET $1
       )`,
      [HISTORY_RETENTION],
    )
  } catch {}
}

// ===== 5. EXECUTE SQL WITH GUARDRAILS =====
export async function executeStudioQuery(pool, body) {
  check(body && typeof body === 'object', '查询参数无效。')
  const {
    connectionId,
    sql = '',
    database = '',
    schema = '',
    maxRows,
    queryId = null,
    confirmToken = null,
    confirmConnectionName = '',
  } = body
  check(typeof sql === 'string' && sql.trim().length > 0 && sql.length <= 200_000, '请输入有效的 SQL 语句。')
  const cfg = await resolveRuntimeConfig(pool, connectionId)
  const risk = analyzeSqlRisk(sql, cfg.engine)
  check(risk.statementCount > 0, '未检测到可执行的 SQL 语句。')

  // Gate 1: Read-only connections reject ALL non-READ statements
  if (cfg.readOnly && risk.level !== 'READ') {
    await recordHistory(pool, {
      connectionId: cfg.id,
      connectionName: cfg.name,
      engine: cfg.engine,
      environment: cfg.environment,
      activeDatabase: database || cfg.databaseName,
      activeSchema: schema || cfg.schemaName,
      sql,
      source: 'console',
      riskLevel: risk.level,
      status: 'blocked',
      errorMessage: '只读连接禁止写操作：' + risk.reasons.join('；'),
    })
    check(false, `当前连接为只读模式，已拦截非只读语句：${risk.reasons.join('；') || risk.level}`, 403)
  }

  // Gate 2: Confirmation gate for WRITE_RISKY (always) or WRITE_SAFE on prod
  const needsConfirm = risk.level === 'WRITE_RISKY' || (cfg.environment === 'prod' && risk.level !== 'READ')
  const requireNameMatch = cfg.environment === 'prod' && risk.level === 'WRITE_RISKY'
  if (needsConfirm) {
    const payloadSha256 = createHash('sha256').update(sql).digest('hex')
    if (!confirmToken) {
      const token = issueConfirmToken({
        connectionId: cfg.id,
        actionType: 'query',
        payloadSha256,
        activeDatabase: database || '',
        activeSchema: schema || '',
        requireNameMatch,
      })
      return {
        requiresConfirmation: true,
        confirmToken: token,
        requireNameMatch,
        connectionName: cfg.name,
        environment: cfg.environment,
        risk,
        summary: risk.reasons.join('；') || '高危写操作需要确认',
      }
    }
    const verified = verifyAndConsumeConfirmToken({
      token: confirmToken,
      connectionId: cfg.id,
      actionType: 'query',
      payloadSha256,
      activeDatabase: database || '',
      activeSchema: schema || '',
      connectionName: cfg.name,
      confirmConnectionName,
    })
    check(verified.ok, verified.error, 409)
  }

  const started = Date.now()
  try {
    const res = await executeQueryDriver(cfg, {
      sql,
      database,
      schema,
      maxRows: Math.min(Number(maxRows) || cfg.maxRows || 500, 5000),
      queryId,
      forceReadOnly: risk.level === 'READ',
    })
    const totalRows = res.results.reduce((s, r) => s + (r.rowCount || 0), 0)
    const totalAffected = res.results.reduce((s, r) => s + (r.affectedRows || 0), 0)
    if (risk.level !== 'READ') invalidateSchemaCache(cfg.id)
    await recordHistory(pool, {
      connectionId: cfg.id,
      connectionName: cfg.name,
      engine: cfg.engine,
      environment: cfg.environment,
      activeDatabase: database || cfg.databaseName,
      activeSchema: schema || cfg.schemaName,
      sql,
      source: 'console',
      riskLevel: risk.level,
      status: 'ok',
      durationMs: Date.now() - started,
      rowCount: totalRows,
      affectedRows: totalAffected || null,
    })
    return { ok: true, risk, ...res, totalDurationMs: Date.now() - started }
  } catch (err) {
    await recordHistory(pool, {
      connectionId: cfg.id,
      connectionName: cfg.name,
      engine: cfg.engine,
      environment: cfg.environment,
      activeDatabase: database || cfg.databaseName,
      activeSchema: schema || cfg.schemaName,
      sql,
      source: 'console',
      riskLevel: risk.level,
      status: err?.cancelled ? 'cancelled' : 'error',
      durationMs: Date.now() - started,
      errorMessage: err?.message,
    })
    throw err
  }
}

export async function cancelStudioQuery(queryId) {
  check(typeof queryId === 'string' && queryId.length >= 4 && queryId.length <= 128, '查询编号无效。')
  return cancelActiveQuery(queryId)
}

// ===== 6. TABLE ROWS, MUTATE, IMPORT, EXPORT, EXPLAIN =====
const rowsSchema = z.object({
  database: z.string().max(200).optional().default(''),
  schema: z.string().max(200).optional().default(''),
  table: z.string().min(1).max(200),
  page: z.number().int().min(1).max(100000).optional().default(1),
  pageSize: z.number().int().min(1).max(1000).optional().default(100),
  sort: z
    .object({
      column: z.string().min(1).max(200),
      dir: z.enum(['asc', 'desc']).default('asc'),
    })
    .nullable()
    .optional(),
  filters: z
    .array(
      z.object({
        column: z.string().min(1).max(200),
        op: z.enum(FILTER_OP_IDS),
        value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
      }),
    )
    .max(20)
    .optional()
    .default([]),
  customWhere: z.string().max(1500).optional().default(''),
  countExact: z.boolean().optional().default(false),
})

export async function getTableRows(pool, connectionId, body) {
  const parsed = rowsSchema.safeParse(body)
  check(parsed.success, parsed.error?.issues?.[0]?.message || '分页参数无效。')
  const cfg = await resolveRuntimeConfig(pool, connectionId)
  if (parsed.data.customWhere) {
    const checked = validateCustomWhere(parsed.data.customWhere, cfg.engine)
    check(checked.ok, checked.error, 400)
  }
  return fetchTableRowsDriver(cfg, parsed.data)
}

const mutateSchema = z.object({
  database: z.string().max(200).optional().default(''),
  schema: z.string().max(200).optional().default(''),
  table: z.string().min(1).max(200),
  dryRun: z.boolean().optional().default(false),
  confirmToken: z.string().nullable().optional(),
  confirmConnectionName: z.string().nullable().optional(),
  inserts: z.array(z.object({ values: z.record(z.string(), z.any()) })).max(500).optional().default([]),
  updates: z
    .array(
      z.object({
        pk: z.record(z.string(), z.any()),
        changes: z.record(z.string(), z.any()),
        original: z.record(z.string(), z.any()).optional().default({}),
      }),
    )
    .max(500)
    .optional()
    .default([]),
  deletes: z
    .array(
      z.object({
        pk: z.record(z.string(), z.any()),
        original: z.record(z.string(), z.any()).optional().default({}),
      }),
    )
    .max(500)
    .optional()
    .default([]),
})

export async function mutateTableRows(pool, connectionId, body) {
  const parsed = mutateSchema.safeParse(body)
  check(parsed.success, parsed.error?.issues?.[0]?.message || '暂存变更参数无效。')
  const req = parsed.data
  check(req.inserts.length + req.updates.length + req.deletes.length > 0, '没有待提交的修改。')
  const cfg = await resolveRuntimeConfig(pool, connectionId)

  if (req.dryRun) {
    return mutateTableDriver(cfg, req)
  }
  check(!cfg.readOnly, '当前连接为只读模式，禁止提交数据修改。', 403)

  const hasDeletes = req.deletes.length > 0
  const needsConfirm = cfg.environment === 'prod' || req.deletes.length >= 5
  const requireNameMatch = cfg.environment === 'prod' && hasDeletes
  if (needsConfirm) {
    const payloadSha256 = createHash('sha256')
      .update(JSON.stringify({ table: req.table, inserts: req.inserts, updates: req.updates, deletes: req.deletes }))
      .digest('hex')
    if (!req.confirmToken) {
      const token = issueConfirmToken({
        connectionId: cfg.id,
        actionType: 'mutate',
        payloadSha256,
        activeDatabase: req.database,
        activeSchema: req.schema,
        requireNameMatch,
      })
      const preview = await mutateTableDriver(cfg, { ...req, dryRun: true })
      return {
        requiresConfirmation: true,
        confirmToken: token,
        requireNameMatch,
        connectionName: cfg.name,
        environment: cfg.environment,
        previewSql: preview.previewSql,
        summary: `即将提交 ${req.inserts.length} 条新增、${req.updates.length} 条修改、${req.deletes.length} 条删除。`,
      }
    }
    const verified = verifyAndConsumeConfirmToken({
      token: req.confirmToken,
      connectionId: cfg.id,
      actionType: 'mutate',
      payloadSha256,
      activeDatabase: req.database,
      activeSchema: req.schema,
      connectionName: cfg.name,
      confirmConnectionName: req.confirmConnectionName || '',
    })
    check(verified.ok, verified.error, 409)
  }

  const started = Date.now()
  try {
    const res = await mutateTableDriver(cfg, req)
    await recordHistory(pool, {
      connectionId: cfg.id,
      connectionName: cfg.name,
      engine: cfg.engine,
      environment: cfg.environment,
      activeDatabase: req.database || cfg.databaseName,
      activeSchema: req.schema || cfg.schemaName,
      sql: (res.previewSql || []).join('\n'),
      source: 'grid_edit',
      riskLevel: hasDeletes ? 'WRITE_RISKY' : 'WRITE_SAFE',
      status: 'ok',
      durationMs: Date.now() - started,
      affectedRows: res.affectedRows,
    })
    return { ok: true, ...res }
  } catch (err) {
    await recordHistory(pool, {
      connectionId: cfg.id,
      connectionName: cfg.name,
      engine: cfg.engine,
      environment: cfg.environment,
      activeDatabase: req.database || cfg.databaseName,
      activeSchema: req.schema || cfg.schemaName,
      sql: `/* grid_edit ${req.table} */`,
      source: 'grid_edit',
      riskLevel: hasDeletes ? 'WRITE_RISKY' : 'WRITE_SAFE',
      status: 'error',
      durationMs: Date.now() - started,
      errorMessage: err?.message,
    })
    throw err
  }
}

export async function importTableRows(pool, connectionId, body) {
  check(body && typeof body === 'object', '导入参数无效。')
  const {
    database = '',
    schema = '',
    table = '',
    format = 'csv',
    content = '',
    records: rawRecords = null,
    mapping = {},
    emptyAsNull = true,
    dryRun = false,
    confirmToken = null,
    confirmConnectionName = '',
  } = body
  check(table && typeof table === 'string', '请指定目标表。')
  check(format === 'csv' || format === 'json', '仅支持 CSV 或 JSON 导入。')
  const cfg = await resolveRuntimeConfig(pool, connectionId)

  let records = []
  let headers = []
  if (Array.isArray(rawRecords)) {
    records = rawRecords
    headers = records[0] ? Object.keys(records[0]) : []
  } else if (format === 'csv') {
    const parsed = parseCsvText(content, 10000)
    check(!parsed.truncated, '单次导入最多 10,000 行，请分批导入。')
    headers = parsed.headers
    records = parsed.records
  } else {
    let parsed
    try {
      parsed = JSON.parse(String(content || ''))
    } catch {
      check(false, 'JSON 格式无法解析。')
    }
    check(Array.isArray(parsed), 'JSON 导入必须是对象数组。')
    records = parsed
    headers = records[0] && typeof records[0] === 'object' ? Object.keys(records[0]) : []
  }
  check(records.length > 0, '导入内容为空，未解析到数据行。')
  check(records.length <= 10000, '单次导入最多 10,000 行，请分批导入。')
  check(records.every(r => r && typeof r === 'object' && !Array.isArray(r)), '导入的每一行都必须是对象。')
  check(mapping && typeof mapping === 'object' && !Array.isArray(mapping), '字段映射无效。')
  const mapped = Object.entries(mapping).filter(([,v])=>v)
  check(mapped.every(([key,value]) => typeof value==='string' && records.some(row=>Object.hasOwn(row,key))),
    '映射包含未找到的源列，请重新映射。')
  check(new Set(mapped.map(([,v])=>v)).size===mapped.length, '多个源列不能映射到同一目标列。')

  if (dryRun) {
    const res = await importRowsDriver(cfg, { database, schema, table, mapping, records, emptyAsNull, dryRun: true })
    return { ...res, headers }
  }
  check(!cfg.readOnly, '当前连接为只读模式，禁止导入写入。', 403)

  if (cfg.environment === 'prod') {
    const payloadSha256 = createHash('sha256')
      .update(JSON.stringify({ table, mapping, records, emptyAsNull }))
      .digest('hex')
    if (!confirmToken) {
      const token = issueConfirmToken({
        connectionId: cfg.id,
        actionType: 'import',
        payloadSha256,
        activeDatabase: database,
        activeSchema: schema,
        requireNameMatch: true,
      })
      return {
        requiresConfirmation: true,
        confirmToken: token,
        requireNameMatch: true,
        connectionName: cfg.name,
        environment: cfg.environment,
        summary: `即将向生产环境表「${table}」导入 ${records.length} 行数据。`,
      }
    }
    const verified = verifyAndConsumeConfirmToken({
      token: confirmToken,
      connectionId: cfg.id,
      actionType: 'import',
      payloadSha256,
      activeDatabase: database,
      activeSchema: schema,
      connectionName: cfg.name,
      confirmConnectionName,
    })
    check(verified.ok, verified.error, 409)
  }

  const started = Date.now()
  try {
    const res = await importRowsDriver(cfg, { database, schema, table, mapping, records, emptyAsNull, dryRun: false })
    await recordHistory(pool, {
      connectionId: cfg.id,
      connectionName: cfg.name,
      engine: cfg.engine,
      environment: cfg.environment,
      activeDatabase: database || cfg.databaseName,
      activeSchema: schema || cfg.schemaName,
      sql: `/* IMPORT ${format.toUpperCase()} -> ${table} (${res.inserted} rows) */`,
      source: 'import',
      riskLevel: 'WRITE_SAFE',
      status: 'ok',
      durationMs: Date.now() - started,
      affectedRows: res.inserted,
    })
    return { ok: true, ...res }
  } catch (err) {
    await recordHistory(pool, {
      connectionId: cfg.id,
      connectionName: cfg.name,
      engine: cfg.engine,
      environment: cfg.environment,
      activeDatabase: database || cfg.databaseName,
      activeSchema: schema || cfg.schemaName,
      sql: `/* IMPORT ${format.toUpperCase()} -> ${table} */`,
      source: 'import',
      riskLevel: 'WRITE_SAFE',
      status: 'error',
      durationMs: Date.now() - started,
      errorMessage: err?.message,
    })
    throw err
  }
}

export async function explainStudioQuery(pool, body) {
  check(body && typeof body === 'object', '执行计划参数无效。')
  const { connectionId, sql = '', database = '', schema = '', analyze = false } = body
  check(typeof sql === 'string' && sql.trim().length > 0 && sql.length <= 100_000, '请输入需要分析的 SQL。')
  const cfg = await resolveRuntimeConfig(pool, connectionId)
  const risk = analyzeSqlRisk(sql, cfg.engine)
  // SECURITY (P0-2): Strictly enforce SINGLE statement & pure READ for EXPLAIN / EXPLAIN ANALYZE!
  check(risk.statementCount === 1, '执行计划每次仅支持分析单条查询语句。', 400)
  check(risk.level === 'READ', `安全限制：执行计划仅支持只读查询语句（已拦截：${risk.reasons.join('；') || risk.level}）。`, 403)
  const cleanSql = risk.statements[0].sql
  const started = Date.now()
  const plan = await explainDriver(cfg, { sql: cleanSql, database, schema, analyze: Boolean(analyze) })
  await recordHistory(pool, {
    connectionId: cfg.id,
    connectionName: cfg.name,
    engine: cfg.engine,
    environment: cfg.environment,
    activeDatabase: database || cfg.databaseName,
    activeSchema: schema || cfg.schemaName,
    sql: (analyze ? 'EXPLAIN ANALYZE ' : 'EXPLAIN ') + cleanSql,
    source: 'explain',
    riskLevel: 'READ',
    status: 'ok',
    durationMs: Date.now() - started,
  })
  return plan
}

export async function exportStudioData(pool, body) {
  check(body && typeof body === 'object', '导出参数无效。')
  const {
    connectionId,
    mode = 'query',
    format = 'csv',
    database = '',
    schema = '',
    table = '',
    sql = '',
    sort = null,
    filters = [],
    customWhere = '',
    limit = 10000,
  } = body
  check(EXPORT_FORMATS.includes(format), '不支持的导出格式。')
  const cfg = await resolveRuntimeConfig(pool, connectionId)
  const cap = Math.trunc(Math.min(Math.max(Number(limit) || 10000, 1), 50000))

  let columns = []
  let rows = []
  let tableName = table || 'query_result'
  let schemaName = schema || ''

  if (mode === 'table') {
    check(table, '请指定要导出的表。')
    if (customWhere) {
      const checked = validateCustomWhere(customWhere, cfg.engine)
      check(checked.ok, checked.error, 400)
    }
    const fetched = await fetchTableRowsDriver(cfg, {
      database,
      schema,
      table,
      page: 1,
      pageSize: cap,
      exporting: true,
      sort,
      filters,
      customWhere,
      countExact: false,
    })
    columns = fetched.columns
    rows = fetched.rows
    schemaName = fetched.schema || schema
  } else {
    check(typeof sql === 'string' && sql.trim().length > 0, '请提供要导出的 SQL 查询。')
    const risk = analyzeSqlRisk(sql, cfg.engine)
    // SECURITY (P0-2): Strictly enforce SINGLE statement & pure READ on custom SQL export!
    check(risk.statementCount === 1, '导出仅支持单条 SELECT 查询语句。', 400)
    check(risk.level === 'READ', `安全限制：导出接口仅允许纯只读查询（已拦截：${risk.reasons.join('；') || risk.level}）。`, 403)
    const execRes = await executeQueryDriver(cfg, {
      sql: risk.statements[0].sql,
      database,
      schema,
      maxRows: cap,
      forceReadOnly: true,
      exporting: true,
    })
    const first = execRes.results[0] || { columns: [], rows: [] }
    columns = first.columns
    rows = first.rows
  }

  const out = formatExport({ format, columns, rows, tableName, schemaName, engine: cfg.engine })
  out.filename = sanitizeFilename(out.filename, `export.${format === 'markdown' ? 'md' : format}`)
  return out
}

// ===== 7. CONSOLE TABS, SAVED QUERIES & HISTORY =====
export async function manageConsoleTab(pool, body) {
  check(body && typeof body === 'object', '标签参数无效。')
  const op = body.op
  if (op === 'create') {
    const content = consoleContent(body.content)
    const title = String(body.title || '控制台').trim().slice(0, 120) || '控制台'
    const row = await tx(pool, async (db) => {
      const maxRow = await one(db, 'SELECT COALESCE(MAX(ordinal), -1) AS m FROM db_console_tabs')
      return one(
        db,
        `INSERT INTO db_console_tabs ("connectionId", title, "activeDatabase", "activeSchema", content, ordinal)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *, ${tabRevision} AS revision`,
        [
          body.connectionId && z.uuid().safeParse(body.connectionId).success ? body.connectionId : null,
          title,
          String(body.activeDatabase || '').slice(0, 200),
          String(body.activeSchema || '').slice(0, 200),
          content,
          Number(maxRow?.m ?? -1) + 1,
        ],
      )
    })
    return { tab: row }
  }
  if (op === 'update' || op === 'delete') {
    check(z.uuid().safeParse(body.id).success, '标签编号无效。')
    const expected = body.expectedRevision
    if (expected !== undefined) check(typeof expected === 'string' && expected.length > 0, '标签版本无效。')
    const conflict = '控制台已在其他窗口修改或关闭，请另存副本。'
    if (op === 'delete') {
      await tx(pool, async (db) => {
        const result = await db.query(
          `DELETE FROM db_console_tabs WHERE id=$1 AND ($2::text IS NULL OR ${tabRevision}=$2)`,
          [body.id, expected ?? null],
        )
        if (expected !== undefined) check(result.rowCount === 1, conflict, 409)
      })
      return { deletedId: body.id }
    }
    // Check the exact revision and modify only the supplied columns in one
    // statement. An older client without a token can still send a partial edit.
    const content = body.content === undefined ? null : consoleContent(body.content)
    const row = await tx(pool, (db) =>
      one(
        db,
        `UPDATE db_console_tabs
         SET "connectionId"=CASE WHEN $2 THEN $3::uuid ELSE "connectionId" END,
             title=COALESCE($4, title),
             "activeDatabase"=COALESCE($5, "activeDatabase"),
             "activeSchema"=COALESCE($6, "activeSchema"),
             content=COALESCE($7, content),
             "updatedAt"=GREATEST(clock_timestamp(), "updatedAt" + interval '1 microsecond')
         WHERE id=$1 AND ($8::text IS NULL OR ${tabRevision}=$8)
         RETURNING *, ${tabRevision} AS revision`,
        [
          body.id,
          body.connectionId !== undefined,
          z.uuid().safeParse(body.connectionId).success ? body.connectionId : null,
          body.title === undefined ? null : String(body.title).trim().slice(0, 120) || null,
          body.activeDatabase === undefined ? null : String(body.activeDatabase).slice(0, 200),
          body.activeSchema === undefined ? null : String(body.activeSchema).slice(0, 200),
          content,
          expected ?? null,
        ],
      ),
    )
    if (expected !== undefined) check(row, conflict, 409)
    check(row, '未找到该控制台标签。', 404)
    return { tab: row }
  }
  check(false, '不支持的标签操作。')
}

export async function manageSavedQuery(pool, body) {
  check(body && typeof body === 'object', '片段参数无效。')
  const op = body.op
  if (op === 'create' || op === 'update') {
    const title = String(body.title || '').trim().slice(0, 120)
    const sql = String(body.sql || '').trim().slice(0, 200000)
    check(title.length >= 1, '请填写 SQL 片段名称。')
    check(sql.length >= 1, '请填写 SQL 内容。')
    const description = String(body.description || '').trim().slice(0, 1000)
    const engine = DB_ENGINE_IDS.includes(body.engine) ? body.engine : null
    const connectionId = body.connectionId && z.uuid().safeParse(body.connectionId).success ? body.connectionId : null
    const projectId = body.projectId && z.uuid().safeParse(body.projectId).success ? body.projectId : null
    const tags = Array.isArray(body.tags)
      ? [...new Set(body.tags.map((t) => String(t || '').trim().slice(0, 30)).filter(Boolean))].slice(0, 8)
      : []

    if (op === 'create') {
      const row = await tx(pool, (db) =>
        one(
          db,
          `INSERT INTO db_saved_queries (title, description, sql, engine, "connectionId", "projectId", tags)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [title, description, sql, engine, connectionId, projectId, tags],
        ),
      )
      return { savedQuery: row }
    }
    check(z.uuid().safeParse(body.id).success, '片段编号无效。')
    const row = await tx(pool, (db) =>
      one(
        db,
        `UPDATE db_saved_queries
         SET title=$2, description=$3, sql=$4, engine=$5, "connectionId"=$6, "projectId"=$7, tags=$8, "updatedAt"=now()
         WHERE id = $1 RETURNING *`,
        [body.id, title, description, sql, engine, connectionId, projectId, tags],
      ),
    )
    check(row, '未找到该 SQL 片段。', 404)
    return { savedQuery: row }
  }
  if (op === 'delete') {
    check(z.uuid().safeParse(body.id).success, '片段编号无效。')
    await tx(pool, (db) => db.query('DELETE FROM db_saved_queries WHERE id = $1', [body.id]))
    return { deletedId: body.id }
  }
  check(false, '不支持的片段操作。')
}

export async function queryHistoryList(pool, { connectionId = '', status = '', q = '', limit = 100 } = {}) {
  const cap = Math.min(Math.max(Number(limit) || 100, 1), 300)
  const where = []
  const params = []
  if (connectionId && z.uuid().safeParse(connectionId).success) {
    params.push(connectionId)
    where.push(`"connectionId" = $${params.length}`)
  }
  if (['ok', 'error', 'cancelled', 'blocked'].includes(status)) {
    params.push(status)
    where.push(`status = $${params.length}`)
  }
  if (q && String(q).trim()) {
    params.push(`%${String(q).trim()}%`)
    where.push(`(sql ILIKE $${params.length} OR "connectionName" ILIKE $${params.length})`)
  }
  params.push(cap)
  const clause = where.length ? ' WHERE ' + where.join(' AND ') : ''
  const { rows } = await pool.query(
    `SELECT * FROM db_query_history${clause} ORDER BY "executedAt" DESC LIMIT $${params.length}`,
    params,
  )
  return { history: rows }
}

// ===== 8. AI SQL COPILOT (STRICT SCHEMA-ONLY + SERVER-SIDE RISK RE-VERIFICATION) =====
export async function assistDbSql(pool, body, { model, resolveSelection }) {
  check(body && typeof body === 'object', 'AI 助手参数无效。')
  const {
    connectionId,
    mode = 'generate',
    prompt = '',
    currentSql = '',
    errorMessage = '',
    explainPlan = '',
    database = '',
    schema = '',
    focusTables = [],
  } = body
  check(['generate', 'explain', 'fix', 'optimize'].includes(mode), '不支持的 AI 模式。')
  const cfg = await resolveRuntimeConfig(pool, connectionId)
  const meta = await getConnectionSchema(pool, connectionId, { database, schema })

  // Select up to 30 most relevant tables (focusTables first, then keyword overlap with prompt/sql, then remaining)
  const allObjs = [...meta.tables, ...meta.views]
  const focusSet = new Set(Array.isArray(focusTables) ? focusTables : [])
  const hintText = `${prompt} ${currentSql}`.toLowerCase()
  const ranked = [...allObjs].sort((a, b) => {
    const fa = focusSet.has(a.name) ? 2 : hintText.includes(a.name.toLowerCase()) ? 1 : 0
    const fb = focusSet.has(b.name) ? 2 : hintText.includes(b.name.toLowerCase()) ? 1 : 0
    return fb - fa
  })
  const selectedTables = ranked.slice(0, 30)

  // Strictly Schema-Only: ZERO passwords, ZERO raw table rows, bounded lengths (<32KB total)
  const schemaSummary = selectedTables.map((t) => ({
    name: t.name,
    type: t.type,
    primaryKeys: t.primaryKeys,
    columns: t.columns.slice(0, 50).map((c) => ({
      name: c.name,
      type: c.dataType,
      nullable: c.nullable,
      ...(c.isPrimaryKey ? { pk: true } : {}),
      ...(c.foreignKey ? { fk: `${c.foreignKey.toTable}.${c.foreignKey.toColumn}` } : {}),
      ...(c.comment ? { comment: String(c.comment).slice(0, 80) } : {}),
    })),
    indexes: (t.indexes || []).slice(0, 12).map((i) => ({ name: i.name, unique: i.unique, columns: i.columns })),
  }))

  const selection = resolveSelection ? await resolveSelection() : undefined
  const aiResult = await model(
    {
      mode,
      engine: cfg.engine,
      environment: cfg.environment,
      readOnly: cfg.readOnly,
      activeDatabase: meta.activeDatabase,
      activeSchema: meta.activeSchema,
      userPrompt: String(prompt || '').slice(0, 2000),
      currentSql: String(currentSql || '').slice(0, 8000),
      errorMessage: String(errorMessage || '').slice(0, 1500),
      explainPlan: String(explainPlan || '').slice(0, 8000),
      tables: schemaSummary,
    },
    selection,
  )

  // SECURITY: Recompute authoritative risk level server-side — NEVER trust model's self-reported riskLevel!
  const suggestedSql = String(aiResult?.sql || '').trim()
  const computedRisk = suggestedSql ? analyzeSqlRisk(suggestedSql, cfg.engine) : { level: 'READ', reasons: [] }

  return {
    sql: suggestedSql,
    explanation: String(aiResult?.explanation || '').trim(),
    warnings: Array.isArray(aiResult?.warnings) ? aiResult.warnings : [],
    suggestions: Array.isArray(aiResult?.suggestions) ? aiResult.suggestions : [],
    riskLevel: computedRisk.level,
    riskReasons: computedRisk.reasons,
    schemaTableCount: selectedTables.length,
    privacyNotice: `本次仅向模型发送了 ${selectedTables.length} 张表结构元数据，未发送任何连接密码或业务行数据。`,
  }
}
