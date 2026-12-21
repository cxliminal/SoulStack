import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import pg from 'pg'
import Cursor from 'pg-cursor'
import mysql from 'mysql2/promise'
import mssql from 'mssql'
import { quoteIdent, qualifyTable, splitSqlStatements } from '../shared/dbstudio-sql.mjs'

const MAX_CELL_TEXT = 100_000
const IDLE_POOL_TTL_MS = 10 * 60 * 1000
const WORKER_URL = new URL('./dbstudio-sqlite-worker.mjs', import.meta.url)

// Isolated pg.TypeOverrides instance so Data Studio NEVER collides with server/db.mjs's global pg.types mutations.
const studioPgTypes = new pg.TypeOverrides()
studioPgTypes.setTypeParser(1082, (v) => v) // date
studioPgTypes.setTypeParser(1114, (v) => v) // timestamp without tz
studioPgTypes.setTypeParser(1184, (v) => {
  if (!v || v === 'infinity' || v === '-infinity') return v
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? v : d.toISOString()
})
studioPgTypes.setTypeParser(20, (v) => {
  if (v === null || v === undefined) return null
  try {
    const bi = BigInt(v)
    if (bi >= BigInt(Number.MIN_SAFE_INTEGER) && bi <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(bi)
    return v
  } catch {
    return v
  }
})
studioPgTypes.setTypeParser(1700, (v) => v) // numeric / decimal as exact string

const poolRegistry = new Map() // key -> { engine, pool, connectionId, lastUsedAt }
const activeQueries = new Map() // queryId -> { cancel: async () => void, startedAt }
let testDriverOverrides = null

export function setTestDriverOverrides(overrides) {
  testDriverOverrides = overrides || null
}

function getPoolKey(cfg, dbOverride) {
  const secretHash = createHash('sha256').update(String(cfg.password || '')).digest('hex').slice(0, 12)
  return JSON.stringify([
    cfg.id || 'adhoc',
    cfg.version || 0,
    cfg.engine,
    cfg.host,
    cfg.port,
    dbOverride || cfg.databaseName || '',
    cfg.username,
    cfg.sslMode,
    secretHash,
  ])
}

async function closePoolEntry(entry) {
  try {
    if (entry.engine === 'postgres') await entry.pool.end()
    else if (entry.engine === 'mysql') await entry.pool.end()
    else if (entry.engine === 'mssql') await entry.pool.close()
  } catch {}
}

export async function closeConnectionPools(connectionId) {
  const targets = []
  for (const [key, entry] of poolRegistry.entries()) {
    if (entry.connectionId === connectionId) {
      poolRegistry.delete(key)
      targets.push(entry)
    }
  }
  await Promise.allSettled(targets.map(closePoolEntry))
}

export async function closeAllDbStudioPools() {
  const all = [...poolRegistry.values()]
  poolRegistry.clear()
  for (const [qid, item] of activeQueries.entries()) {
    activeQueries.delete(qid)
    try {
      await item.cancel()
    } catch {}
  }
  await Promise.allSettled(all.map(closePoolEntry))
}

const idleReaper = setInterval(() => {
  const now = Date.now()
  for (const [key, entry] of poolRegistry.entries()) {
    if (now - entry.lastUsedAt > IDLE_POOL_TTL_MS) {
      poolRegistry.delete(key)
      closePoolEntry(entry).catch(() => {})
    }
  }
}, 60_000)
idleReaper.unref?.()

export async function cancelActiveQuery(queryId) {
  const entry = activeQueries.get(queryId)
  if (!entry) return { cancelled: false, message: '未找到正在执行的查询（可能已完成）。' }
  activeQueries.delete(queryId)
  try {
    await entry.cancel()
    return { cancelled: true }
  } catch (err) {
    return { cancelled: false, message: err?.message || '取消查询失败。' }
  }
}

function exportCell(val) {
  if (typeof val === 'string') return val
  const shown = serializeCellValue(val)
  return shown?.__dbType === 'truncated_text' ? val : shown
}

export function serializeCellValue(val) {
  if (val === null || val === undefined) return null
  if (typeof val === 'bigint') {
    if (val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(val)
    return val.toString()
  }
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    const buf = Buffer.from(val)
    return {
      __dbType: 'binary',
      bytes: buf.length,
      hexPreview: buf.subarray(0, 32).toString('hex') + (buf.length > 32 ? '…' : ''),
    }
  }
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? String(val) : val.toISOString()
  }
  if (typeof val === 'string' && val.length > MAX_CELL_TEXT) {
    return {
      __dbType: 'truncated_text',
      totalChars: val.length,
      preview: val.slice(0, 2000),
    }
  }
  if (typeof val === 'object') {
    try {
      const s = JSON.stringify(val)
      if (s.length > MAX_CELL_TEXT) {
        return { __dbType: 'truncated_text', totalChars: s.length, preview: s.slice(0, 2000) }
      }
      return val
    } catch {
      return String(val)
    }
  }
  return val
}

function buildSslOption(sslMode) {
  if (!sslMode || sslMode === 'disable') return false
  if (sslMode === 'verify-full') return { rejectUnauthorized: true }
  return { rejectUnauthorized: false }
}

function pgConfig(cfg, dbOverride = null) {
  const ssl = buildSslOption(cfg.sslMode)
  return {
    host: cfg.host || '127.0.0.1',
    port: cfg.port || 5432,
    database: dbOverride || cfg.databaseName || 'postgres',
    user: cfg.username || undefined,
    password: cfg.password || undefined,
    ssl: ssl || undefined,
    max: 4,
    idleTimeoutMillis: 60_000,
    connectionTimeoutMillis: Math.min(cfg.queryTimeoutMs || 15000, 10_000),
    types: studioPgTypes,
  }
}

function getPgPool(cfg, dbOverride = null) {
  const key = getPoolKey(cfg, dbOverride)
  const existing = poolRegistry.get(key)
  if (existing) {
    existing.lastUsedAt = Date.now()
    return existing.pool
  }
  const pool = new pg.Pool(pgConfig(cfg, dbOverride))
  pool.on('error', () => {})
  poolRegistry.set(key, { engine: 'postgres', pool, connectionId: cfg.id || 'adhoc', lastUsedAt: Date.now() })
  return pool
}

function mysqlConfig(cfg, dbOverride = null) {
  const ssl = buildSslOption(cfg.sslMode)
  return {
    host: cfg.host || '127.0.0.1',
    port: cfg.port || 3306,
    database: dbOverride || cfg.databaseName || undefined,
    user: cfg.username || undefined,
    password: cfg.password || undefined,
    ssl: ssl || undefined,
    multipleStatements: false, // Security invariant: NEVER allow piggybacked multi-statements
    rowsAsArray: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    connectTimeout: Math.min(cfg.queryTimeoutMs || 15000, 10_000),
    connectionLimit: 4,
  }
}

function getMysqlPool(cfg, dbOverride = null) {
  const key = getPoolKey(cfg, dbOverride)
  const existing = poolRegistry.get(key)
  if (existing) {
    existing.lastUsedAt = Date.now()
    return existing.pool
  }
  const pool = mysql.createPool(mysqlConfig(cfg, dbOverride))
  poolRegistry.set(key, { engine: 'mysql', pool, connectionId: cfg.id || 'adhoc', lastUsedAt: Date.now() })
  return pool
}

function mssqlConfig(cfg, dbOverride = null, maxPool = 4) {
  const encrypt = cfg.sslMode !== 'disable'
  const trustServerCertificate = cfg.sslMode !== 'verify-full'
  return {
    server: cfg.host || '127.0.0.1',
    port: cfg.port || 1433,
    database: dbOverride || cfg.databaseName || undefined,
    user: cfg.username || undefined,
    password: cfg.password || undefined,
    connectionTimeout: Math.min(cfg.queryTimeoutMs || 15000, 10_000),
    requestTimeout: cfg.queryTimeoutMs || 15000,
    pool: { max: maxPool, min: 0, idleTimeoutMillis: 60_000 },
    options: {
      encrypt,
      trustServerCertificate,
      enableArithAbort: true,
    },
  }
}

async function getMssqlPool(cfg, dbOverride = null) {
  const key = getPoolKey(cfg, dbOverride)
  const existing = poolRegistry.get(key)
  if (existing && existing.pool.connected) {
    existing.lastUsedAt = Date.now()
    return existing.pool
  }
  const pool = new mssql.ConnectionPool(mssqlConfig(cfg, dbOverride, 4))
  await pool.connect()
  poolRegistry.set(key, { engine: 'mssql', pool, connectionId: cfg.id || 'adhoc', lastUsedAt: Date.now() })
  return pool
}

// ===== SQLite Worker Runner =====
function runSqliteWorker(op, cfg, payload = {}, queryId = null) {
  return new Promise((resolve, reject) => {
    const timeoutMs = Math.min(Math.max(Number(cfg.queryTimeoutMs) || 15000, 1000), 120000)
    const worker = new Worker(WORKER_URL, {
      workerData: {
        op,
        filePath: cfg.filePath,
        readOnly: Boolean(cfg.readOnly),
        timeoutMs,
        payload,
      },
    })
    let settled = false
    let cancelled = false
    const finish = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (queryId) activeQueries.delete(queryId)
      if (err) reject(err)
      else resolve(val)
    }
    const timer = setTimeout(() => {
      cancelled = true
      worker.terminate().catch(() => {})
      finish(Object.assign(new Error(`SQLite 查询超过 ${Math.round(timeoutMs / 1000)} 秒超时，已强制中止。`), { status: 408, cancelled: true }))
    }, timeoutMs)

    if (queryId) {
      activeQueries.set(queryId, {
        startedAt: Date.now(),
        cancel: async () => {
          cancelled = true
          await worker.terminate()
          finish(Object.assign(new Error('查询已取消。'), { status: 499, cancelled: true }))
        },
      })
    }

    worker.on('message', (msg) => {
      if (msg?.ok) finish(null, msg.result)
      else finish(Object.assign(new Error(msg?.error || 'SQLite 执行失败。'), { status: msg?.status || 400 }))
    })
    worker.on('error', (err) => {
      finish(Object.assign(new Error(err?.message || 'SQLite Worker 异常。'), { status: 500 }))
    })
    worker.on('exit', (code) => {
      if (!settled) {
        finish(
          Object.assign(new Error(cancelled ? '查询已取消。' : `SQLite Worker 异常退出 (${code})。`), {
            status: cancelled ? 499 : 500,
            cancelled,
          }),
        )
      }
    })
  })
}

// ===== Helper: Row-returning SQL check for PG Cursor =====
const ROW_RETURNING_HEADS = new Set(['SELECT', 'WITH', 'VALUES', 'TABLE', 'SHOW', 'EXPLAIN'])
function isRowReturningSql(sql, engine) {
  const stmts = splitSqlStatements(sql, engine)
  const firstWord = stmts[0]?.tokens?.[0]?.upper || ''
  if (ROW_RETURNING_HEADS.has(firstWord)) return true
  if (engine === 'postgres' && /\bRETURNING\b/i.test(sql)) return true
  return false
}

// ===== 1. TEST CONNECTION =====
export async function testConnectionDriver(cfg) {
  if (testDriverOverrides?.[cfg.engine]?.test) {
    return testDriverOverrides[cfg.engine].test(cfg)
  }
  const started = Date.now()
  if (cfg.engine === 'sqlite') {
    return runSqliteWorker('test', cfg)
  }
  if (cfg.engine === 'postgres') {
    const client = new pg.Client(pgConfig(cfg))
    await client.connect()
    try {
      const ver = await client.query('SELECT version() AS v')
      const dbs = await client
        .query("SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname")
        .catch(() => ({ rows: [{ datname: cfg.databaseName || 'postgres' }] }))
      return {
        ok: true,
        serverVersion: String(ver.rows[0]?.v || '').split(',')[0] || 'PostgreSQL',
        latencyMs: Date.now() - started,
        databases: dbs.rows.map((r) => r.datname),
      }
    } finally {
      await client.end().catch(() => {})
    }
  }
  if (cfg.engine === 'mysql') {
    const conn = await mysql.createConnection(mysqlConfig(cfg))
    try {
      const [verRows] = await conn.query('SELECT VERSION()')
      const [dbRows] = await conn.query('SHOW DATABASES').catch(() => [[cfg.databaseName ? [cfg.databaseName] : []]])
      const serverVersion = String(verRows?.[0]?.[0] || 'MySQL')
      return {
        ok: true,
        serverVersion,
        isMariaDb: /mariadb/i.test(serverVersion),
        latencyMs: Date.now() - started,
        databases: (dbRows || []).map((r) => r[0]).filter(Boolean),
      }
    } finally {
      await conn.end().catch(() => {})
    }
  }
  if (cfg.engine === 'mssql') {
    const pool = new mssql.ConnectionPool(mssqlConfig(cfg, null, 1))
    await pool.connect()
    try {
      const ver = await pool.request().query('SELECT @@VERSION AS v')
      const dbs = await pool
        .request()
        .query('SELECT name FROM sys.databases WHERE state = 0 ORDER BY name')
        .catch(() => ({ recordset: cfg.databaseName ? [{ name: cfg.databaseName }] : [] }))
      const firstLine = String(ver.recordset?.[0]?.v || 'SQL Server').split('\n')[0].trim()
      return {
        ok: true,
        serverVersion: firstLine,
        latencyMs: Date.now() - started,
        databases: (dbs.recordset || []).map((r) => r.name),
      }
    } finally {
      await pool.close().catch(() => {})
    }
  }
  throw Object.assign(new Error(`不支持的数据库引擎：${cfg.engine}`), { status: 400 })
}

// ===== 2. SCHEMA INTROSPECTION =====
function buildSynthesizedDdl(table, engine) {
  const qName = qualifyTable(table.schema, table.name, engine)
  const lines = table.columns.map((c) => {
    const parts = [`  ${quoteIdent(c.name, engine)} ${c.dataType}`]
    if (!c.nullable) parts.push('NOT NULL')
    if (c.defaultValue !== null && c.defaultValue !== undefined && c.defaultValue !== '') {
      parts.push(`DEFAULT ${c.defaultValue}`)
    }
    return parts.join(' ')
  })
  if (table.primaryKeys?.length) {
    lines.push(`  PRIMARY KEY (${table.primaryKeys.map((k) => quoteIdent(k, engine)).join(', ')})`)
  }
  for (const fk of table.foreignKeys || []) {
    lines.push(
      `  CONSTRAINT ${quoteIdent(fk.name, engine)} FOREIGN KEY (${quoteIdent(fk.fromColumn, engine)}) REFERENCES ${qualifyTable(fk.toSchema, fk.toTable, engine)} (${quoteIdent(fk.toColumn, engine)})`,
    )
  }
  const stmt = [`CREATE TABLE ${qName} (\n${lines.join(',\n')}\n);`]
  for (const idx of table.indexes || []) {
    if (idx.definition) stmt.push(idx.definition.endsWith(';') ? idx.definition : idx.definition + ';')
  }
  return stmt.join('\n')
}

export async function introspectDriver(cfg, { database = '', schema = '' } = {}) {
  if (testDriverOverrides?.[cfg.engine]?.schema) {
    return testDriverOverrides[cfg.engine].schema(cfg, { database, schema })
  }
  if (cfg.engine === 'sqlite') {
    return runSqliteWorker('schema', cfg)
  }
  if (cfg.engine === 'postgres') {
    const activeDatabase = database || cfg.databaseName || 'postgres'
    const pool = getPgPool(cfg, activeDatabase)
    const client = await pool.connect()
    try {
      const dbRes = await client
        .query("SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname")
        .catch(() => ({ rows: [{ datname: activeDatabase }] }))
      const schRes = await client.query(
        `SELECT schema_name FROM information_schema.schemata
         WHERE schema_name NOT LIKE 'pg_%' AND schema_name <> 'information_schema'
         ORDER BY CASE WHEN schema_name = 'public' THEN 0 ELSE 1 END, schema_name ASC`,
      )
      const schemas = schRes.rows.map((r) => r.schema_name)
      const activeSchema = schema || cfg.schemaName || (schemas.includes('public') ? 'public' : schemas[0] || 'public')

      const tblRes = await client.query(
        `SELECT t.table_name, t.table_type,
                COALESCE(c.reltuples, -1)::bigint AS est_rows,
                CASE WHEN c.oid IS NOT NULL AND t.table_type = 'BASE TABLE' THEN pg_total_relation_size(c.oid) ELSE NULL END AS size_bytes,
                obj_description(c.oid, 'pg_class') AS comment
         FROM information_schema.tables t
         LEFT JOIN pg_namespace n ON n.nspname = t.table_schema
         LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = t.table_name
         WHERE t.table_schema = $1 AND t.table_type IN ('BASE TABLE', 'VIEW')
         ORDER BY t.table_type ASC, t.table_name ASC`,
        [activeSchema],
      )

      const colRes = await client.query(
        `SELECT c.table_name, c.column_name, c.udt_name, c.data_type, c.is_nullable, c.column_default,
                c.ordinal_position, c.is_generated,
                col_description(cls.oid, a.attnum) AS comment
         FROM information_schema.columns c
         LEFT JOIN pg_namespace n ON n.nspname = c.table_schema
         LEFT JOIN pg_class cls ON cls.relnamespace = n.oid AND cls.relname = c.table_name
         LEFT JOIN pg_attribute a ON a.attrelid = cls.oid AND a.attname = c.column_name
         WHERE c.table_schema = $1
         ORDER BY c.table_name ASC, c.ordinal_position ASC`,
        [activeSchema],
      )

      const pkRes = await client.query(
        `SELECT cls.relname AS table_name, a.attname AS column_name, array_position(ix.indkey, a.attnum) AS pk_pos
         FROM pg_index ix
         JOIN pg_class cls ON cls.oid = ix.indrelid
         JOIN pg_namespace n ON n.oid = cls.relnamespace
         JOIN pg_attribute a ON a.attrelid = cls.oid AND a.attnum = ANY(ix.indkey)
         WHERE n.nspname = $1 AND ix.indisprimary
         ORDER BY cls.relname, pk_pos`,
        [activeSchema],
      )

      const fkRes = await client.query(
        `SELECT tc.constraint_name, tc.table_schema AS from_schema, tc.table_name AS from_table,
                kcu.column_name AS from_column,
                ccu.table_schema AS to_schema, ccu.table_name AS to_table, ccu.column_name AS to_column
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
         JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
         WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1
         ORDER BY tc.table_name, tc.constraint_name`,
        [activeSchema],
      )

      const idxRes = await client.query(
        `SELECT tablename AS table_name, indexname AS index_name, indexdef
         FROM pg_indexes WHERE schemaname = $1 ORDER BY tablename, indexname`,
        [activeSchema],
      )

      const pkMap = new Map()
      for (const r of pkRes.rows) {
        const list = pkMap.get(r.table_name) || []
        list.push(r.column_name)
        pkMap.set(r.table_name, list)
      }

      const fkByTable = new Map()
      const fkByCol = new Map()
      const allFks = []
      for (const r of fkRes.rows) {
        const fk = {
          name: r.constraint_name,
          fromSchema: r.from_schema,
          fromTable: r.from_table,
          fromColumn: r.from_column,
          toSchema: r.to_schema,
          toTable: r.to_table,
          toColumn: r.to_column,
        }
        allFks.push(fk)
        const tlist = fkByTable.get(r.from_table) || []
        tlist.push(fk)
        fkByTable.set(r.from_table, tlist)
        fkByCol.set(`${r.from_table}.${r.from_column}`, fk)
      }

      const idxByTable = new Map()
      for (const r of idxRes.rows) {
        const list = idxByTable.get(r.table_name) || []
        list.push({
          name: r.index_name,
          unique: /\bCREATE UNIQUE INDEX\b/i.test(r.indexdef || ''),
          definition: r.indexdef || '',
          columns: [],
        })
        idxByTable.set(r.table_name, list)
      }

      const colsByTable = new Map()
      for (const r of colRes.rows) {
        const pks = pkMap.get(r.table_name) || []
        const isPk = pks.includes(r.column_name)
        const dataType = r.data_type === 'USER-DEFINED' ? r.udt_name : r.udt_name || r.data_type
        const list = colsByTable.get(r.table_name) || []
        list.push({
          name: r.column_name,
          dataType,
          nullable: r.is_nullable === 'YES',
          defaultValue: r.column_default ?? null,
          isPrimaryKey: isPk,
          pkPosition: isPk ? pks.indexOf(r.column_name) + 1 : null,
          foreignKey: fkByCol.get(`${r.table_name}.${r.column_name}`) || null,
          comment: r.comment || '',
          editable: r.is_generated !== 'ALWAYS' && dataType !== 'bytea',
        })
        colsByTable.set(r.table_name, list)
      }

      const tables = []
      const views = []
      for (const t of tblRes.rows) {
        const pks = pkMap.get(t.table_name) || []
        const item = {
          schema: activeSchema,
          name: t.table_name,
          type: t.table_type === 'VIEW' ? 'view' : 'table',
          comment: t.comment || '',
          columns: colsByTable.get(t.table_name) || [],
          indexes: idxByTable.get(t.table_name) || [],
          foreignKeys: fkByTable.get(t.table_name) || [],
          primaryKeys: pks,
          estimatedRows: Number(t.est_rows) >= 0 ? Number(t.est_rows) : null,
          sizeBytes: t.size_bytes !== null && t.size_bytes !== undefined ? Number(t.size_bytes) : null,
        }
        item.ddl = item.type === 'table' ? buildSynthesizedDdl(item, 'postgres') : `-- VIEW ${activeSchema}.${t.table_name}`
        if (item.type === 'view') views.push(item)
        else tables.push(item)
      }

      return {
        databases: dbRes.rows.map((r) => r.datname),
        schemas,
        activeDatabase,
        activeSchema,
        tables,
        views,
        foreignKeys: allFks,
      }
    } finally {
      client.release()
    }
  }

  if (cfg.engine === 'mysql') {
    const activeDatabase = database || cfg.databaseName || ''
    const pool = getMysqlPool(cfg, activeDatabase || null)
    const conn = await pool.getConnection()
    try {
      const [dbRows] = await conn.query(
        `SELECT SCHEMA_NAME FROM information_schema.SCHEMATA
         WHERE SCHEMA_NAME NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')
         ORDER BY SCHEMA_NAME`,
      )
      const databases = dbRows.map((r) => r[0])
      const targetDb = activeDatabase || databases[0] || ''
      if (!targetDb) {
        return { databases, schemas: databases, activeDatabase: '', activeSchema: '', tables: [], views: [], foreignKeys: [] }
      }
      const [tblRows] = await conn.query(
        `SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS, COALESCE(DATA_LENGTH,0) + COALESCE(INDEX_LENGTH,0), TABLE_COMMENT
         FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_TYPE, TABLE_NAME`,
        [targetDb],
      )
      const [colRows] = await conn.query(
        `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY, EXTRA, COLUMN_COMMENT
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION`,
        [targetDb],
      )
      const [fkRows] = await conn.query(
        `SELECT CONSTRAINT_NAME, TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME,
                REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
         FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL
         ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
        [targetDb],
      )
      const [idxRows] = await conn.query(
        `SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ?
         ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
        [targetDb],
      )

      const fkByTable = new Map()
      const fkByCol = new Map()
      const allFks = []
      for (const r of fkRows) {
        const fk = {
          name: r[0],
          fromSchema: r[1],
          fromTable: r[2],
          fromColumn: r[3],
          toSchema: r[4],
          toTable: r[5],
          toColumn: r[6],
        }
        allFks.push(fk)
        const list = fkByTable.get(fk.fromTable) || []
        list.push(fk)
        fkByTable.set(fk.fromTable, list)
        fkByCol.set(`${fk.fromTable}.${fk.fromColumn}`, fk)
      }

      const idxByTable = new Map()
      for (const r of idxRows) {
        const tbl = r[0]
        const name = r[1]
        const tMap = idxByTable.get(tbl) || new Map()
        const entry = tMap.get(name) || { name, unique: r[2] === 0, columns: [], definition: '' }
        if (r[3]) entry.columns.push(r[3])
        tMap.set(name, entry)
        idxByTable.set(tbl, tMap)
      }

      const colsByTable = new Map()
      const pkMap = new Map()
      for (const r of colRows) {
        const [tbl, col, colType, nullable, def, key, extra, comment] = r
        const isPk = key === 'PRI'
        if (isPk) {
          const pks = pkMap.get(tbl) || []
          pks.push(col)
          pkMap.set(tbl, pks)
        }
        const list = colsByTable.get(tbl) || []
        list.push({
          name: col,
          dataType: colType,
          nullable: nullable === 'YES',
          defaultValue: def ?? null,
          isPrimaryKey: isPk,
          pkPosition: isPk ? (pkMap.get(tbl)?.length || 1) : null,
          foreignKey: fkByCol.get(`${tbl}.${col}`) || null,
          comment: comment || '',
          editable: !/GENERATED/i.test(String(extra || '')) && !/blob|binary/i.test(String(colType || '')),
        })
        colsByTable.set(tbl, list)
      }

      const tables = []
      const views = []
      for (const r of tblRows) {
        const [name, type, estRows, sizeBytes, comment] = r
        const item = {
          schema: targetDb,
          name,
          type: type === 'VIEW' ? 'view' : 'table',
          comment: comment || '',
          columns: colsByTable.get(name) || [],
          indexes: idxByTable.has(name) ? [...idxByTable.get(name).values()] : [],
          foreignKeys: fkByTable.get(name) || [],
          primaryKeys: pkMap.get(name) || [],
          estimatedRows: estRows !== null ? Number(estRows) : null,
          sizeBytes: sizeBytes !== null ? Number(sizeBytes) : null,
        }
        item.ddl = item.type === 'table' ? buildSynthesizedDdl(item, 'mysql') : `-- VIEW ${targetDb}.${name}`
        if (item.type === 'view') views.push(item)
        else tables.push(item)
      }
      return {
        databases,
        schemas: databases,
        activeDatabase: targetDb,
        activeSchema: targetDb,
        tables,
        views,
        foreignKeys: allFks,
      }
    } finally {
      conn.release()
    }
  }

  if (cfg.engine === 'mssql') {
    const activeDatabase = database || cfg.databaseName || ''
    const pool = await getMssqlPool(cfg, activeDatabase || null)
    const dbRes = await pool
      .request()
      .query('SELECT name FROM sys.databases WHERE state = 0 ORDER BY name')
      .catch(() => ({ recordset: activeDatabase ? [{ name: activeDatabase }] : [] }))
    const schRes = await pool.request().query(
      `SELECT DISTINCT TABLE_SCHEMA FROM INFORMATION_SCHEMA.TABLES ORDER BY TABLE_SCHEMA`,
    )
    const schemas = (schRes.recordset || []).map((r) => r.TABLE_SCHEMA)
    const activeSchema = schema || cfg.schemaName || (schemas.includes('dbo') ? 'dbo' : schemas[0] || 'dbo')

    const tblRes = await pool.request().input('sch', mssql.NVarChar, activeSchema).query(
      `SELECT TABLE_NAME, TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = @sch ORDER BY TABLE_TYPE, TABLE_NAME`,
    )
    const colRes = await pool.request().input('sch', mssql.NVarChar, activeSchema).query(
      `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT, ORDINAL_POSITION
       FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @sch ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    )
    const pkRes = await pool.request().input('sch', mssql.NVarChar, activeSchema).query(
      `SELECT tc.TABLE_NAME, kcu.COLUMN_NAME, kcu.ORDINAL_POSITION
       FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
       JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu ON tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME AND tc.TABLE_SCHEMA = kcu.TABLE_SCHEMA
       WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY' AND tc.TABLE_SCHEMA = @sch
       ORDER BY tc.TABLE_NAME, kcu.ORDINAL_POSITION`,
    )
    const fkRes = await pool.request().input('sch', mssql.NVarChar, activeSchema).query(
      `SELECT fk.name AS fk_name,
              OBJECT_SCHEMA_NAME(fk.parent_object_id) AS from_schema,
              OBJECT_NAME(fk.parent_object_id) AS from_table,
              COL_NAME(fkc.parent_object_id, fkc.parent_column_id) AS from_column,
              OBJECT_SCHEMA_NAME(fk.referenced_object_id) AS to_schema,
              OBJECT_NAME(fk.referenced_object_id) AS to_table,
              COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) AS to_column
       FROM sys.foreign_keys fk
       JOIN sys.foreign_key_columns fkc ON fk.object_id = fkc.constraint_object_id
       WHERE OBJECT_SCHEMA_NAME(fk.parent_object_id) = @sch`,
    )

    const pkMap = new Map()
    for (const r of pkRes.recordset || []) {
      const list = pkMap.get(r.TABLE_NAME) || []
      list.push(r.COLUMN_NAME)
      pkMap.set(r.TABLE_NAME, list)
    }
    const fkByTable = new Map()
    const fkByCol = new Map()
    const allFks = []
    for (const r of fkRes.recordset || []) {
      const fk = {
        name: r.fk_name,
        fromSchema: r.from_schema,
        fromTable: r.from_table,
        fromColumn: r.from_column,
        toSchema: r.to_schema,
        toTable: r.to_table,
        toColumn: r.to_column,
      }
      allFks.push(fk)
      const list = fkByTable.get(fk.fromTable) || []
      list.push(fk)
      fkByTable.set(fk.fromTable, list)
      fkByCol.set(`${fk.fromTable}.${fk.fromColumn}`, fk)
    }
    const colsByTable = new Map()
    for (const r of colRes.recordset || []) {
      const pks = pkMap.get(r.TABLE_NAME) || []
      const isPk = pks.includes(r.COLUMN_NAME)
      const list = colsByTable.get(r.TABLE_NAME) || []
      list.push({
        name: r.COLUMN_NAME,
        dataType: r.DATA_TYPE,
        nullable: r.IS_NULLABLE === 'YES',
        defaultValue: r.COLUMN_DEFAULT ?? null,
        isPrimaryKey: isPk,
        pkPosition: isPk ? pks.indexOf(r.COLUMN_NAME) + 1 : null,
        foreignKey: fkByCol.get(`${r.TABLE_NAME}.${r.COLUMN_NAME}`) || null,
        comment: '',
        editable: !/binary|image/i.test(String(r.DATA_TYPE || '')),
      })
      colsByTable.set(r.TABLE_NAME, list)
    }
    const tables = []
    const views = []
    for (const t of tblRes.recordset || []) {
      const item = {
        schema: activeSchema,
        name: t.TABLE_NAME,
        type: t.TABLE_TYPE === 'VIEW' ? 'view' : 'table',
        comment: '',
        columns: colsByTable.get(t.TABLE_NAME) || [],
        indexes: [],
        foreignKeys: fkByTable.get(t.TABLE_NAME) || [],
        primaryKeys: pkMap.get(t.TABLE_NAME) || [],
        estimatedRows: null,
        sizeBytes: null,
      }
      item.ddl = item.type === 'table' ? buildSynthesizedDdl(item, 'mssql') : `-- VIEW ${activeSchema}.${t.TABLE_NAME}`
      if (item.type === 'view') views.push(item)
      else tables.push(item)
    }
    return {
      databases: (dbRes.recordset || []).map((r) => r.name),
      schemas,
      activeDatabase,
      activeSchema,
      tables,
      views,
      foreignKeys: allFks,
    }
  }
  throw Object.assign(new Error(`不支持的引擎：${cfg.engine}`), { status: 400 })
}

// ===== 3. EXECUTE SQL (STREAMING + CANCELLATION + READ-ONLY ENFORCEMENT) =====
export async function executeQueryDriver(cfg, { sql, database = '', schema = '', maxRows = 500, queryId = null, forceReadOnly = false, exporting = false }) {
  const serialize = exporting ? exportCell : serializeCellValue
  if (testDriverOverrides?.[cfg.engine]?.query) {
    return testDriverOverrides[cfg.engine].query(cfg, { sql, database, schema, maxRows, queryId, forceReadOnly })
  }
  const effectiveReadOnly = Boolean(cfg.readOnly || forceReadOnly)
  const cap = Math.min(Math.max(Number(maxRows) || cfg.maxRows || 500, 1), 50000)
  const timeoutMs = Math.min(Math.max(Number(cfg.queryTimeoutMs) || 15000, 1000), 120000)

  if (cfg.engine === 'sqlite') {
    return runSqliteWorker('query', { ...cfg, readOnly: effectiveReadOnly, queryTimeoutMs: timeoutMs }, { sql, maxRows: cap, exporting }, queryId)
  }

  const stmts = splitSqlStatements(sql, cfg.engine)
  if (!stmts.length) return { results: [] }

  if (cfg.engine === 'postgres') {
    const activeDatabase = database || cfg.databaseName || 'postgres'
    const pool = getPgPool(cfg, activeDatabase)
    const client = await pool.connect()
    let tainted = false
    const pid = client.processID
    if (queryId && pid) {
      activeQueries.set(queryId, {
        startedAt: Date.now(),
        cancel: async () => {
          tainted = true
          const killer = new pg.Client(pgConfig(cfg, activeDatabase))
          await killer.connect()
          try {
            await killer.query('SELECT pg_cancel_backend($1)', [pid])
          } finally {
            await killer.end().catch(() => {})
          }
        },
      })
    }
    const results = []
    try {
      if (effectiveReadOnly) {
        await client.query('BEGIN TRANSACTION READ ONLY')
        await client.query(`SET LOCAL statement_timeout = ${Math.floor(timeoutMs)}`)
        if (schema) await client.query(`SET LOCAL search_path TO ${quoteIdent(schema, 'postgres')}, public`)
      } else {
        await client.query(`SET statement_timeout = ${Math.floor(timeoutMs)}`)
        if (schema) await client.query(`SET search_path TO ${quoteIdent(schema, 'postgres')}, public`)
      }

      for (const s of stmts) {
        const started = Date.now()
        if (isRowReturningSql(s.sql, 'postgres')) {
          const cursor = client.query(new Cursor(s.sql, [], { rowMode: 'array' }))
          try {
            const fetched = await new Promise((resolve, reject) => {
              cursor.read(cap + 1, (err, rows, res) => {
                if (err) reject(err)
                else resolve({ rows: rows || [], fields: res?.fields || [] })
              })
            })
            const truncated = fetched.rows.length > cap
            const rows = fetched.rows.slice(0, cap).map((r) => r.map(serialize))
            results.push({
              sql: s.sql,
              columns: fetched.fields.map((f) => ({
                name: f.name,
                dataType: String(f.dataTypeID || ''),
                nullable: true,
                isPrimaryKey: false,
                foreignKey: null,
                editable: false,
              })),
              rows,
              rowCount: rows.length,
              affectedRows: null,
              truncated,
              durationMs: Date.now() - started,
            })
          } finally {
            await new Promise((res) => cursor.close(() => res()))
          }
        } else {
          const res = await client.query({ text: s.sql, rowMode: 'array' })
          const rows = (res.rows || []).slice(0, cap).map((r) => r.map(serialize))
          results.push({
            sql: s.sql,
            columns: (res.fields || []).map((f) => ({
              name: f.name,
              dataType: String(f.dataTypeID || ''),
              nullable: true,
              isPrimaryKey: false,
              foreignKey: null,
              editable: false,
            })),
            rows,
            rowCount: rows.length,
            affectedRows: typeof res.rowCount === 'number' ? res.rowCount : null,
            truncated: (res.rows || []).length > cap,
            durationMs: Date.now() - started,
          })
        }
      }

      if (effectiveReadOnly) {
        await client.query('ROLLBACK').catch(() => {})
      } else {
        await client.query('RESET ALL').catch(() => {
          tainted = true
        })
      }
      return { results }
    } catch (err) {
      tainted = true
      if (effectiveReadOnly) await client.query('ROLLBACK').catch(() => {})
      if (err?.code === '57014') {
        throw Object.assign(new Error('查询已取消或执行超时。'), { status: 408, cancelled: true })
      }
      throw Object.assign(new Error(err?.message || 'PostgreSQL 查询失败。'), { status: 400 })
    } finally {
      if (queryId) activeQueries.delete(queryId)
      client.release(tainted)
    }
  }

  if (cfg.engine === 'mysql') {
    const activeDatabase = database || schema || cfg.databaseName || ''
    const pool = getMysqlPool(cfg, activeDatabase || null)
    const conn = await pool.getConnection()
    let tainted = false
    const threadId = conn.threadId
    if (queryId && threadId) {
      activeQueries.set(queryId, {
        startedAt: Date.now(),
        cancel: async () => {
          tainted = true
          const killer = await mysql.createConnection(mysqlConfig(cfg, activeDatabase || null))
          try {
            await killer.query(`KILL QUERY ${Number(threadId)}`)
          } finally {
            await killer.end().catch(() => {})
          }
        },
      })
    }
    const results = []
    try {
      const [verRows] = await conn.query('SELECT VERSION()').catch(() => [[['MySQL']]])
      const isMariaDb = /mariadb/i.test(String(verRows?.[0]?.[0] || ''))
      if (isMariaDb) {
        await conn.query(`SET SESSION max_statement_time = ${(timeoutMs / 1000).toFixed(2)}`).catch(() => {})
      } else {
        await conn.query(`SET SESSION max_execution_time = ${Math.floor(timeoutMs)}`).catch(() => {})
      }
      if (effectiveReadOnly) {
        await conn.query('SET TRANSACTION READ ONLY')
        await conn.query('START TRANSACTION READ ONLY')
      }

      for (const s of stmts) {
        const started = Date.now()
        if (isRowReturningSql(s.sql, 'mysql')) {
          const streamed = await new Promise((resolve, reject) => {
            const rows = []
            let fields = []
            let truncated = false
            const q = conn.connection.query({ sql: s.sql, rowsAsArray: true })
            q.on('fields', (f) => {
              fields = f || []
            })
            const stream = q.stream()
            stream.on('data', (row) => {
              if (rows.length >= cap) {
                truncated = true
                tainted = true
                stream.destroy()
                resolve({ rows, fields, truncated })
                return
              }
              rows.push(Array.isArray(row) ? row.map(serialize) : [serialize(row)])
            })
            stream.on('end', () => resolve({ rows, fields, truncated }))
            stream.on('error', (err) => {
              if (truncated) resolve({ rows, fields, truncated })
              else reject(err)
            })
          })
          results.push({
            sql: s.sql,
            columns: (streamed.fields || []).map((f) => ({
              name: f.name,
              dataType: String(f.type || ''),
              nullable: true,
              isPrimaryKey: false,
              foreignKey: null,
              editable: false,
            })),
            rows: streamed.rows,
            rowCount: streamed.rows.length,
            affectedRows: null,
            truncated: streamed.truncated,
            durationMs: Date.now() - started,
          })
        } else {
          const [res] = await conn.query(s.sql)
          results.push({
            sql: s.sql,
            columns: [],
            rows: [],
            rowCount: 0,
            affectedRows: typeof res?.affectedRows === 'number' ? res.affectedRows : null,
            truncated: false,
            durationMs: Date.now() - started,
          })
        }
      }
      if (effectiveReadOnly && !tainted) await conn.query('ROLLBACK').catch(() => {})
      return { results }
    } catch (err) {
      tainted = true
      if (effectiveReadOnly) await conn.query('ROLLBACK').catch(() => {})
      throw Object.assign(new Error(err?.message || 'MySQL 查询失败。'), { status: 400 })
    } finally {
      if (queryId) activeQueries.delete(queryId)
      if (tainted) conn.destroy()
      else conn.release()
    }
  }

  if (cfg.engine === 'mssql') {
    const activeDatabase = database || cfg.databaseName || ''
    const pool = await getMssqlPool(cfg, activeDatabase || null)
    const results = []
    for (const s of stmts) {
      const started = Date.now()
      const request = pool.request()
      request.stream = true
      request.arrayRowMode = true
      let cancelledByUser = false
      let truncated = false
      if (queryId) {
        activeQueries.set(queryId, {
          startedAt: Date.now(),
          cancel: async () => {
            cancelledByUser = true
            request.cancel()
          },
        })
      }
      const res = await new Promise((resolve, reject) => {
        const rows = []
        let columns = []
        let rowsAffected = null
        request.on('recordset', (cols) => {
          columns = (cols || []).map((c) => ({
            name: c.name,
            dataType: c.type?.name || '',
            nullable: Boolean(c.nullable),
            isPrimaryKey: false,
            foreignKey: null,
            editable: false,
          }))
        })
        request.on('row', (row) => {
          if (rows.length >= cap) {
            truncated = true
            request.cancel()
            return
          }
          rows.push(Array.isArray(row) ? row.map(serialize) : [serialize(row)])
        })
        request.on('rowsaffected', (count) => {
          rowsAffected = count
        })
        request.on('error', (err) => {
          if (truncated && (err?.code === 'ECANCEL' || /cancel/i.test(err?.message || ''))) {
            return resolve({ columns, rows, truncated: true, affectedRows: rowsAffected })
          }
          reject(
            Object.assign(new Error(cancelledByUser ? '查询已取消。' : err?.message || 'MSSQL 查询失败。'), {
              status: cancelledByUser ? 499 : 400,
              cancelled: cancelledByUser,
            }),
          )
        })
        request.on('done', () => {
          resolve({ columns, rows, truncated, affectedRows: rowsAffected })
        })
        request.query(s.sql)
      }).finally(() => {
        if (queryId) activeQueries.delete(queryId)
      })
      results.push({
        sql: s.sql,
        columns: res.columns,
        rows: res.rows,
        rowCount: res.rows.length,
        affectedRows: res.columns.length ? null : res.affectedRows,
        truncated: res.truncated,
        durationMs: Date.now() - started,
      })
    }
    return { results }
  }

  throw Object.assign(new Error(`不支持的引擎：${cfg.engine}`), { status: 400 })
}

// ===== 4. TABLE ROWS BROWSER (PAGINATION + SORT + SAFE FILTER) =====
function buildParameterizedWhere(filters = [], customWhere = '', validCols, engine) {
  const parts = []
  const params = []
  const bind = (val) => {
    params.push(val)
    if (engine === 'postgres') return `$${params.length}`
    if (engine === 'mssql') return `@p${params.length - 1}`
    return '?'
  }
  for (const f of filters) {
    if (!validCols.has(f.column)) throw Object.assign(new Error(`未知筛选列：${f.column}`), { status: 400 })
    const col = quoteIdent(f.column, engine)
    if (f.op === 'IS NULL' || f.op === 'IS NOT NULL') {
      parts.push(`${col} ${f.op}`)
    } else if (f.op === 'IN') {
      const list = String(f.value ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter((v) => v !== '')
      if (!list.length) continue
      parts.push(`${col} IN (${list.map((v) => bind(v)).join(', ')})`)
    } else if (f.op === 'LIKE' || f.op === 'NOT LIKE') {
      const val = String(f.value ?? '')
      const pattern = val.includes('%') || val.includes('_') ? val : `%${val}%`
      const expr = engine === 'postgres' ? `CAST(${col} AS text)` : col
      parts.push(`${expr} ${f.op} ${bind(pattern)}`)
    } else {
      parts.push(`${col} ${f.op} ${bind(f.value ?? '')}`)
    }
  }
  if (customWhere && customWhere.trim()) {
    parts.push(`(${customWhere.trim()})`)
  }
  return { clause: parts.length ? ' WHERE ' + parts.join(' AND ') : '', params }
}

export async function fetchTableRowsDriver(cfg, req) {
  if (testDriverOverrides?.[cfg.engine]?.rows) {
    return testDriverOverrides[cfg.engine].rows(cfg, req)
  }
  if (cfg.engine === 'sqlite') {
    return runSqliteWorker('rows', { ...cfg, readOnly: true }, req)
  }
  const started = Date.now()
  const meta = await introspectDriver(cfg, { database: req.database, schema: req.schema })
  const target = [...meta.tables, ...meta.views].find((t) => t.name === req.table)
  if (!target) throw Object.assign(new Error(`未找到表或视图：${req.table}`), { status: 404 })
  const validCols = new Set(target.columns.map((c) => c.name))
  const { clause, params } = buildParameterizedWhere(req.filters || [], req.customWhere || '', validCols, cfg.engine)
  let orderClause = ''
  if (req.sort?.column) {
    if (!validCols.has(req.sort.column)) throw Object.assign(new Error(`未知排序列：${req.sort.column}`), { status: 400 })
    orderClause = ` ORDER BY ${quoteIdent(req.sort.column, cfg.engine)} ${req.sort.dir === 'desc' ? 'DESC' : 'ASC'}`
  }
  const page = Math.max(1, Number(req.page) || 1)
  const pageSize = Math.min(Math.max(1, Number(req.pageSize) || 100), req.exporting ? 50000 : 1000)
  const serialize = req.exporting ? exportCell : serializeCellValue
  const offset = (page - 1) * pageSize
  const tbl = qualifyTable(target.schema, target.name, cfg.engine)
  const colSelect = target.columns.map((c) => quoteIdent(c.name, cfg.engine)).join(', ') || '*'

  if (cfg.engine === 'postgres') {
    const pool = getPgPool(cfg, req.database || cfg.databaseName || 'postgres')
    const client = await pool.connect()
    try {
      await client.query('BEGIN TRANSACTION READ ONLY')
      await client.query(`SET LOCAL statement_timeout = ${Math.floor(cfg.queryTimeoutMs || 15000)}`)
      const limitIdx = params.length + 1
      const offsetIdx = params.length + 2
      const res = await client.query({
        text: `SELECT ${colSelect} FROM ${tbl}${clause}${orderClause} LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        values: [...params, pageSize + 1, offset],
        rowMode: 'array',
      })
      const hasNextPage = res.rows.length > pageSize
      const rows = res.rows.slice(0, pageSize).map((r) => r.map(serialize))
      let exactTotal = null
      if (req.countExact) {
        const cnt = await client.query(`SELECT COUNT(*) AS c FROM ${tbl}${clause}`, params)
        exactTotal = Number(cnt.rows[0]?.c ?? 0)
      }
      await client.query('ROLLBACK').catch(() => {})
      return {
        schema: target.schema,
        table: target.name,
        isView: target.type === 'view',
        columns: target.columns.map((c) => ({ ...c, editable: target.type === 'table' && target.primaryKeys.length > 0 && c.editable })),
        primaryKeys: target.primaryKeys,
        foreignKeys: target.foreignKeys,
        rows,
        page,
        pageSize,
        hasNextPage,
        estimatedTotal: exactTotal !== null ? exactTotal : !clause ? target.estimatedRows : null,
        exactTotal,
        durationMs: Date.now() - started,
      }
    } finally {
      client.release()
    }
  }

  if (cfg.engine === 'mysql') {
    const pool = getMysqlPool(cfg, req.database || target.schema || cfg.databaseName || null)
    const conn = await pool.getConnection()
    try {
      await conn.query('SET TRANSACTION READ ONLY')
      await conn.query('START TRANSACTION READ ONLY')
      const [rawRows] = await conn.query(
        `SELECT ${colSelect} FROM ${tbl}${clause}${orderClause} LIMIT ? OFFSET ?`,
        [...params, pageSize + 1, offset],
      )
      const hasNextPage = rawRows.length > pageSize
      const rows = rawRows.slice(0, pageSize).map((r) => r.map(serialize))
      let exactTotal = null
      if (req.countExact) {
        const [cnt] = await conn.query(`SELECT COUNT(*) FROM ${tbl}${clause}`, params)
        exactTotal = Number(cnt?.[0]?.[0] ?? 0)
      }
      await conn.query('ROLLBACK').catch(() => {})
      return {
        schema: target.schema,
        table: target.name,
        isView: target.type === 'view',
        columns: target.columns.map((c) => ({ ...c, editable: target.type === 'table' && target.primaryKeys.length > 0 && c.editable })),
        primaryKeys: target.primaryKeys,
        foreignKeys: target.foreignKeys,
        rows,
        page,
        pageSize,
        hasNextPage,
        estimatedTotal: exactTotal !== null ? exactTotal : !clause ? target.estimatedRows : null,
        exactTotal,
        durationMs: Date.now() - started,
      }
    } finally {
      conn.release()
    }
  }

  if (cfg.engine === 'mssql') {
    const pool = await getMssqlPool(cfg, req.database || cfg.databaseName || null)
    const request = pool.request()
    request.arrayRowMode = true
    params.forEach((p, idx) => request.input(`p${idx}`, p))
    const fallbackOrder = orderClause || ` ORDER BY ${quoteIdent(target.primaryKeys[0] || target.columns[0]?.name || '1', 'mssql')} ASC`
    const res = await request.query(
      `SELECT ${colSelect} FROM ${tbl}${clause}${fallbackOrder} OFFSET ${offset} ROWS FETCH NEXT ${pageSize + 1} ROWS ONLY`,
    )
    const rawRows = res.recordset || []
    const hasNextPage = rawRows.length > pageSize
    const rows = rawRows.slice(0, pageSize).map((r) => r.map(serialize))
    let exactTotal = null
    if (req.countExact) {
      const cntReq = pool.request()
      params.forEach((p, idx) => cntReq.input(`p${idx}`, p))
      const cnt = await cntReq.query(`SELECT COUNT(*) AS c FROM ${tbl}${clause}`)
      exactTotal = Number(cnt.recordset?.[0]?.c ?? 0)
    }
    return {
      schema: target.schema,
      table: target.name,
      isView: target.type === 'view',
      columns: target.columns.map((c) => ({ ...c, editable: target.type === 'table' && target.primaryKeys.length > 0 && c.editable })),
      primaryKeys: target.primaryKeys,
      foreignKeys: target.foreignKeys,
      rows,
      page,
      pageSize,
      hasNextPage,
      estimatedTotal: exactTotal,
      exactTotal,
      durationMs: Date.now() - started,
    }
  }
  throw Object.assign(new Error(`不支持的引擎：${cfg.engine}`), { status: 400 })
}

// ===== 5. STAGED GRID MUTATION (OPTIMISTIC CONCURRENCY + ATOMIC TX) =====
function formatPreviewVal(v) {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return `'${String(v).replace(/'/g, "''")}'`
}

export async function mutateTableDriver(cfg, req) {
  if (testDriverOverrides?.[cfg.engine]?.mutate) {
    return testDriverOverrides[cfg.engine].mutate(cfg, req)
  }
  if (cfg.engine === 'sqlite') {
    return runSqliteWorker('mutate', cfg, req)
  }
  const meta = await introspectDriver(cfg, { database: req.database, schema: req.schema })
  const target = meta.tables.find((t) => t.name === req.table)
  if (!target) throw Object.assign(new Error(`未找到可编辑表：${req.table}`), { status: 404 })
  if (!target.primaryKeys.length) throw Object.assign(new Error('该表没有主键，暂不支持内联网格编辑。'), { status: 400 })
  const validCols = new Set(target.columns.map((c) => c.name))
  const tbl = qualifyTable(target.schema, target.name, cfg.engine)
  const previewSql = []
  const statements = []

  const nullSafeEq = (col, bind) => {
    const q = quoteIdent(col, cfg.engine)
    if (cfg.engine === 'postgres') return `${q} IS NOT DISTINCT FROM ${bind()}`
    if (cfg.engine === 'mysql') return `${q} <=> ${bind()}`
    const p1 = bind()
    return `(${q} = ${p1} OR (${q} IS NULL AND ${p1} IS NULL))`
  }

  for (const ins of req.inserts || []) {
    const entries = Object.entries(ins.values || {}).filter(([col]) => validCols.has(col))
    const params = []
    const bind = (val) => {
      params.push(val)
      return cfg.engine === 'postgres' ? `$${params.length}` : cfg.engine === 'mssql' ? `@p${params.length - 1}` : '?'
    }
    if (!entries.length) {
      const sql = cfg.engine === 'mysql' ? `INSERT INTO ${tbl} () VALUES ()` : `INSERT INTO ${tbl} DEFAULT VALUES`
      statements.push({ sql, params: [], expectOne: false })
      previewSql.push(sql + ';')
    } else {
      const cols = entries.map(([c]) => quoteIdent(c, cfg.engine)).join(', ')
      const placeholders = entries.map(([, v]) => bind(v)).join(', ')
      statements.push({ sql: `INSERT INTO ${tbl} (${cols}) VALUES (${placeholders})`, params, expectOne: false })
      previewSql.push(`INSERT INTO ${tbl} (${cols}) VALUES (${entries.map(([, v]) => formatPreviewVal(v)).join(', ')});`)
    }
  }

  for (const upd of req.updates || []) {
    const changeEntries = Object.entries(upd.changes || {}).filter(([col]) => validCols.has(col))
    if (!changeEntries.length) continue
    const params = []
    const bind = (val) => {
      params.push(val)
      return cfg.engine === 'postgres' ? `$${params.length}` : cfg.engine === 'mssql' ? `@p${params.length - 1}` : '?'
    }
    const setSql = changeEntries.map(([c, v]) => `${quoteIdent(c, cfg.engine)} = ${bind(v)}`).join(', ')
    const whereParts = []
    for (const pkCol of target.primaryKeys) {
      if (!(pkCol in (upd.pk || {}))) throw Object.assign(new Error(`缺少主键列：${pkCol}`), { status: 400 })
      whereParts.push(nullSafeEq(pkCol, () => bind(upd.pk[pkCol])))
    }
    for (const [col, origVal] of Object.entries(upd.original || {})) {
      if (!validCols.has(col) || target.primaryKeys.includes(col)) continue
      whereParts.push(nullSafeEq(col, () => bind(origVal)))
    }
    statements.push({ sql: `UPDATE ${tbl} SET ${setSql} WHERE ${whereParts.join(' AND ')}`, params, expectOne: true })
    previewSql.push(
      `UPDATE ${tbl} SET ${changeEntries.map(([c, v]) => `${quoteIdent(c, cfg.engine)} = ${formatPreviewVal(v)}`).join(', ')} WHERE ${target.primaryKeys.map((pk) => `${quoteIdent(pk, cfg.engine)} = ${formatPreviewVal(upd.pk[pk])}`).join(' AND ')};`,
    )
  }

  for (const del of req.deletes || []) {
    const params = []
    const bind = (val) => {
      params.push(val)
      return cfg.engine === 'postgres' ? `$${params.length}` : cfg.engine === 'mssql' ? `@p${params.length - 1}` : '?'
    }
    const whereParts = []
    for (const pkCol of target.primaryKeys) {
      if (!(pkCol in (del.pk || {}))) throw Object.assign(new Error(`缺少主键列：${pkCol}`), { status: 400 })
      whereParts.push(nullSafeEq(pkCol, () => bind(del.pk[pkCol])))
    }
    for (const [col, origVal] of Object.entries(del.original || {})) {
      if (!validCols.has(col) || target.primaryKeys.includes(col)) continue
      whereParts.push(nullSafeEq(col, () => bind(origVal)))
    }
    statements.push({ sql: `DELETE FROM ${tbl} WHERE ${whereParts.join(' AND ')}`, params, expectOne: true })
    previewSql.push(
      `DELETE FROM ${tbl} WHERE ${target.primaryKeys.map((pk) => `${quoteIdent(pk, cfg.engine)} = ${formatPreviewVal(del.pk[pk])}`).join(' AND ')};`,
    )
  }

  if (req.dryRun) {
    return { dryRun: true, previewSql, statementCount: statements.length }
  }

  const started = Date.now()
  let affectedRows = 0

  const assertOne = (count) => {
    if (count !== 1) {
      throw Object.assign(
        new Error(
          count === 0
            ? '并发冲突：目标行已被其他会话修改或删除，已自动回滚全部暂存变更，请刷新后重试。'
            : `预期影响 1 行，实际匹配 ${count} 行，已自动回滚。`,
        ),
        { status: 409 },
      )
    }
  }

  if (cfg.engine === 'postgres') {
    const pool = getPgPool(cfg, req.database || cfg.databaseName || 'postgres')
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(`SET LOCAL statement_timeout = ${Math.floor(cfg.queryTimeoutMs || 15000)}`)
      for (const st of statements) {
        const res = await client.query(st.sql, st.params)
        const ch = Number(res.rowCount ?? 0)
        if (st.expectOne) assertOne(ch)
        affectedRows += ch
      }
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err.status ? err : Object.assign(new Error(err?.message || '提交失败，已回滚。'), { status: 400 })
    } finally {
      client.release()
    }
  } else if (cfg.engine === 'mysql') {
    const pool = getMysqlPool(cfg, req.database || target.schema || cfg.databaseName || null)
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      for (const st of statements) {
        const [res] = await conn.query(st.sql, st.params)
        const ch = Number(res?.affectedRows ?? 0)
        if (st.expectOne) assertOne(ch)
        affectedRows += ch
      }
      await conn.commit()
    } catch (err) {
      await conn.rollback().catch(() => {})
      throw err.status ? err : Object.assign(new Error(err?.message || '提交失败，已回滚。'), { status: 400 })
    } finally {
      conn.release()
    }
  } else if (cfg.engine === 'mssql') {
    const pool = await getMssqlPool(cfg, req.database || cfg.databaseName || null)
    const transaction = new mssql.Transaction(pool)
    await transaction.begin()
    try {
      for (const st of statements) {
        const r = new mssql.Request(transaction)
        st.params.forEach((p, idx) => r.input(`p${idx}`, p))
        const res = await r.query(st.sql)
        const ch = Number(res.rowsAffected?.[0] ?? 0)
        if (st.expectOne) assertOne(ch)
        affectedRows += ch
      }
      await transaction.commit()
    } catch (err) {
      await transaction.rollback().catch(() => {})
      throw err.status ? err : Object.assign(new Error(err?.message || '提交失败，已回滚。'), { status: 400 })
    }
  }
  return { dryRun: false, affectedRows, statementCount: statements.length, previewSql, durationMs: Date.now() - started }
}

// ===== 6. BATCH TRANSACTIONAL IMPORT =====
export async function importRowsDriver(cfg, req) {
  if (testDriverOverrides?.[cfg.engine]?.import) {
    return testDriverOverrides[cfg.engine].import(cfg, req)
  }
  if (cfg.engine === 'sqlite') {
    return runSqliteWorker('import', cfg, req)
  }
  const meta = await introspectDriver(cfg, { database: req.database, schema: req.schema })
  const target = meta.tables.find((t) => t.name === req.table)
  if (!target) throw Object.assign(new Error(`未找到目标表：${req.table}`), { status: 404 })
  const validCols = new Set(target.columns.map((c) => c.name))
  const mappedEntries = Object.entries(req.mapping || {}).filter(([, tgt]) => tgt && validCols.has(tgt))
  if (!mappedEntries.length) throw Object.assign(new Error('请至少映射一个有效的目标列。'), { status: 400 })
  const targetCols = mappedEntries.map(([, tgt]) => tgt)
  const records = Array.isArray(req.records) ? req.records : []
  if (req.dryRun) {
    return {
      dryRun: true,
      rowCount: records.length,
      targetCols,
      sample: records.slice(0, 10).map((rec) => mappedEntries.map(([src]) => rec[src] ?? null)),
    }
  }

  const started = Date.now()
  const tbl = qualifyTable(target.schema, target.name, cfg.engine)
  const colsSql = targetCols.map((c) => quoteIdent(c, cfg.engine)).join(', ')
  let inserted = 0

  const extractVals = (rec) =>
    mappedEntries.map(([src]) => {
      const v = rec[src]
      return v === '' && req.emptyAsNull ? null : (v ?? null)
    })

  if (cfg.engine === 'postgres') {
    const pool = getPgPool(cfg, req.database || cfg.databaseName || 'postgres')
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const placeholders = targetCols.map((_, idx) => `$${idx + 1}`).join(', ')
      const sql = `INSERT INTO ${tbl} (${colsSql}) VALUES (${placeholders})`
      for (let i = 0; i < records.length; i++) {
        try {
          await client.query(sql, extractVals(records[i]))
          inserted++
        } catch (rowErr) {
          throw Object.assign(new Error(`第 ${i + 1} 行导入失败（已全部回滚）：${rowErr.message}`), { status: 400 })
        }
      }
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
  } else if (cfg.engine === 'mysql') {
    const pool = getMysqlPool(cfg, req.database || target.schema || cfg.databaseName || null)
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      const placeholders = targetCols.map(() => '?').join(', ')
      const sql = `INSERT INTO ${tbl} (${colsSql}) VALUES (${placeholders})`
      for (let i = 0; i < records.length; i++) {
        try {
          await conn.query(sql, extractVals(records[i]))
          inserted++
        } catch (rowErr) {
          throw Object.assign(new Error(`第 ${i + 1} 行导入失败（已全部回滚）：${rowErr.message}`), { status: 400 })
        }
      }
      await conn.commit()
    } catch (err) {
      await conn.rollback().catch(() => {})
      throw err
    } finally {
      conn.release()
    }
  } else if (cfg.engine === 'mssql') {
    const pool = await getMssqlPool(cfg, req.database || cfg.databaseName || null)
    const tx = new mssql.Transaction(pool)
    await tx.begin()
    try {
      const placeholders = targetCols.map((_, idx) => `@p${idx}`).join(', ')
      const sql = `INSERT INTO ${tbl} (${colsSql}) VALUES (${placeholders})`
      for (let i = 0; i < records.length; i++) {
        try {
          const r = new mssql.Request(tx)
          extractVals(records[i]).forEach((v, idx) => r.input(`p${idx}`, v))
          await r.query(sql)
          inserted++
        } catch (rowErr) {
          throw Object.assign(new Error(`第 ${i + 1} 行导入失败（已全部回滚）：${rowErr.message}`), { status: 400 })
        }
      }
      await tx.commit()
    } catch (err) {
      await tx.rollback().catch(() => {})
      throw err
    }
  }
  return { dryRun: false, inserted, durationMs: Date.now() - started }
}

// ===== 7. CROSS-ENGINE EXPLAIN PLAN NORMALIZATION =====
function normalizePgPlanNode(node) {
  const nodeType = node['Node Type'] || 'Plan'
  const relation = [node['Relation Name'], node['Index Name'] ? `(${node['Index Name']})` : ''].filter(Boolean).join(' ')
  const isSeqScan = nodeType === 'Seq Scan'
  return {
    nodeType,
    relation,
    cost: node['Total Cost'] ?? null,
    startupCost: node['Startup Cost'] ?? null,
    estimatedRows: node['Plan Rows'] ?? null,
    actualRows: node['Actual Rows'] ?? null,
    actualTimeMs: node['Actual Total Time'] ?? null,
    filter: node['Filter'] || node['Index Cond'] || node['Hash Cond'] || '',
    warning: isSeqScan ? '全表顺序扫描 (Seq Scan)' : null,
    children: (node['Plans'] || []).map(normalizePgPlanNode),
  }
}

function normalizeMysqlPlan(jsonObj) {
  const qb = jsonObj?.query_block
  if (!qb) return []
  const nodes = []
  const walkTable = (t) => {
    const access = t.access_type || ''
    nodes.push({
      nodeType: `MySQL ${access || 'SCAN'}`,
      relation: [t.table_name, t.key ? `(idx: ${t.key})` : ''].filter(Boolean).join(' '),
      cost: t.cost_info?.read_cost ? Number(t.cost_info.read_cost) : null,
      estimatedRows: t.rows_examined_per_scan ?? null,
      actualRows: null,
      actualTimeMs: null,
      filter: t.attached_condition || '',
      warning: access === 'ALL' ? '全表扫描 (access_type = ALL)' : null,
      children: [],
    })
  }
  if (qb.table) walkTable(qb.table)
  if (Array.isArray(qb.nested_loop)) {
    for (const item of qb.nested_loop) if (item.table) walkTable(item.table)
  }
  if (qb.ordering_operation?.table) walkTable(qb.ordering_operation.table)
  if (Array.isArray(qb.ordering_operation?.nested_loop)) {
    for (const item of qb.ordering_operation.nested_loop) if (item.table) walkTable(item.table)
  }
  return nodes
}

export async function explainDriver(cfg, { sql, database = '', schema = '', analyze = false }) {
  if (testDriverOverrides?.[cfg.engine]?.explain) {
    return testDriverOverrides[cfg.engine].explain(cfg, { sql, database, schema, analyze })
  }
  const started = Date.now()
  if (cfg.engine === 'sqlite') {
    return runSqliteWorker('explain', { ...cfg, readOnly: true }, { sql })
  }
  if (cfg.engine === 'postgres') {
    const pool = getPgPool(cfg, database || cfg.databaseName || 'postgres')
    const client = await pool.connect()
    try {
      await client.query('BEGIN TRANSACTION READ ONLY')
      await client.query(`SET LOCAL statement_timeout = ${Math.floor(cfg.queryTimeoutMs || 15000)}`)
      if (schema) await client.query(`SET LOCAL search_path TO ${quoteIdent(schema, 'postgres')}, public`)
      const prefix = analyze ? 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' : 'EXPLAIN (FORMAT JSON) '
      const res = await client.query(prefix + sql)
      await client.query('ROLLBACK').catch(() => {})
      const rawArr = res.rows?.[0]?.['QUERY PLAN'] || []
      const root = rawArr[0]?.Plan
      return {
        engine: 'postgres',
        analyzed: Boolean(analyze),
        durationMs: Date.now() - started,
        executionTimeMs: rawArr[0]?.['Execution Time'] ?? null,
        planningTimeMs: rawArr[0]?.['Planning Time'] ?? null,
        planTree: root ? [normalizePgPlanNode(root)] : [],
        rawPlan: JSON.stringify(rawArr, null, 2),
      }
    } finally {
      client.release()
    }
  }
  if (cfg.engine === 'mysql') {
    const pool = getMysqlPool(cfg, database || schema || cfg.databaseName || null)
    const conn = await pool.getConnection()
    try {
      await conn.query('SET TRANSACTION READ ONLY')
      await conn.query('START TRANSACTION READ ONLY')
      const [rows] = await conn.query(`EXPLAIN FORMAT=JSON ${sql}`)
      await conn.query('ROLLBACK').catch(() => {})
      const rawText = String(rows?.[0]?.[0] || '{}')
      let parsed = {}
      try {
        parsed = JSON.parse(rawText)
      } catch {}
      return {
        engine: 'mysql',
        analyzed: false,
        durationMs: Date.now() - started,
        planTree: normalizeMysqlPlan(parsed),
        rawPlan: rawText,
      }
    } finally {
      conn.release()
    }
  }
  if (cfg.engine === 'mssql') {
    // Dedicated disposable single-connection pool so SET SHOWPLAN_ALL ON can NEVER poison the main pool!
    const disposablePool = new mssql.ConnectionPool(mssqlConfig(cfg, database || cfg.databaseName || null, 1))
    await disposablePool.connect()
    try {
      const req = disposablePool.request()
      await req.batch('SET SHOWPLAN_ALL ON')
      const planRes = await disposablePool.request().query(sql)
      const rows = planRes.recordset || []
      const nodes = rows.map((r) => ({
        nodeType: r.PhysicalOp || r.LogicalOp || 'Step',
        relation: r.StmtText || '',
        cost: r.TotalSubtreeCost ?? null,
        estimatedRows: r.EstimateRows ?? null,
        actualRows: null,
        actualTimeMs: null,
        warning: /Table Scan|Clustered Index Scan/i.test(String(r.PhysicalOp || '')) ? `全表/全索引扫描 (${r.PhysicalOp})` : null,
        children: [],
      }))
      return {
        engine: 'mssql',
        analyzed: false,
        durationMs: Date.now() - started,
        planTree: nodes,
        rawPlan: JSON.stringify(rows, null, 2),
      }
    } finally {
      await disposablePool.close().catch(() => {})
    }
  }
  throw Object.assign(new Error(`不支持的引擎：${cfg.engine}`), { status: 400 })
}
