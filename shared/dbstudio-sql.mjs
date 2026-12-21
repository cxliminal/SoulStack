// Dialect-aware SQL lexer, statement splitter, identifier quoting, and default-deny risk classifier.

export function quoteIdent(ident, engine = 'postgres') {
  const s = String(ident ?? '')
  if (!s) throw Object.assign(new Error('标识符不能为空。'), { status: 400 })
  if (engine === 'mysql') return '`' + s.replace(/`/g, '``') + '`'
  if (engine === 'mssql') return '[' + s.replace(/]/g, ']]') + ']'
  return '"' + s.replace(/"/g, '""') + '"'
}

export function qualifyTable(schema, table, engine = 'postgres') {
  const t = quoteIdent(table, engine)
  if (!schema || (engine === 'sqlite' && schema === 'main')) return t
  return `${quoteIdent(schema, engine)}.${t}`
}

const DANGEROUS_FUNCTIONS = new Set([
  'PG_TERMINATE_BACKEND',
  'PG_CANCEL_BACKEND',
  'PG_RELOAD_CONF',
  'PG_ROTATE_LOGFILE',
  'PG_READ_FILE',
  'PG_READ_BINARY_FILE',
  'PG_LS_DIR',
  'PG_STAT_FILE',
  'LO_IMPORT',
  'LO_EXPORT',
  'LO_UNLINK',
  'SET_CONFIG',
  'DBLINK',
  'DBLINK_EXEC',
  'DBLINK_CONNECT',
  'LOAD_FILE',
  'XP_CMDSHELL',
  'SP_CONFIGURE',
  'SP_OACREATE',
  'OPENROWSET',
  'OPENDATASOURCE',
  'OPENQUERY',
  'SYS_EXEC',
  'SYS_EVAL',
])

const READ_ONLY_SQLITE_PRAGMAS = new Set([
  'TABLE_INFO',
  'TABLE_XINFO',
  'INDEX_LIST',
  'INDEX_INFO',
  'INDEX_XINFO',
  'FOREIGN_KEY_LIST',
  'DATABASE_LIST',
  'COMPILE_OPTIONS',
  'COLLATION_LIST',
  'PRAGMA_LIST',
  'QUICK_CHECK',
  'INTEGRITY_CHECK',
  'PAGE_SIZE',
  'PAGE_COUNT',
  'FREELIST_COUNT',
  'ENCODING',
  'USER_VERSION',
  'SCHEMA_VERSION',
  'JOURNAL_MODE',
  'FOREIGN_KEYS',
])

const WRITE_OR_SIDE_EFFECT_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'REPLACE',
  'UPSERT',
  'DROP',
  'TRUNCATE',
  'ALTER',
  'CREATE',
  'GRANT',
  'REVOKE',
  'COPY',
  'DO',
  'CALL',
  'EXEC',
  'EXECUTE',
  'PREPARE',
  'DEALLOCATE',
  'SET',
  'RESET',
  'VACUUM',
  'REINDEX',
  'CLUSTER',
  'ATTACH',
  'DETACH',
  'LOAD',
  'BULK',
  'DBCC',
  'LOCK',
  'UNLOCK',
  'KILL',
  'SHUTDOWN',
  'CHECKPOINT',
  'INSTALL',
  'UNINSTALL',
  'BACKUP',
  'RESTORE',
  'RENAME',
  'COMMENT',
  'REFRESH',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
  'START',
  'USE',
])

const isIdentStart = (ch) => /[A-Za-z_$\u0080-\uffff]/.test(ch)
const isIdentPart = (ch) => /[A-Za-z0-9_$\u0080-\uffff]/.test(ch)

/**
 * Dialect-aware SQL tokenizer.
 * - Tracks comments (and flags them for custom WHERE checks).
 * - In MySQL, conditional comments `/*!50000 ... *\/` are NOT skipped: inner executable tokens are emitted!
 * - In PostgreSQL, `#` is NOT a comment (preserves `#>` / `#>>` JSON operators) and `$tag$...$tag$` is supported.
 * - In MySQL, backslash escapes inside `'...'` strings are honored.
 */
export function tokenizeSql(sql, engine = 'postgres') {
  const src = String(sql || '')
  const tokens = []
  let hasComment = false
  let i = 0
  const len = src.length
  let inMysqlConditional = false

  while (i < len) {
    const ch = src[i]
    const next = src[i + 1]

    // Whitespace
    if (/\s/.test(ch)) {
      i++
      continue
    }

    // Closing of MySQL conditional comment /*! ... */
    if (inMysqlConditional && ch === '*' && next === '/') {
      inMysqlConditional = false
      i += 2
      continue
    }

    // Line comment: --
    if (ch === '-' && next === '-') {
      hasComment = true
      i += 2
      while (i < len && src[i] !== '\n') i++
      continue
    }

    // MySQL # line comment (NEVER in postgres!)
    if (engine === 'mysql' && ch === '#') {
      hasComment = true
      i++
      while (i < len && src[i] !== '\n') i++
      continue
    }

    // Block comment /* ... */ (with MySQL /*! conditional comment unwrapping and PG nesting)
    if (ch === '/' && next === '*') {
      hasComment = true
      if (engine === 'mysql' && src[i + 2] === '!') {
        // Skip `/*!` and optional 5-6 digit version prefix; keep inner SQL executable!
        i += 3
        while (i < len && /[0-9]/.test(src[i])) i++
        inMysqlConditional = true
        continue
      }
      i += 2
      let depth = 1
      while (i < len && depth > 0) {
        if (engine === 'postgres' && src[i] === '/' && src[i + 1] === '*') {
          depth++
          i += 2
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth--
          i += 2
        } else {
          i++
        }
      }
      continue
    }

    // PostgreSQL dollar-quoted string: $$...$$ or $tag$...$tag$
    if (engine === 'postgres' && ch === '$') {
      const m = src.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/)
      if (m) {
        const tag = m[0]
        const start = i
        i += tag.length
        const endIdx = src.indexOf(tag, i)
        if (endIdx === -1) {
          i = len
        } else {
          i = endIdx + tag.length
        }
        tokens.push({ type: 'string', value: src.slice(start, i), upper: '', start, end: i })
        continue
      }
    }

    // Single-quoted string literal
    if (ch === "'") {
      const start = i
      i++
      while (i < len) {
        if (engine === 'mysql' && src[i] === '\\' && i + 1 < len) {
          i += 2
          continue
        }
        if (src[i] === "'") {
          if (src[i + 1] === "'") {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      tokens.push({ type: 'string', value: src.slice(start, i), upper: '', start, end: i })
      continue
    }

    // Double-quoted identifier (or string in MySQL non-ANSI, treated as ident/literal safely)
    if (ch === '"') {
      const start = i
      i++
      while (i < len) {
        if (engine === 'mysql' && src[i] === '\\' && i + 1 < len) {
          i += 2
          continue
        }
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      const raw = src.slice(start, i)
      tokens.push({ type: 'ident', value: raw, upper: raw.slice(1, -1).toUpperCase(), start, end: i })
      continue
    }

    // Backtick identifier (MySQL / SQLite)
    if ((engine === 'mysql' || engine === 'sqlite') && ch === '`') {
      const start = i
      i++
      while (i < len) {
        if (src[i] === '`') {
          if (src[i + 1] === '`') {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      const raw = src.slice(start, i)
      tokens.push({ type: 'ident', value: raw, upper: raw.slice(1, -1).toUpperCase(), start, end: i })
      continue
    }

    // Bracket identifier (MSSQL / SQLite)
    if ((engine === 'mssql' || engine === 'sqlite') && ch === '[') {
      const start = i
      i++
      while (i < len) {
        if (src[i] === ']') {
          if (src[i + 1] === ']') {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      const raw = src.slice(start, i)
      tokens.push({ type: 'ident', value: raw, upper: raw.slice(1, -1).toUpperCase(), start, end: i })
      continue
    }

    // Punctuation
    if (ch === ';') {
      tokens.push({ type: 'semicolon', value: ';', upper: ';', start: i, end: i + 1 })
      i++
      continue
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', value: '(', upper: '(', start: i, end: i + 1 })
      i++
      continue
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ')', upper: ')', start: i, end: i + 1 })
      i++
      continue
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', value: ',', upper: ',', start: i, end: i + 1 })
      i++
      continue
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      const start = i
      while (i < len && /[0-9._eE+-]/.test(src[i])) {
        if ((src[i] === '+' || src[i] === '-') && !/[eE]/.test(src[i - 1] || '')) break
        i++
      }
      const val = src.slice(start, i)
      tokens.push({ type: 'number', value: val, upper: val.toUpperCase(), start, end: i })
      continue
    }

    // Words / keywords / identifiers
    if (isIdentStart(ch)) {
      const start = i
      i++
      while (i < len && isIdentPart(src[i])) i++
      const val = src.slice(start, i)
      tokens.push({ type: 'word', value: val, upper: val.toUpperCase(), start, end: i })
      continue
    }

    // Multi-char operators or single symbol
    const start = i
    const two = src.slice(i, i + 3)
    if (two === '#>>' || two === '<=>') {
      i += 3
    } else if (['!=', '<>', '<=', '>=', '::', '||', '->', '->>', '#>', '@>', '<@'].includes(src.slice(i, i + 2))) {
      i += 2
    } else {
      i++
    }
    const sym = src.slice(start, i)
    tokens.push({ type: 'symbol', value: sym, upper: sym, start, end: i })
  }

  return { tokens, hasComment }
}

export function splitSqlStatements(sql, engine = 'postgres') {
  const src = String(sql || '')
  const { tokens } = tokenizeSql(src, engine)
  const statements = []
  let buf = []
  let segStart = 0

  const flush = (endPos) => {
    if (!buf.length) return
    const firstStart = buf[0].start
    const lastEnd = buf[buf.length - 1].end
    const text = src.slice(firstStart, Math.max(lastEnd, endPos)).trim().replace(/;+\s*$/, '').trim()
    if (text) {
      statements.push({
        sql: text,
        start: firstStart,
        end: lastEnd,
        segStart,
        segEnd: endPos,
        tokens: buf,
      })
    }
    buf = []
  }

  for (const tok of tokens) {
    if (tok.type === 'semicolon') {
      flush(tok.start)
      segStart = tok.end
    } else {
      buf.push(tok)
    }
  }
  flush(src.length)
  return statements
}

export function statementAtOffset(sql, offset, engine = 'postgres') {
  const stmts = splitSqlStatements(sql, engine)
  if (!stmts.length) return null
  const pos = Math.max(0, Number(offset) || 0)
  for (const s of stmts) {
    if (pos >= s.segStart && pos <= s.segEnd) return s
  }
  return stmts[stmts.length - 1]
}

function findDangerousFunctionCalls(tokens) {
  const hits = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    const next = tokens[i + 1]
    if ((t.type === 'word' || t.type === 'ident') && DANGEROUS_FUNCTIONS.has(t.upper)) {
      if (next?.type === 'lparen' || t.upper.startsWith('XP_') || t.upper.startsWith('SP_')) {
        hits.push(t.value)
      }
    }
  }
  return hits
}

function scanSelectSafety(tokens, startIdx, engine) {
  const reasons = []
  let depth = 0
  let inSelectList = true
  for (let i = startIdx; i < tokens.length; i++) {
    const t = tokens[i]
    const next = tokens[i + 1]
    const next2 = tokens[i + 2]
    if (t.type === 'lparen') {
      depth++
      continue
    }
    if (t.type === 'rparen') {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (t.type !== 'word') continue

    // Check side-effect keywords anywhere in statement (e.g. T-SQL newline-separated DROP/EXEC or modifying subquery)
    if (WRITE_OR_SIDE_EFFECT_KEYWORDS.has(t.upper)) {
      // Allow `SET` only inside nothing in pure SELECT (not valid in SELECT anyway)
      // Allow `REPLACE(` string function call!
      if (t.upper === 'REPLACE' && next?.type === 'lparen') continue
      // Allow `COMMENT` / `START` / `USE` / `LOCK` / `RESET` / `LOAD` as column/table aliases after AS or dot
      const prev = tokens[i - 1]
      if (prev && (prev.value === '.' || (prev.type === 'word' && prev.upper === 'AS'))) continue
      // Allow `ROWS BETWEEN ...` or `INTERVAL` etc.
      if (t.upper === 'START' && prev?.type === 'word' && prev.upper === 'WITH') continue
      reasons.push(`包含非只读关键字 ${t.upper}`)
    }

    if (depth === 0) {
      if (t.upper === 'FROM') inSelectList = false
      // SELECT ... INTO OUTFILE / INTO DUMPFILE / INTO <new_table>
      if (t.upper === 'INTO') {
        if (next?.type === 'word' && (next.upper === 'OUTFILE' || next.upper === 'DUMPFILE')) {
          reasons.push(`包含文件写出子句 INTO ${next.upper}`)
        } else if (inSelectList) {
          reasons.push('包含 SELECT INTO 建表/写表子句')
        }
      }
      // Locking read clauses: FOR UPDATE / FOR SHARE / FOR NO KEY UPDATE / FOR KEY SHARE / LOCK IN SHARE MODE
      if (t.upper === 'FOR' && next?.type === 'word') {
        if (
          next.upper === 'UPDATE' ||
          next.upper === 'SHARE' ||
          (next.upper === 'NO' && next2?.upper === 'KEY') ||
          (next.upper === 'KEY' && next2?.upper === 'SHARE')
        ) {
          reasons.push('包含行级加锁子句 (FOR UPDATE / FOR SHARE)')
        }
      }
    }
  }
  const fnHits = findDangerousFunctionCalls(tokens.slice(startIdx))
  if (fnHits.length) reasons.push(`调用高危系统函数: ${fnHits.join(', ')}`)
  return reasons
}

function hasTopLevelWhere(tokens, startIdx) {
  let depth = 0
  for (let i = startIdx; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type === 'lparen') depth++
    else if (t.type === 'rparen') depth = Math.max(0, depth - 1)
    else if (depth === 0 && t.type === 'word' && t.upper === 'WHERE') {
      // Ensure there is at least one predicate token after WHERE
      return i + 1 < tokens.length
    }
  }
  return false
}

function analyzeSingleStatement(tokens, sql, engine) {
  if (!tokens.length) return { level: 'READ', kind: 'EMPTY', reasons: [], sql }
  const first = tokens[0]
  const word0 = first.type === 'word' ? first.upper : ''

  // Detect MySQL client DELIMITER directive explicitly
  if (word0 === 'DELIMITER') {
    return {
      level: 'WRITE_RISKY',
      kind: 'DELIMITER',
      reasons: ['V1 暂不支持 MySQL 客户端 DELIMITER 元命令，请直接运行单条标准 SQL。'],
      sql,
    }
  }

  // 1. Pure SELECT allowlist
  if (word0 === 'SELECT') {
    const reasons = scanSelectSafety(tokens, 1, engine)
    if (!reasons.length) return { level: 'READ', kind: 'SELECT', reasons: [], sql }
    return { level: 'WRITE_RISKY', kind: 'SELECT_UNSAFE', reasons, sql }
  }

  // 2. WITH (CTE) allowlist: all CTE bodies + outer query must be strictly read-only SELECT/VALUES
  if (word0 === 'WITH') {
    const reasons = []
    let depth = 0
    let outerVerb = null
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i]
      const next = tokens[i + 1]
      const prev = tokens[i - 1]
      if (t.type === 'lparen') {
        depth++
        continue
      }
      if (t.type === 'rparen') {
        depth = Math.max(0, depth - 1)
        continue
      }
      if (t.type !== 'word') continue
      if (t.upper === 'REPLACE' && next?.type === 'lparen') continue
      if (prev && (prev.value === '.' || (prev.type === 'word' && prev.upper === 'AS'))) continue

      if (WRITE_OR_SIDE_EFFECT_KEYWORDS.has(t.upper)) {
        reasons.push(`CTE 中包含写/副作用关键字 ${t.upper}`)
      }
      if (depth === 0 && ['SELECT', 'VALUES', 'INSERT', 'UPDATE', 'DELETE', 'MERGE'].includes(t.upper)) {
        if (!outerVerb) outerVerb = t.upper
      }
    }
    const selectIssues = scanSelectSafety(tokens, 1, engine)
    for (const r of selectIssues) if (!reasons.includes(r)) reasons.push(r)
    if (outerVerb !== 'SELECT' && outerVerb !== 'VALUES') {
      reasons.push(`CTE 外层语句非纯查询 (${outerVerb || 'UNKNOWN'})`)
    }
    if (!reasons.length) return { level: 'READ', kind: 'WITH_SELECT', reasons: [], sql }
    return { level: 'WRITE_RISKY', kind: 'WITH_UNSAFE', reasons, sql }
  }

  // 3. SHOW / DESCRIBE / DESC / VALUES / TABLE (PG read shorthand)
  if (word0 === 'SHOW' || word0 === 'DESCRIBE' || word0 === 'DESC' || word0 === 'VALUES' || word0 === 'TABLE') {
    const hasMutating = tokens.slice(1).some((t, idx) => {
      if (t.type !== 'word') return false
      const prev = tokens[idx]
      if (prev && (prev.value === '.' || (prev.type === 'word' && prev.upper === 'AS'))) return false
      return WRITE_OR_SIDE_EFFECT_KEYWORDS.has(t.upper)
    })
    const fnHits = findDangerousFunctionCalls(tokens)
    if (!hasMutating && !fnHits.length) {
      return { level: 'READ', kind: word0, reasons: [], sql }
    }
    return {
      level: 'WRITE_RISKY',
      kind: word0 + '_UNSAFE',
      reasons: ['包含非只读子句或高危函数'],
      sql,
    }
  }

  // 4. EXPLAIN allowlist (MUST NOT contain ANALYZE anywhere, and inner statement must be READ)
  if (word0 === 'EXPLAIN') {
    const hasAnalyze = tokens.slice(1).some((t) => t.type === 'word' && t.upper === 'ANALYZE')
    if (hasAnalyze) {
      return {
        level: 'WRITE_RISKY',
        kind: 'EXPLAIN_ANALYZE',
        reasons: ['EXPLAIN ANALYZE 会实际执行语句，请使用专用「执行计划」按钮或确认执行'],
        sql,
      }
    }
    // Find inner statement start (skip EXPLAIN [QUERY PLAN] [(options...)] [FORMAT=JSON])
    let idx = 1
    let depth = 0
    while (idx < tokens.length) {
      const t = tokens[idx]
      if (t.type === 'lparen') {
        depth++
        idx++
        continue
      }
      if (t.type === 'rparen') {
        depth = Math.max(0, depth - 1)
        idx++
        continue
      }
      if (
        depth === 0 &&
        t.type === 'word' &&
        ['SELECT', 'WITH', 'VALUES', 'TABLE', 'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'CREATE', 'DROP', 'ALTER'].includes(
          t.upper,
        )
      ) {
        break
      }
      idx++
    }
    if (idx < tokens.length) {
      const inner = analyzeSingleStatement(tokens.slice(idx), sql, engine)
      if (inner.level === 'READ') return { level: 'READ', kind: 'EXPLAIN', reasons: [], sql }
      return {
        level: 'WRITE_RISKY',
        kind: 'EXPLAIN_UNSAFE',
        reasons: [`EXPLAIN 内层包含非只读语句: ${inner.reasons.join('；') || inner.kind}`],
        sql,
      }
    }
    return { level: 'WRITE_RISKY', kind: 'EXPLAIN_UNKNOWN', reasons: ['无法确认 EXPLAIN 目标语句'], sql }
  }

  // 5. SQLite read-only PRAGMA allowlist (NO assignment `=`, strictly whitelisted pragma name)
  if (engine === 'sqlite' && word0 === 'PRAGMA') {
    const hasAssign = tokens.some((t) => t.value === '=')
    // Support PRAGMA name or PRAGMA schema.name or PRAGMA name('tbl')
    let pIdx = 1
    if (tokens[2]?.value === '.') pIdx = 3
    const pName = tokens[pIdx]?.upper || ''
    if (!hasAssign && READ_ONLY_SQLITE_PRAGMAS.has(pName)) {
      return { level: 'READ', kind: 'PRAGMA_READ', reasons: [], sql }
    }
    return {
      level: 'WRITE_RISKY',
      kind: 'PRAGMA_WRITE',
      reasons: [`非白名单或赋值型 PRAGMA (${pName || 'unknown'})`],
      sql,
    }
  }

  // 6. Controlled single-statement WRITE_SAFE: INSERT / UPDATE with WHERE / DELETE with WHERE
  if (word0 === 'INSERT') {
    const hasRiskyNested = tokens.slice(1).some((t) => t.type === 'word' && ['DROP', 'TRUNCATE', 'ALTER', 'ATTACH', 'EXEC', 'EXECUTE', 'DO', 'COPY'].includes(t.upper))
    if (!hasRiskyNested) {
      return { level: 'WRITE_SAFE', kind: 'INSERT', reasons: ['写入数据 (INSERT)'], sql }
    }
  }
  if (word0 === 'UPDATE') {
    if (hasTopLevelWhere(tokens, 1)) {
      return { level: 'WRITE_SAFE', kind: 'UPDATE', reasons: ['更新数据 (UPDATE ... WHERE)'], sql }
    }
    return { level: 'WRITE_RISKY', kind: 'UPDATE_NO_WHERE', reasons: ['高危：UPDATE 缺少 WHERE 条件，将影响整张表！'], sql }
  }
  if (word0 === 'DELETE') {
    if (hasTopLevelWhere(tokens, 1)) {
      return { level: 'WRITE_SAFE', kind: 'DELETE', reasons: ['删除数据 (DELETE ... WHERE)'], sql }
    }
    return { level: 'WRITE_RISKY', kind: 'DELETE_NO_WHERE', reasons: ['高危：DELETE 缺少 WHERE 条件，将清空整张表！'], sql }
  }

  // 7. Default-Deny: EVERYTHING else is WRITE_RISKY!
  const reasonMap = {
    DROP: '高危 DDL：DROP 将永久删除数据库对象',
    TRUNCATE: '高危操作：TRUNCATE 将清空整表数据',
    ALTER: '结构变更 DDL：ALTER 将修改数据库结构',
    CREATE: '结构变更 DDL：CREATE 将创建数据库对象',
    DO: '高危匿名代码块 (DO)，可执行任意副作用',
    COPY: '高危 COPY 操作（可能读写服务端文件或执行程序）',
    ATTACH: '高危 SQLite ATTACH DATABASE 操作',
    VACUUM: '数据库维护/导出命令 (VACUUM)',
    EXEC: '存储过程/动态执行 (EXEC)',
    EXECUTE: '存储过程/动态执行 (EXECUTE)',
    CALL: '存储过程调用 (CALL)',
    GRANT: '权限变更 (GRANT)',
    REVOKE: '权限变更 (REVOKE)',
  }
  return {
    level: 'WRITE_RISKY',
    kind: word0 || 'UNKNOWN',
    reasons: [reasonMap[word0] || `未命中只读白名单的操作 (${word0 || 'UNKNOWN'})`],
    sql,
  }
}

export function analyzeSqlRisk(sql, engine = 'postgres') {
  const stmts = splitSqlStatements(sql, engine)
  if (!stmts.length) {
    return { level: 'READ', statementCount: 0, statements: [], reasons: [] }
  }
  const analyzed = stmts.map((s) => analyzeSingleStatement(s.tokens, s.sql, engine))
  let level = 'READ'
  const reasons = []
  for (const a of analyzed) {
    if (a.level === 'WRITE_RISKY') level = 'WRITE_RISKY'
    else if (a.level === 'WRITE_SAFE' && level === 'READ') level = 'WRITE_SAFE'
    for (const r of a.reasons) if (!reasons.includes(r)) reasons.push(r)
  }
  // Multi-statement batch containing any write is escalated to WRITE_RISKY
  if (analyzed.length > 1 && level !== 'READ') {
    level = 'WRITE_RISKY'
    if (!reasons.some((r) => r.includes('多条语句'))) {
      reasons.push(`批次包含 ${analyzed.length} 条语句且含写操作`)
    }
  }
  return {
    level,
    statementCount: analyzed.length,
    statements: analyzed,
    reasons,
  }
}

/**
 * Lexer-level validator for table grid custom WHERE expressions.
 * Rejects semicolons, comments, unbalanced parens, set operations, and any non-predicate clauses.
 */
export function validateCustomWhere(expr, engine = 'postgres') {
  const text = String(expr || '').trim()
  if (!text) return { ok: true, text: '' }
  if (text.length > 1500) return { ok: false, error: '自定义 WHERE 表达式最长 1500 字符。' }
  const { tokens, hasComment } = tokenizeSql(text, engine)
  if (hasComment) return { ok: false, error: '自定义 WHERE 中禁止包含 SQL 注释。' }
  if (!tokens.length) return { ok: true, text: '' }

  const forbidden = new Set([
    'UNION',
    'INTERSECT',
    'EXCEPT',
    'INTO',
    'FOR',
    'LOCK',
    'LIMIT',
    'OFFSET',
    'FETCH',
    'ORDER',
    'GROUP',
    'HAVING',
    ...WRITE_OR_SIDE_EFFECT_KEYWORDS,
  ])

  let depth = 0
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type === 'semicolon') return { ok: false, error: '自定义 WHERE 中禁止包含分号或多语句。' }
    if (t.type === 'lparen') depth++
    else if (t.type === 'rparen') {
      depth--
      if (depth < 0) return { ok: false, error: '自定义 WHERE 括号不匹配。' }
    } else if (t.type === 'word') {
      if (t.upper === 'REPLACE' && tokens[i + 1]?.type === 'lparen') continue
      if (depth === 0 && forbidden.has(t.upper)) {
        return { ok: false, error: `自定义 WHERE 禁止使用关键字 ${t.upper}。` }
      }
      if (WRITE_OR_SIDE_EFFECT_KEYWORDS.has(t.upper) && !(t.upper === 'REPLACE' && tokens[i + 1]?.type === 'lparen')) {
        return { ok: false, error: `自定义 WHERE 禁止使用写操作关键字 ${t.upper}。` }
      }
    }
  }
  if (depth !== 0) return { ok: false, error: '自定义 WHERE 括号未闭合。' }
  const fnHits = findDangerousFunctionCalls(tokens)
  if (fnHits.length) return { ok: false, error: `自定义 WHERE 禁止调用高危函数: ${fnHits.join(', ')}` }
  return { ok: true, text }
}
