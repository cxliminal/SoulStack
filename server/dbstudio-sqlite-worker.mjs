import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync, constants } from 'node:sqlite'
import { quoteIdent, splitSqlStatements } from '../shared/dbstudio-sql.mjs'

const MAX_CELL_TEXT = 100_000

const READ_ONLY_PRAGMAS = new Set([
  'table_info',
  'table_xinfo',
  'index_list',
  'index_info',
  'index_xinfo',
  'foreign_key_list',
  'database_list',
  'compile_options',
  'collation_list',
  'pragma_list',
  'quick_check',
  'integrity_check',
  'page_size',
  'page_count',
  'freelist_count',
  'encoding',
  'user_version',
  'schema_version',
  'journal_mode',
  'foreign_keys',
])

const ALWAYS_DENIED = new Set([
  constants.SQLITE_ATTACH,
  constants.SQLITE_DETACH,
  constants.SQLITE_CREATE_VTABLE,
  constants.SQLITE_DROP_VTABLE,
])

const READ_ONLY_ALLOWED = new Set([
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_RECURSIVE,
])

function serializeCell(val) {
  if (val === null || val === undefined) return null
  if (typeof val === 'bigint') {
    if (val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(val)
    }
    return val.toString()
  }
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
    const buf = Buffer.from(val)
    return {
      __dbType: 'binary',
      bytes: buf.length,
      hexPreview: buf.subarray(0, 32).toString('hex') + (buf.length > 32 ? '…' : ''),
    }
  }
  if (typeof val === 'string' && val.length > MAX_CELL_TEXT) {
    return {
      __dbType: 'truncated_text',
      totalChars: val.length,
      preview: val.slice(0, 2000),
    }
  }
  return val
}

function openDb(filePath, readOnly, timeoutMs) {
  const db = new DatabaseSync(filePath, {
    readOnly: Boolean(readOnly),
    timeout: Math.min(Math.max(Number(timeoutMs) || 5000, 1000), 30000),
    defensive: true,
  })
  if (typeof db.enableDefensive === 'function') {
    db.enableDefensive(true)
  }
  db.setAuthorizer((actionCode, arg1, arg2) => {
    if (ALWAYS_DENIED.has(actionCode)) return constants.SQLITE_DENY
    if (readOnly) {
      if (READ_ONLY_ALLOWED.has(actionCode)) return constants.SQLITE_OK
      if (actionCode === constants.SQLITE_PRAGMA) {
        const name = String(arg1 || '').toLowerCase()
        // Deny PRAGMA assignments (arg2 is set when mutating non-table pragmas)
        if (READ_ONLY_PRAGMAS.has(name) && (arg2 === null || ['table_info', 'table_xinfo', 'index_list', 'index_info', 'index_xinfo', 'foreign_key_list'].includes(name))) {
          return constants.SQLITE_OK
        }
        return constants.SQLITE_DENY
      }
      return constants.SQLITE_DENY
    }
    return constants.SQLITE_OK
  })
  return db
}

function introspectSqlite(db) {
  const objects = db
    .prepare(
      `SELECT type, name, sql FROM sqlite_master
       WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
       ORDER BY type ASC, name ASC`,
    )
    .all()

  const tables = []
  const views = []
  const foreignKeysAll = []

  for (const obj of objects) {
    const quoted = quoteIdent(obj.name, 'sqlite')
    const colRows = db.prepare(`PRAGMA table_info(${quoted})`).all()
    const fkRows = obj.type === 'table' ? db.prepare(`PRAGMA foreign_key_list(${quoted})`).all() : []
    const idxRows = obj.type === 'table' ? db.prepare(`PRAGMA index_list(${quoted})`).all() : []

    const fkByCol = new Map()
    const fkList = fkRows.map((fk) => {
      const entry = {
        name: `fk_${obj.name}_${fk.id}_${fk.seq}`,
        fromSchema: 'main',
        fromTable: obj.name,
        fromColumn: fk.from,
        toSchema: 'main',
        toTable: fk.table,
        toColumn: fk.to || 'rowid',
        onUpdate: fk.on_update,
        onDelete: fk.on_delete,
      }
      fkByCol.set(fk.from, entry)
      foreignKeysAll.push(entry)
      return entry
    })

    const columns = colRows.map((c) => ({
      name: c.name,
      dataType: c.type || 'ANY',
      nullable: c.notnull === 0 && c.pk === 0,
      defaultValue: c.dflt_value ?? null,
      isPrimaryKey: c.pk > 0,
      pkPosition: c.pk > 0 ? c.pk : null,
      foreignKey: fkByCol.get(c.name) || null,
      comment: '',
      editable: true,
    }))

    const indexes = idxRows.map((idx) => {
      const idxCols = db.prepare(`PRAGMA index_info(${quoteIdent(idx.name, 'sqlite')})`).all()
      return {
        name: idx.name,
        unique: Boolean(idx.unique),
        origin: idx.origin,
        columns: idxCols.map((ic) => ic.name).filter(Boolean),
        definition: '',
      }
    })

    const item = {
      schema: 'main',
      name: obj.name,
      type: obj.type,
      columns,
      indexes,
      foreignKeys: fkList,
      primaryKeys: columns
        .filter((c) => c.isPrimaryKey)
        .sort((a, b) => (a.pkPosition || 0) - (b.pkPosition || 0))
        .map((c) => c.name),
      ddl: obj.sql ? `${obj.sql};` : '',
      estimatedRows: null,
      sizeBytes: null,
    }
    if (obj.type === 'view') views.push(item)
    else tables.push(item)
  }

  return {
    databases: ['main'],
    schemas: ['main'],
    activeDatabase: 'main',
    activeSchema: 'main',
    tables,
    views,
    foreignKeys: foreignKeysAll,
  }
}

const exportCell = (val) => typeof val === 'string' ? val : serializeCell(val)

function runStatements(db, sql, maxRows, exporting = false) {
  const stmts = splitSqlStatements(sql, 'sqlite')
  const results = []
  for (const s of stmts) {
    const started = Date.now()
    const stmt = db.prepare(s.sql)
    const cols = stmt.columns()
    if (cols.length > 0) {
      stmt.setReturnArrays(true)
      stmt.setReadBigInts(true)
      const rows = []
      let truncated = false
      for (const row of stmt.iterate()) {
        if (rows.length >= maxRows) {
          truncated = true
          break
        }
        rows.push(row.map(exporting ? exportCell : serializeCell))
      }
      results.push({
        sql: s.sql,
        columns: cols.map((c) => ({
          name: c.name,
          dataType: c.type || '',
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
    } else {
      const info = stmt.run()
      const changes = typeof info?.changes === 'bigint' ? Number(info.changes) : Number(info?.changes ?? 0)
      results.push({
        sql: s.sql,
        columns: [],
        rows: [],
        rowCount: 0,
        affectedRows: changes,
        truncated: false,
        durationMs: Date.now() - started,
      })
    }
  }
  return { results }
}

function buildWhereClause(filters = [], customWhere = '', validCols) {
  const parts = []
  const params = []
  for (const f of filters) {
    if (!validCols.has(f.column)) throw new Error(`未知筛选列：${f.column}`)
    const col = quoteIdent(f.column, 'sqlite')
    if (f.op === 'IS NULL' || f.op === 'IS NOT NULL') {
      parts.push(`${col} ${f.op}`)
    } else if (f.op === 'IN') {
      const list = String(f.value ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter((v) => v !== '')
      if (!list.length) continue
      parts.push(`${col} IN (${list.map(() => '?').join(', ')})`)
      params.push(...list)
    } else if (f.op === 'LIKE' || f.op === 'NOT LIKE') {
      parts.push(`${col} ${f.op} ?`)
      const val = String(f.value ?? '')
      params.push(val.includes('%') || val.includes('_') ? val : `%${val}%`)
    } else {
      parts.push(`${col} ${f.op} ?`)
      params.push(f.value ?? '')
    }
  }
  if (customWhere && customWhere.trim()) {
    parts.push(`(${customWhere.trim()})`)
  }
  return {
    clause: parts.length ? ' WHERE ' + parts.join(' AND ') : '',
    params,
  }
}

function fetchRows(db, req) {
  const started = Date.now()
  const schema = introspectSqlite(db)
  const target = [...schema.tables, ...schema.views].find((t) => t.name === req.table)
  if (!target) throw new Error(`未找到表或视图：${req.table}`)
  const validCols = new Set(target.columns.map((c) => c.name))
  const { clause, params } = buildWhereClause(req.filters || [], req.customWhere || '', validCols)
  let orderClause = ''
  if (req.sort?.column) {
    if (!validCols.has(req.sort.column)) throw new Error(`未知排序列：${req.sort.column}`)
    const dir = req.sort.dir === 'desc' ? 'DESC' : 'ASC'
    orderClause = ` ORDER BY ${quoteIdent(req.sort.column, 'sqlite')} ${dir}`
  }
  const page = Math.max(1, Number(req.page) || 1)
  const pageSize = Math.min(Math.max(1, Number(req.pageSize) || 100), req.exporting ? 50000 : 1000)
  const offset = (page - 1) * pageSize
  const tbl = quoteIdent(target.name, 'sqlite')
  const sql = `SELECT * FROM ${tbl}${clause}${orderClause} LIMIT ? OFFSET ?`
  const stmt = db.prepare(sql)
  stmt.setReturnArrays(true)
  stmt.setReadBigInts(true)
  const rawRows = stmt.all(...params, pageSize + 1, offset)
  const hasNextPage = rawRows.length > pageSize
  const rows = rawRows.slice(0, pageSize).map((r) => r.map(req.exporting ? exportCell : serializeCell))

  let exactTotal = null
  if (req.countExact) {
    const cnt = db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}${clause}`).get(...params)
    exactTotal = Number(cnt?.c ?? 0)
  }

  return {
    schema: 'main',
    table: target.name,
    isView: target.type === 'view',
    columns: target.columns.map((c) => ({ ...c, editable: target.type === 'table' && target.primaryKeys.length > 0 })),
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

function mutateSqlite(db, req) {
  const schema = introspectSqlite(db)
  const target = schema.tables.find((t) => t.name === req.table)
  if (!target) throw new Error(`未找到可编辑表：${req.table}`)
  if (!target.primaryKeys.length) throw new Error('该表没有主键，暂不支持内联网格编辑。')
  const validCols = new Set(target.columns.map((c) => c.name))
  const tbl = quoteIdent(target.name, 'sqlite')
  const previewSql = []
  const statements = []

  const formatPreviewVal = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`)

  for (const ins of req.inserts || []) {
    const entries = Object.entries(ins.values || {}).filter(([col]) => validCols.has(col))
    if (!entries.length) {
      const sql = `INSERT INTO ${tbl} DEFAULT VALUES`
      statements.push({ sql, params: [], expectOne: false })
      previewSql.push(sql + ';')
    } else {
      const cols = entries.map(([c]) => quoteIdent(c, 'sqlite')).join(', ')
      const placeholders = entries.map(() => '?').join(', ')
      const vals = entries.map(([, v]) => v)
      statements.push({ sql: `INSERT INTO ${tbl} (${cols}) VALUES (${placeholders})`, params: vals, expectOne: false })
      previewSql.push(`INSERT INTO ${tbl} (${cols}) VALUES (${vals.map(formatPreviewVal).join(', ')});`)
    }
  }

  for (const upd of req.updates || []) {
    const changeEntries = Object.entries(upd.changes || {}).filter(([col]) => validCols.has(col))
    if (!changeEntries.length) continue
    const setSql = changeEntries.map(([c]) => `${quoteIdent(c, 'sqlite')} = ?`).join(', ')
    const setParams = changeEntries.map(([, v]) => v)
    const whereParts = []
    const whereParams = []
    for (const pkCol of target.primaryKeys) {
      if (!(pkCol in (upd.pk || {}))) throw new Error(`缺少主键列：${pkCol}`)
      whereParts.push(`${quoteIdent(pkCol, 'sqlite')} IS ?`)
      whereParams.push(upd.pk[pkCol])
    }
    for (const [col, origVal] of Object.entries(upd.original || {})) {
      if (!validCols.has(col) || target.primaryKeys.includes(col)) continue
      whereParts.push(`${quoteIdent(col, 'sqlite')} IS ?`)
      whereParams.push(origVal)
    }
    const sql = `UPDATE ${tbl} SET ${setSql} WHERE ${whereParts.join(' AND ')}`
    statements.push({ sql, params: [...setParams, ...whereParams], expectOne: true })
    previewSql.push(
      `UPDATE ${tbl} SET ${changeEntries.map(([c, v]) => `${quoteIdent(c, 'sqlite')} = ${formatPreviewVal(v)}`).join(', ')} WHERE ${target.primaryKeys.map((pk) => `${quoteIdent(pk, 'sqlite')} IS ${formatPreviewVal(upd.pk[pk])}`).join(' AND ')};`,
    )
  }

  for (const del of req.deletes || []) {
    const whereParts = []
    const whereParams = []
    for (const pkCol of target.primaryKeys) {
      if (!(pkCol in (del.pk || {}))) throw new Error(`缺少主键列：${pkCol}`)
      whereParts.push(`${quoteIdent(pkCol, 'sqlite')} IS ?`)
      whereParams.push(del.pk[pkCol])
    }
    for (const [col, origVal] of Object.entries(del.original || {})) {
      if (!validCols.has(col) || target.primaryKeys.includes(col)) continue
      whereParts.push(`${quoteIdent(col, 'sqlite')} IS ?`)
      whereParams.push(origVal)
    }
    const sql = `DELETE FROM ${tbl} WHERE ${whereParts.join(' AND ')}`
    statements.push({ sql, params: whereParams, expectOne: true })
    previewSql.push(
      `DELETE FROM ${tbl} WHERE ${target.primaryKeys.map((pk) => `${quoteIdent(pk, 'sqlite')} IS ${formatPreviewVal(del.pk[pk])}`).join(' AND ')};`,
    )
  }

  if (req.dryRun) {
    return { dryRun: true, previewSql, statementCount: statements.length }
  }

  const started = Date.now()
  let affectedRows = 0
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const st of statements) {
      const info = db.prepare(st.sql).run(...st.params)
      const ch = typeof info?.changes === 'bigint' ? Number(info.changes) : Number(info?.changes ?? 0)
      if (st.expectOne && ch !== 1) {
        const err = new Error(
          ch === 0
            ? '并发冲突：目标行已被其他会话修改或删除，已自动回滚全部暂存变更，请刷新后重试。'
            : `预期影响 1 行，实际匹配 ${ch} 行，已自动回滚。`,
        )
        err.status = 409
        throw err
      }
      affectedRows += ch
    }
    db.exec('COMMIT')
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {}
    throw err
  }
  return { dryRun: false, affectedRows, statementCount: statements.length, previewSql, durationMs: Date.now() - started }
}

function importSqlite(db, req) {
  const schema = introspectSqlite(db)
  const target = schema.tables.find((t) => t.name === req.table)
  if (!target) throw new Error(`未找到目标表：${req.table}`)
  const validCols = new Set(target.columns.map((c) => c.name))
  const mappedEntries = Object.entries(req.mapping || {}).filter(([, tgt]) => tgt && validCols.has(tgt))
  if (!mappedEntries.length) throw new Error('请至少映射一个有效的目标列。')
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
  const tbl = quoteIdent(target.name, 'sqlite')
  const colsSql = targetCols.map((c) => quoteIdent(c, 'sqlite')).join(', ')
  const placeholders = targetCols.map(() => '?').join(', ')
  const stmt = db.prepare(`INSERT INTO ${tbl} (${colsSql}) VALUES (${placeholders})`)
  let inserted = 0
  db.exec('BEGIN IMMEDIATE')
  try {
    for (let i = 0; i < records.length; i++) {
      const rec = records[i]
      const vals = mappedEntries.map(([src]) => {
        const v = rec[src]
        return v === '' && req.emptyAsNull ? null : (v ?? null)
      })
      try {
        stmt.run(...vals)
        inserted++
      } catch (rowErr) {
        throw new Error(`第 ${i + 1} 行导入失败（已全部回滚）：${rowErr.message}`)
      }
    }
    db.exec('COMMIT')
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {}
    throw err
  }
  return { dryRun: false, inserted, durationMs: Date.now() - started }
}

function explainSqlite(db, sql) {
  const started = Date.now()
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all()
  const nodesById = new Map()
  const roots = []
  for (const r of rows) {
    const detail = String(r.detail || '')
    const isFullScan = /\bSCAN\b/i.test(detail) && !/\bUSING (?:COVERING )?INDEX\b/i.test(detail) && !/\bINTEGER PRIMARY KEY\b/i.test(detail)
    const node = {
      id: r.id,
      parent: r.parent,
      nodeType: /\bSEARCH\b/i.test(detail) ? 'Index Search' : /\bSCAN\b/i.test(detail) ? 'Table Scan' : 'Plan Step',
      relation: detail,
      cost: null,
      estimatedRows: null,
      actualRows: null,
      actualTimeMs: null,
      warning: isFullScan ? '全表扫描 (Full Table Scan)' : null,
      children: [],
    }
    nodesById.set(r.id, node)
  }
  for (const node of nodesById.values()) {
    const parent = nodesById.get(node.parent)
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  return {
    engine: 'sqlite',
    analyzed: false,
    durationMs: Date.now() - started,
    planTree: roots,
    rawPlan: rows.map((r) => `[${r.id} <- ${r.parent}] ${r.detail}`).join('\n'),
  }
}

try {
  const { op, filePath, readOnly, timeoutMs, payload } = workerData
  const db = openDb(filePath, readOnly, timeoutMs)
  let result
  try {
    if (op === 'test') {
      const started = Date.now()
      const row = db.prepare('SELECT sqlite_version() AS ver').get()
      result = {
        ok: true,
        serverVersion: `SQLite ${row?.ver || 'unknown'}`,
        latencyMs: Date.now() - started,
        databases: ['main'],
      }
    } else if (op === 'schema') {
      result = introspectSqlite(db)
    } else if (op === 'query') {
      result = runStatements(db, payload.sql, payload.maxRows || 500, payload.exporting)
    } else if (op === 'rows') {
      result = fetchRows(db, payload)
    } else if (op === 'mutate') {
      result = mutateSqlite(db, payload)
    } else if (op === 'import') {
      result = importSqlite(db, payload)
    } else if (op === 'explain') {
      result = explainSqlite(db, payload.sql)
    } else {
      throw new Error(`未知 SQLite 操作：${op}`)
    }
  } finally {
    try {
      db.close()
    } catch {}
  }
  parentPort.postMessage({ ok: true, result })
} catch (err) {
  parentPort.postMessage({
    ok: false,
    error: err?.message || 'SQLite 执行失败。',
    status: err?.status || 400,
  })
}
