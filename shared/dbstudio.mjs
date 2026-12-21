import { quoteIdent, qualifyTable } from './dbstudio-sql.mjs'

export const DB_ENGINES = {
  postgres: {
    id: 'postgres',
    label: 'PostgreSQL',
    shortLabel: 'PG',
    defaultPort: 5432,
    defaultSchema: 'public',
    formatterLanguage: 'postgresql',
    supportsSchemas: true,
    supportsDatabases: true,
    supportsSsl: true,
  },
  mysql: {
    id: 'mysql',
    label: 'MySQL / MariaDB',
    shortLabel: 'MySQL',
    defaultPort: 3306,
    defaultSchema: '',
    formatterLanguage: 'mysql',
    supportsSchemas: false,
    supportsDatabases: true,
    supportsSsl: true,
  },
  mssql: {
    id: 'mssql',
    label: 'SQL Server (MSSQL)',
    shortLabel: 'MSSQL',
    defaultPort: 1433,
    defaultSchema: 'dbo',
    formatterLanguage: 'tsql',
    supportsSchemas: true,
    supportsDatabases: true,
    supportsSsl: true,
  },
  sqlite: {
    id: 'sqlite',
    label: 'SQLite',
    shortLabel: 'SQLite',
    defaultPort: null,
    defaultSchema: 'main',
    formatterLanguage: 'sqlite',
    supportsSchemas: false,
    supportsDatabases: false,
    supportsSsl: false,
  },
}

export const DB_ENGINE_IDS = Object.keys(DB_ENGINES)

export const DB_ENVIRONMENTS = {
  local: { id: 'local', label: '本机 Local', shortLabel: 'LOCAL', color: '#19866e', soft: '#e8f7f3' },
  dev: { id: 'dev', label: '开发 Dev', shortLabel: 'DEV', color: '#2563eb', soft: '#eff6ff' },
  staging: { id: 'staging', label: '预发 Staging', shortLabel: 'STAGING', color: '#d97706', soft: '#fffbeb' },
  prod: { id: 'prod', label: '生产 Prod', shortLabel: 'PROD', color: '#dc2626', soft: '#fef2f2' },
}

export const DB_ENV_IDS = Object.keys(DB_ENVIRONMENTS)

export const DB_SSL_MODES = ['disable', 'prefer', 'require', 'verify-full']

export const FILTER_OPERATORS = [
  { id: '=', label: '=' },
  { id: '!=', label: '≠' },
  { id: '>', label: '>' },
  { id: '>=', label: '≥' },
  { id: '<', label: '<' },
  { id: '<=', label: '≤' },
  { id: 'LIKE', label: '包含 (LIKE)' },
  { id: 'NOT LIKE', label: '不包含' },
  { id: 'IN', label: '在列表中 (IN)' },
  { id: 'IS NULL', label: '为空 (NULL)', unary: true },
  { id: 'IS NOT NULL', label: '非空', unary: true },
]

export const FILTER_OP_IDS = FILTER_OPERATORS.map((o) => o.id)

export const EXPORT_FORMATS = ['csv', 'json', 'sql', 'markdown']

export function sanitizeFilename(raw, fallback = 'export') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80)
  return cleaned || fallback
}

// Hardened CSV cell escaping: RFC 4180 + Excel formula injection protection even after leading whitespace/control chars.
export function csvCell(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  let text = formatCellPlain(value)
  const stripped = text.replace(/^[\s\u0000-\u001f]+/, '')
  if (/^[=+\-@]/.test(stripped) || /^[\t\r]/.test(text)) {
    text = "'" + text
  }
  if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"'
  return text
}

export function formatCellPlain(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') {
    if (value.__dbType === 'binary') return `[binary ${value.bytes} B: ${value.hexPreview || ''}]`
    if (value.__dbType === 'truncated_text') return value.preview || ''
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

export function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL'
  if (typeof value === 'object') {
    if (value.__dbType === 'binary') return `/* binary ${value.bytes}B */ NULL`
    if (value.__dbType === 'truncated_text') return "'" + String(value.preview || '').replace(/'/g, "''") + "'"
    return "'" + JSON.stringify(value).replace(/'/g, "''") + "'"
  }
  return "'" + String(value).replace(/'/g, "''") + "'"
}

function disambiguateColumnNames(columns) {
  const used = new Set()
  return columns.map((c, idx) => {
    const base = c?.name || `col_${idx+1}`
    let unique=base
    let n=2
    while (used.has(unique)) unique = `${base}_${n++}`
    used.add(unique)
    return unique
  })
}

export function formatExport({ format, columns = [], rows = [], tableName = 'query_result', schemaName = '', engine = 'postgres' }) {
  const names = columns.map((c, i) => c?.name || `col_${i + 1}`)
  const safeBase = sanitizeFilename(tableName, 'query_result')

  if (format === 'csv') {
    const lines = [disambiguateColumnNames(columns).map(csvCell).join(',')]
    for (const row of rows) {
      lines.push(names.map((_, i) => csvCell(row[i])).join(','))
    }
    return {
      filename: `${safeBase}.csv`,
      contentType: 'text/csv; charset=utf-8',
      body: '\uFEFF' + lines.join('\r\n'),
    }
  }

  if (format === 'json') {
    const uniqueNames = disambiguateColumnNames(columns)
    const objects = rows.map((row) => {
      const obj = Object.create(null)
      for (let i = 0; i < uniqueNames.length; i++) obj[uniqueNames[i]] = row[i] ?? null
      return obj
    })
    return {
      filename: `${safeBase}.json`,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(objects, null, 2),
    }
  }

  if (format === 'sql') {
    const target = qualifyTable(schemaName, tableName || 'exported_table', engine)
    const colList = names.map((n) => quoteIdent(n, engine)).join(', ')
    const lines = rows.map(
      (row) => `INSERT INTO ${target} (${colList}) VALUES (${names.map((_, i) => sqlLiteral(row[i])).join(', ')});`,
    )
    return {
      filename: `${safeBase}.sql`,
      contentType: 'text/plain; charset=utf-8',
      body: lines.join('\n') + (lines.length ? '\n' : ''),
    }
  }

  if (format === 'markdown') {
    const escMd = (v) =>
      formatCellPlain(v)
        .replace(/\|/g, '\\|')
        .replace(/\r?\n/g, ' ')
    const header = '| ' + names.map(escMd).join(' | ') + ' |'
    const sep = '| ' + names.map(() => '---').join(' | ') + ' |'
    const bodyLines = rows.map((row) => '| ' + names.map((_, i) => escMd(row[i])).join(' | ') + ' |')
    return {
      filename: `${safeBase}.md`,
      contentType: 'text/markdown; charset=utf-8',
      body: [header, sep, ...bodyLines].join('\n') + '\n',
    }
  }

  throw Object.assign(new Error('不支持的导出格式。'), { status: 400 })
}

// RFC 4180 CSV parser for CSV Import wizard
export function parseCsvText(rawText, maxRows = 10000) {
  const text = String(rawText || '').replace(/^\uFEFF/, '')
  const rows = []
  let row = []
  let cell = ''
  let inQuotes = false
  let closed = false
  const reject = (message) => { throw Object.assign(new Error(message), {status:400}) }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (closed && ![',','\r','\n'].includes(ch)) reject(`CSV 第 ${rows.length+1} 行引号后存在无效字符。`)
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
          closed = true
        }
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      if (cell.length) reject(`CSV 第 ${rows.length+1} 行存在未转义的引号。`)
      inQuotes = true
    } else if (ch === ',') {
      closed = false
      row.push(cell)
      cell = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      closed = false
      row.push(cell)
      cell = ''
      if (row.some((v) => v !== '')) rows.push(row)
      row = []
      if (rows.length > maxRows + 1) break
    } else {
      cell += ch
    }
  }
  if (inQuotes) reject('CSV 末尾存在未闭合的引号，请检查原文件。')
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    if (row.some((v) => v !== '')) rows.push(row)
  }
  if (!rows.length) return { headers: [], records: [] }
  const headers = rows[0].map((h, i) => String(h || '').trim() || `column_${i + 1}`)
  if (new Set(headers).size !== headers.length) reject('CSV 表头存在重复列名，请先重命名。')
  const records = rows.slice(1, maxRows + 1).map((vals, index) => {
    if(vals.length!==headers.length) reject(`CSV 第 ${index+2} 行的列数与表头不一致。`)
    const obj = Object.create(null)
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]] = vals[i] ?? ''
    }
    return obj
  })
  return { headers, records, truncated: rows.length - 1 > maxRows }
}

// DataGrip-style Aggregates Bar computation
export function computeCellAggregates(values) {
  const count = values.length
  let nonNull = 0
  const distinct = new Set()
  let numericCount = 0
  let sum = 0
  let min = null
  let max = null
  for (const raw of values) {
    if (raw === null || raw === undefined) continue
    nonNull++
    const key = typeof raw === 'object' ? JSON.stringify(raw) : String(raw)
    distinct.add(key)
    let num = NaN
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      num = raw
    } else if (typeof raw === 'string' && raw.trim() !== '' && /^-?\d+(?:\.\d+)?$/.test(raw.trim())) {
      const parsed = Number(raw.trim())
      if (Number.isFinite(parsed)) num = parsed
    }
    if (!Number.isNaN(num)) {
      numericCount++
      sum += num
      if (min === null || num < min) min = num
      if (max === null || num > max) max = num
    }
  }
  return {
    count,
    nonNull,
    nullCount: count - nonNull,
    distinct: distinct.size,
    numericCount,
    sum: numericCount ? Number(sum.toFixed(6)) : null,
    avg: numericCount ? Number((sum / numericCount).toFixed(6)) : null,
    min,
    max,
  }
}
