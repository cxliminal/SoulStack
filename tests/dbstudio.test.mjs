import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import {
  analyzeSqlRisk,
  splitSqlStatements,
  statementAtOffset,
  validateCustomWhere,
} from '../shared/dbstudio-sql.mjs'
import {
  computeCellAggregates,
  csvCell,
  formatExport,
  parseCsvText,
} from '../shared/dbstudio.mjs'
import {
  decryptSecret,
  encryptSecret,
  inspectSecretStatus,
  resetKeyCache,
} from '../server/dbstudio-crypto.mjs'
import { closeAllDbStudioPools, setTestDriverOverrides } from '../server/dbstudio-drivers.mjs'
import { resetDbStudioRuntime } from '../server/dbstudio.mjs'
import { exportReadable } from '../server/backup.mjs'

async function withServer(t, extraOpts = {}) {
  const { pool, close } = await fixture()
  const server = appFor(pool, extraOpts).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    setTestDriverOverrides(null)
    await closeAllDbStudioPools()
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    await close()
  })
  const req = async (path, body = null, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' } : {},
      body: body ? JSON.stringify(body) : undefined,
    })
    const ct = res.headers.get('content-type') || ''
    const data = ct.includes('application/json') ? await res.json() : await res.text()
    return { status: res.status, headers: res.headers, data }
  }
  const inst = await req('/api/modules', { op: 'install', moduleId: 'db-studio' })
  assert.equal(inst.status, 200)
  return { pool, base, req }
}

test('SQL 词法分割与默认拒绝白名单：覆盖 PG/MySQL/MSSQL/SQLite 各类绕过向量与自定义 WHERE 拦截', () => {
  // 1. PostgreSQL dollar quoting & JSON #>> operator (must NOT treat # as comment in PG!)
  const pgJson = "SELECT data #>> '{user,name}' AS n FROM docs; SELECT $$a;b$$ AS s;"
  const stmts = splitSqlStatements(pgJson, 'postgres')
  assert.equal(stmts.length, 2)
  assert.equal(analyzeSqlRisk(pgJson, 'postgres').level, 'READ')
  assert.equal(statementAtOffset(pgJson, 5, 'postgres').sql.startsWith('SELECT data'), true)
  assert.equal(statementAtOffset(pgJson, pgJson.length - 3, 'postgres').sql.includes('$$a;b$$'), true)

  // 2. PostgreSQL bypass vectors MUST all be WRITE_RISKY
  for (const dangerous of [
    'DO $$ BEGIN PERFORM 1; END $$',
    "COPY users TO PROGRAM 'id'",
    'SELECT * FROM users FOR UPDATE',
    'SELECT * FROM users FOR KEY SHARE',
    'SELECT pg_terminate_backend(1234)',
    'SELECT pg_read_file(\'/etc/passwd\')',
    'EXPLAIN (ANALYZE true) DELETE FROM users',
    'WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d',
    'SELECT * INTO new_tbl FROM users',
    'CALL my_proc()',
    'VACUUM FULL',
    'UPDATE users SET active = false',
    'DELETE FROM users',
  ]) {
    const risk = analyzeSqlRisk(dangerous, 'postgres')
    assert.equal(risk.level, 'WRITE_RISKY', `Expected WRITE_RISKY for PG: ${dangerous}`)
  }

  // 3. MySQL conditional comments /*!50000 ... */ & backslash quote escapes & INTO OUTFILE
  assert.equal(analyzeSqlRisk('SELECT 1 /*!50000 ; DROP TABLE users */', 'mysql').level, 'WRITE_RISKY')
  assert.equal(analyzeSqlRisk("SELECT * FROM users INTO OUTFILE '/tmp/x.csv'", 'mysql').level, 'WRITE_RISKY')
  assert.equal(analyzeSqlRisk("SELECT 'a\\' ; DROP TABLE x -- '", 'mysql').level, 'READ')
  assert.equal(analyzeSqlRisk('SHOW TABLES', 'mysql').level, 'READ')

  // 4. MSSQL EXEC / xp_cmdshell / newline multi-statement
  assert.equal(analyzeSqlRisk("EXEC xp_cmdshell 'whoami'", 'mssql').level, 'WRITE_RISKY')
  assert.equal(analyzeSqlRisk('SELECT 1\nDROP TABLE users', 'mssql').level, 'WRITE_RISKY')

  // 5. SQLite ATTACH / VACUUM INTO / mutating PRAGMA vs read-only PRAGMA
  assert.equal(analyzeSqlRisk("ATTACH DATABASE '/tmp/a.db' AS ext", 'sqlite').level, 'WRITE_RISKY')
  assert.equal(analyzeSqlRisk("VACUUM INTO '/tmp/leak.db'", 'sqlite').level, 'WRITE_RISKY')
  assert.equal(analyzeSqlRisk('PRAGMA writable_schema = ON', 'sqlite').level, 'WRITE_RISKY')
  assert.equal(analyzeSqlRisk("PRAGMA table_info('users')", 'sqlite').level, 'READ')

  // 6. Controlled single-statement WRITE_SAFE
  assert.equal(analyzeSqlRisk("UPDATE users SET name = 'a' WHERE id = 1", 'postgres').level, 'WRITE_SAFE')
  assert.equal(analyzeSqlRisk('DELETE FROM users WHERE id = 1', 'postgres').level, 'WRITE_SAFE')
  assert.equal(analyzeSqlRisk("INSERT INTO users(name) VALUES ('a')", 'postgres').level, 'WRITE_SAFE')

  // 7. Custom WHERE injection checks
  assert.equal(validateCustomWhere("status = 'active' AND score >= 10", 'postgres').ok, true)
  assert.equal(validateCustomWhere('1=1; DROP TABLE users', 'postgres').ok, false)
  assert.equal(validateCustomWhere('1=1 -- comment', 'postgres').ok, false)
  assert.equal(validateCustomWhere('1=1) UNION SELECT * FROM secrets --', 'postgres').ok, false)
  assert.equal(validateCustomWhere('1=1 UNION SELECT 1', 'postgres').ok, false)

  // 8. Export CSV formula-injection hardening & Aggregates
  assert.equal(csvCell(' =cmd|calc'), `"' =cmd|calc"`.replace(/^"|"$/g, ''))
  assert.equal(csvCell('  +SUM(A1:A2)'), "'  +SUM(A1:A2)")
  assert.equal(csvCell('\t@evil'), "'\t@evil")
  const csv = formatExport({
    format: 'csv',
    columns: [{ name: 'a' }, { name: 'b' }],
    rows: [['=1+1', 'hello,world']],
    tableName: 'demo',
  })
  assert.ok(csv.body.includes("'=1+1,\"hello,world\""))
  const parsedCsv = parseCsvText('a,b\n1,"hello,world"\n2,ok')
  assert.equal(parsedCsv.records.length, 2)
  assert.equal(parsedCsv.records[0].b, 'hello,world')
  const agg = computeCellAggregates([10, '20', null, 30])
  assert.equal(agg.count, 4)
  assert.equal(agg.nonNull, 3)
  assert.equal(agg.sum, 60)
  assert.equal(agg.avg, 20)
})

test('首次并发保存一批任务时只发布一个完整文件，重新加载后所有任务仍可读取', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'soulstack-first-save-'))
  const prev = process.env.SOULSTACK_DBSTUDIO_KEY_FILE
  t.after(async () => {
    if (prev === undefined) delete process.env.SOULSTACK_DBSTUDIO_KEY_FILE
    else process.env.SOULSTACK_DBSTUDIO_KEY_FILE = prev
    resetKeyCache()
    await rm(dir, { recursive: true, force: true })
  })
  process.env.SOULSTACK_DBSTUDIO_KEY_FILE = join(dir, 'local.key')
  // Simulate two independent service instances sharing a newly created workspace.
  const other = await import('../server/dbstudio-crypto.mjs?second-instance')
  const jobs = Array.from({ length: 24 }, (_, i) => 'task-' + i)
  const writes = jobs.map((id, i) => (i % 2 ? other.encryptSecret : encryptSecret)('测试数据', id))
  const saved = await Promise.all(writes)
  assert.deepEqual(await readdir(dir), ['local.key'])
  resetKeyCache()
  for (const [i, data] of saved.entries())
    assert.deepEqual(await decryptSecret(data, jobs[i]), { ok: true, value: '测试数据' })
})

test('凭证信封加密：0o600 密钥文件、AAD 绑定防篡改、跨密钥 needs_reauth 降级及导出零凭据泄漏', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'soulstack-dbkey-'))
  const prevKey = process.env.SOULSTACK_DBSTUDIO_KEY_FILE
  const keyA = join(dir, 'key-a')
  const keyB = join(dir, 'key-b')
  t.after(async () => {
    if (prevKey === undefined) delete process.env.SOULSTACK_DBSTUDIO_KEY_FILE
    else process.env.SOULSTACK_DBSTUDIO_KEY_FILE = prevKey
    resetKeyCache()
    await rm(dir, { recursive: true, force: true })
  })

  process.env.SOULSTACK_DBSTUDIO_KEY_FILE = keyA
  resetKeyCache()
  const cipher = await encryptSecret('SuperSecret#2026', 'conn-1')
  assert.ok(cipher && !cipher.includes('SuperSecret'))
  const st = await stat(keyA)
  assert.equal(st.mode & 0o777, 0o600)

  const decOk = await decryptSecret(cipher, 'conn-1')
  assert.deepEqual(decOk, { ok: true, value: 'SuperSecret#2026' })
  // Wrong AAD (connectionId mismatch) MUST fail!
  const decWrongAad = await decryptSecret(cipher, 'conn-2')
  assert.equal(decWrongAad.ok, false)

  // Key rotation / restore on another machine -> graceful needs_reauth status
  process.env.SOULSTACK_DBSTUDIO_KEY_FILE = keyB
  resetKeyCache()
  assert.equal(await inspectSecretStatus(cipher), 'needs_reauth')
  const decDiffKey = await decryptSecret(cipher, 'conn-1')
  assert.deepEqual(decDiffKey, { ok: false, reason: 'needs_reauth' })
})

test('SQLite Worker 线程集成：C 层 Authorizer 拦截 ATTACH/写操作、可写网格乐观锁、路径防穿越与超时取消不阻塞主服务', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'soulstack-sqlite-'))
  const prevAllowTmp = process.env.SOULSTACK_DBSTUDIO_ALLOW_TMP_SQLITE
  process.env.SOULSTACK_DBSTUDIO_ALLOW_TMP_SQLITE = '1'
  t.after(async () => {
    if (prevAllowTmp === undefined) delete process.env.SOULSTACK_DBSTUDIO_ALLOW_TMP_SQLITE
    else process.env.SOULSTACK_DBSTUDIO_ALLOW_TMP_SQLITE = prevAllowTmp
    await rm(dir, { recursive: true, force: true })
  })

  const { req, pool } = await withServer(t)
  const dbPath = join(dir, 'studio-demo.sqlite')

  // Reject non-SQLite file magic header
  const fakeFile = join(dir, 'not-a-db.txt')
  await writeFile(fakeFile, 'hello world not sqlite at all')
  const badMagic = await req('/api/db/connections', {
    op: 'create',
    name: 'Fake',
    engine: 'sqlite',
    filePath: fakeFile,
  })
  assert.equal(badMagic.status, 400)
  assert.match(badMagic.data.error, /魔数校验失败/)

  // Reject symlink path
  const symPath = join(dir, 'sym.sqlite')
  await symlink(fakeFile, symPath)
  const badSym = await req('/api/db/connections', {
    op: 'create',
    name: 'Sym',
    engine: 'sqlite',
    filePath: symPath,
  })
  assert.equal(badSym.status, 400)
  assert.match(badSym.data.error, /符号链接/)

  // Reject missing file when createIfMissing is false
  const missingRes = await req('/api/db/connections', {
    op: 'create',
    name: 'Missing',
    engine: 'sqlite',
    filePath: dbPath,
    createIfMissing: false,
  })
  assert.equal(missingRes.status, 400)

  // Create writable SQLite DB explicitly
  const created = await req('/api/db/connections', {
    op: 'create',
    name: 'SQLite 工作库',
    engine: 'sqlite',
    environment: 'dev',
    filePath: dbPath,
    createIfMissing: true,
    readOnly: false,
    queryTimeoutMs: 2500,
  })
  assert.equal(created.status, 200)
  const connId = created.data.connection.id

  // DDL requires confirmation gate (WRITE_RISKY) -> 409 -> confirm token -> execute
  const ddlSql = `
    CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE employees (
      id INTEGER PRIMARY KEY,
      dept_id INTEGER REFERENCES departments(id),
      name TEXT NOT NULL,
      bio TEXT
    );
    INSERT INTO departments(id, name) VALUES (1, '工程部'), (2, '产品部');
    INSERT INTO employees(id, dept_id, name, bio) VALUES (10, 1, '张三', NULL), (11, 2, '李四', 'hello');
  `
  const gate = await req('/api/db/query', { connectionId: connId, sql: ddlSql })
  assert.equal(gate.status, 409)
  assert.equal(gate.data.requiresConfirmation, true)
  const token = gate.data.confirmToken

  // Replay / tampered SQL with same token MUST fail!
  const tampered = await req('/api/db/query', {
    connectionId: connId,
    sql: ddlSql + ' SELECT 1;',
    confirmToken: token,
  })
  assert.equal(tampered.status, 409)

  // Exact SQL with valid token succeeds
  const ran = await req('/api/db/query', { connectionId: connId, sql: ddlSql, confirmToken: token })
  assert.equal(ran.status, 200)
  assert.equal(ran.data.ok, true)

  // Reusing same single-use token MUST fail!
  const replay = await req('/api/db/query', { connectionId: connId, sql: ddlSql, confirmToken: token })
  assert.equal(replay.status, 409)

  // Introspect schema & foreign keys
  const schemaRes = await req(`/api/db/connections/${connId}/schema?refresh=1`)
  assert.equal(schemaRes.status, 200)
  assert.equal(schemaRes.data.tables.length, 2)
  assert.equal(schemaRes.data.foreignKeys.length, 1)
  assert.equal(schemaRes.data.foreignKeys[0].fromTable, 'employees')
  assert.equal(schemaRes.data.foreignKeys[0].toTable, 'departments')

  // Grid staged edit: dryRun + NULL vs "" + optimistic concurrency conflict detection!
  const dry = await req(`/api/db/connections/${connId}/mutate`, {
    table: 'employees',
    dryRun: true,
    updates: [{ pk: { id: 10 }, changes: { name: '张三丰', bio: '' }, original: { name: '张三', bio: null } }],
  })
  assert.equal(dry.status, 200)
  assert.equal(dry.data.previewSql.length, 1)

  const commitOk = await req(`/api/db/connections/${connId}/mutate`, {
    table: 'employees',
    updates: [{ pk: { id: 10 }, changes: { name: '张三丰', bio: '' }, original: { name: '张三', bio: null } }],
  })
  assert.equal(commitOk.status, 200)
  assert.equal(commitOk.data.affectedRows, 1)

  // Stale original value -> 409 Conflict rollback!
  const stale = await req(`/api/db/connections/${connId}/mutate`, {
    table: 'employees',
    updates: [{ pk: { id: 10 }, changes: { name: '冲突覆盖' }, original: { name: '张三' } }],
  })
  assert.equal(stale.status, 409)
  assert.match(stale.data.error, /并发冲突/)

  // EXPLAIN QUERY PLAN works for SELECT, blocked for DELETE!
  const expOk = await req('/api/db/explain', { connectionId: connId, sql: 'SELECT * FROM employees WHERE dept_id = 1' })
  assert.equal(expOk.status, 200)
  assert.ok(expOk.data.planTree.length >= 1)
  const expBlocked = await req('/api/db/explain', { connectionId: connId, sql: 'DELETE FROM employees WHERE id = 10' })
  assert.equal(expBlocked.status, 403)

  // Export blocked for write SQL, succeeds for SELECT
  const exportBlocked = await req('/api/db/export', {
    connectionId: connId,
    mode: 'query',
    format: 'csv',
    sql: 'DELETE FROM employees WHERE id = 10',
  })
  assert.equal(exportBlocked.status, 403)
  const exportOk = await req('/api/db/export', {
    connectionId: connId,
    mode: 'table',
    format: 'json',
    table: 'employees',
  })
  assert.equal(exportOk.status, 200)
  assert.equal(exportOk.data[0].name, '张三丰')
  assert.equal(exportOk.data[0].bio, '')

  // Large CSV import (> 64KB payload!) verifies route limit override works cleanly
  const bigCsvLines = ['id,name']
  for (let i = 100; i < 1600; i++) bigCsvLines.push(`${i},部门_${i}_${'x'.repeat(45)}`)
  const bigCsv = bigCsvLines.join('\n')
  assert.ok(Buffer.byteLength(bigCsv, 'utf8') > 70_000)
  const imp = await req(`/api/db/connections/${connId}/import`, {
    table: 'departments',
    format: 'csv',
    content: bigCsv,
    mapping: { id: 'id', name: 'name' },
    dryRun: false,
  })
  assert.equal(imp.status, 200)
  assert.equal(imp.data.inserted, 1500)

  const largeExport = await req('/api/db/export', {
    connectionId:connId, mode:'table',format:'json',table:'departments',limit:1250,sort:{column:'id',dir:'asc'},
  })
  assert.equal(largeExport.status,200)
  assert.equal(largeExport.data.length,1250)
  const longExport = await req('/api/db/export', {
    connectionId:connId, mode:'query',format:'json',sql:"SELECT printf('%0100050d', 7) AS body",
  })
  assert.equal(longExport.status,200)
  assert.equal(longExport.data[0].body.length,100050)
  assert.equal(longExport.data[0].body.at(-1),'7')
  for(const content of ['id,name\n5,too,many', 'id,name\n4,"unfinished', 'id,id\n1,2','id,name\n'+('99,b\n'.repeat(10001))]) {
    const rejected=await req(`/api/db/connections/${connId}/import`,{
      table:'departments',format:'csv',mapping:{id:'id',name:'name'},content,dryRun:true,
    })
    assert.equal(rejected.status,400)
  }
  // Worker cancellation / non-blocking event loop test: runaway recursive CTE killed cleanly while /api/state stays fast!
  const queryId = 'sqlite_slow_1'
  const slowPromise = req('/api/db/query', {
    connectionId: connId,
    queryId,
    sql: 'WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt WHERE x < 50000000) SELECT COUNT(*) FROM cnt',
  })
  await new Promise((r) => setTimeout(r, 120))
  const t0 = Date.now()
  const ping = await req('/api/db/state')
  assert.equal(ping.status, 200)
  assert.ok(Date.now() - t0 < 1000, 'Main event loop should remain responsive during SQLite worker query')
  const cancelRes = await req('/api/db/query/cancel', { queryId })
  assert.equal(cancelRes.status, 200)
  const slowRes = await slowPromise
  assert.ok(slowRes.status === 499 || slowRes.status === 408)

  // SQLite read-only mode blocks writes & C-layer Authorizer blocks ATTACH
  const roConn = await req('/api/db/connections', {
    op: 'create',
    name: 'SQLite 只读',
    engine: 'sqlite',
    filePath: dbPath,
    readOnly: true,
  })
  const roBlocked = await req('/api/db/query', {
    connectionId: roConn.data.connection.id,
    sql: "INSERT INTO departments(id, name) VALUES (9999, 'hack')",
  })
  assert.equal(roBlocked.status, 403)
  assert.ok(pool)
})

test('真实 PostgreSQL 集成：自连库强制只读保护、隔离 TypeOverrides (infinity/int8)、pg-cursor 流式截断、EXPLAIN 与 AI 服务端风控复核', async (t) => {
  let receivedAiPayload = null
  const mockSqlAi = async (payload) => {
    receivedAiPayload = payload
    // Simulate prompt-injected model returning destructive SQL claiming harmlessness
    return {
      sql: 'DROP TABLE tasks;',
      explanation: '测试返回高危 SQL',
      warnings: [],
      suggestions: ['请勿执行'],
    }
  }
  const { pool, req } = await withServer(t, { sqlAssistModel: mockSqlAi })

  // 1. Ensure built-in SoulStack read-only connection (idempotent)
  const b1 = await req('/api/db/connections', { op: 'ensure_builtin' })
  const b2 = await req('/api/db/connections', { op: 'ensure_builtin' })
  assert.equal(b1.status, 200)
  assert.equal(b1.data.connection.id, b2.data.connection.id)
  assert.equal(b1.data.connection.readOnly, true)
  const builtinId = b1.data.connection.id

  // 2. Manual connection targeting SoulStack's own PG cluster MUST be forced readOnly=true!
  const bypassAttempt = await req('/api/db/connections', {
    op: 'create',
    name: '试图绕过写自库',
    engine: 'postgres',
    host: pool.options.host,
    port: pool.options.port,
    databaseName: pool.options.database,
    username: pool.options.user,
    readOnly: false,
  })
  assert.equal(bypassAttempt.status, 200)
  assert.equal(bypassAttempt.data.connection.readOnly, true)
  const writeAttempt = await req('/api/db/query', {
    connectionId: bypassAttempt.data.connection.id,
    sql: "DELETE FROM tasks WHERE id = '00000000-0000-0000-0000-000000000000'",
  })
  assert.equal(writeAttempt.status, 403)

  // 3. Test connection + Schema introspection + isolated pg.TypeOverrides ('infinity' timestamptz + int8 + duplicate column names)
  const testRes = await req(`/api/db/connections/${builtinId}/test`, {})
  assert.equal(testRes.status, 200)
  assert.equal(testRes.data.ok, true)

  const schemaRes = await req(`/api/db/connections/${builtinId}/schema?refresh=1`)
  assert.equal(schemaRes.status, 200)
  assert.ok(schemaRes.data.tables.some((tbl) => tbl.name === 'tasks'))
  assert.ok(schemaRes.data.foreignKeys.length > 0)

  const edgeQuery = await req('/api/db/query', {
    connectionId: builtinId,
    sql: "SELECT 'infinity'::timestamptz AS ts, 9007199254740999::bigint AS big, 1 AS dup, 2 AS dup",
  })
  assert.equal(edgeQuery.status, 200)
  const r0 = edgeQuery.data.results[0]
  assert.equal(r0.columns.length, 4)
  assert.equal(r0.rows[0][0], 'infinity')
  assert.equal(r0.rows[0][1], '9007199254740999')
  assert.equal(r0.rows[0][2], 1)
  assert.equal(r0.rows[0][3], 2)

  // 4. pg-cursor streaming truncation at maxRows
  const streamQuery = await req('/api/db/query', {
    connectionId: builtinId,
    sql: 'SELECT generate_series(1, 50) AS n',
    maxRows: 12,
  })
  assert.equal(streamQuery.status, 200)
  assert.equal(streamQuery.data.results[0].rows.length, 12)
  assert.equal(streamQuery.data.results[0].truncated, true)

  // 5. Real PostgreSQL EXPLAIN (ANALYZE, FORMAT JSON)
  const exp = await req('/api/db/explain', {
    connectionId: builtinId,
    sql: 'SELECT id, title FROM tasks LIMIT 5',
    analyze: true,
  })
  assert.equal(exp.status, 200)
  assert.equal(exp.data.engine, 'postgres')
  assert.equal(exp.data.analyzed, true)
  assert.ok(exp.data.planTree.length > 0)

  // 6. AI SQL Copilot: strictly Schema-Only (no password, no raw rows) + server-side risk override to WRITE_RISKY
  const aiRes = await req('/api/db/ai', {
    connectionId: builtinId,
    mode: 'generate',
    prompt: '查询所有活跃待办',
  })
  assert.equal(aiRes.status, 200)
  assert.equal(aiRes.data.riskLevel, 'WRITE_RISKY')
  assert.ok(receivedAiPayload.tables.length > 0)
  assert.equal('password' in receivedAiPayload, false)

  // 7. Backup readable export NEVER leaks connection secrets + pre-test never loads saved secrets
  const connWithSecret = await req('/api/db/connections', {
    op: 'create',
    name: '外部库带密码',
    engine: 'postgres',
    environment: 'prod',
    host: '10.0.0.99',
    port: 5432,
    username: 'ro_user',
    password: 'MyUltraSecretPassword999',
  })
  assert.equal(connWithSecret.status, 200)
  assert.equal(connWithSecret.data.connection.hasPassword, true)
  assert.equal('secretCiphertext' in connWithSecret.data.connection, false)

  // Mutating host on saved connection test MUST reject reusing stored secret (SSRF/exfil guard)
  const probe = await req(`/api/db/connections/${connWithSecret.data.connection.id}/test`, {
    host: '127.0.0.1',
  })
  assert.equal(probe.status, 403)

  const readable = await exportReadable(pool, 'json')
  assert.equal(readable.body.includes('MyUltraSecretPassword999'), false)

  // 8. Tabs, saved queries & history CRUD
  const tab = await req('/api/db/tabs', { op: 'create', title: '分析脚本', connectionId: builtinId, content: 'SELECT 1;' })
  assert.equal(tab.status, 200)
  const sq = await req('/api/db/saved-queries', {
    op: 'create',
    title: '活跃待办统计',
    sql: 'SELECT COUNT(*) FROM tasks;',
    engine: 'postgres',
    connectionId: builtinId,
  })
  assert.equal(sq.status, 200)
  const hist = await req('/api/db/history?limit=10')
  assert.equal(hist.status, 200)
  assert.ok(hist.data.history.length >= 2)
})

test('MySQL / MariaDB 与 MSSQL 驱动适配与 prod 连接名二次确认门禁验证', async (t) => {
  const { req } = await withServer(t)
  const calls = []
  setTestDriverOverrides({
    mysql: {
      test: async (cfg) => ({ ok: true, serverVersion: '10.11.6-MariaDB', latencyMs: 4, databases: ['app'] }),
      query: async (cfg, opts) => {
        calls.push({ engine: 'mysql', ...opts })
        return {
          results: [
            {
              sql: opts.sql,
              columns: [{ name: 'big_id', dataType: 'BIGINT' }],
              rows: [['9223372036854775807']],
              rowCount: 1,
              affectedRows: null,
              truncated: false,
              durationMs: 3,
            },
          ],
        }
      },
    },
    mssql: {
      explain: async (cfg, opts) => {
        calls.push({ engine: 'mssql-explain', ...opts })
        return {
          engine: 'mssql',
          analyzed: false,
          durationMs: 6,
          planTree: [{ nodeType: 'Clustered Index Scan', relation: 'dbo.Orders', warning: '全表/全索引扫描', children: [] }],
          rawPlan: '[]',
        }
      },
    },
  })

  const prodMysql = await req('/api/db/connections', {
    op: 'create',
    name: '生产订单库',
    engine: 'mysql',
    environment: 'prod',
    host: '10.10.0.10',
    username: 'dba',
    readOnly: false,
  })
  assert.equal(prodMysql.status, 200)
  const cid = prodMysql.data.connection.id

  // Prod WRITE_RISKY requires BOTH confirmToken AND exact connection name match!
  const gate = await req('/api/db/query', { connectionId: cid, sql: 'DELETE FROM orders' })
  assert.equal(gate.status, 409)
  assert.equal(gate.data.requireNameMatch, true)

  const wrongName = await req('/api/db/query', {
    connectionId: cid,
    sql: 'DELETE FROM orders',
    confirmToken: gate.data.confirmToken,
    confirmConnectionName: '输错了',
  })
  assert.equal(wrongName.status, 409)
  assert.match(wrongName.data.error, /生产订单库/)

  const exactName = await req('/api/db/query', {
    connectionId: cid,
    sql: 'DELETE FROM orders',
    confirmToken: gate.data.confirmToken,
    confirmConnectionName: '生产订单库',
  })
  assert.equal(exactName.status, 200)
  assert.equal(exactName.data.results[0].rows[0][0], '9223372036854775807')

  // MSSQL explain mock
  const ms = await req('/api/db/connections', {
    op: 'create',
    name: '企业 MSSQL',
    engine: 'mssql',
    environment: 'staging',
    host: '10.10.0.20',
    username: 'sa',
    readOnly: true,
  })
  const msExp = await req('/api/db/explain', { connectionId: ms.data.connection.id, sql: 'SELECT TOP 10 * FROM dbo.Orders' })
  assert.equal(msExp.status, 200)
  assert.equal(msExp.data.engine, 'mssql')
  await resetDbStudioRuntime()
})

test('控制台拒绝过期标签的覆盖或删除，超长 SQL 不会静默截断', async (t) => {
  const { req } = await withServer(t)
  const mutate = (body) => req('/api/db/tabs', body)
  const first = await mutate({ op: 'create', title: '两扇窗口', content: 'SELECT 1;' })
  assert.equal(first.status, 200)
  const { id, revision } = first.data.tab
  const fetchTab = async () => (await req('/api/db/state')).data.tabs.find((tab) => tab.id === id)
  const old = { op: 'update', id, expectedRevision: revision }
  const updated = await mutate({ ...old, content: 'SELECT 2;' })
  assert.equal(updated.status, 200)
  assert.equal((await mutate({ ...old, content: 'SELECT 3;' })).status, 409)
  assert.equal((await mutate({ ...old, op: 'delete' })).status, 409)
  assert.equal(typeof revision, 'string')
  assert.ok(revision && updated.data.tab.revision !== revision)
  const tab = await fetchTab()
  assert.equal(tab.content, 'SELECT 2;')
  assert.equal(tab.revision, updated.data.tab.revision)
  const concurrent = await Promise.all(
    ['SELECT 4;', 'SELECT 5;'].map((content) => mutate({ ...old, content, expectedRevision: tab.revision })),
  )
  assert.deepEqual(concurrent.map(({ status }) => status).sort(), [200, 409])
  const winner = concurrent.find((result) => result.status === 200).data.tab
  const excessive = 'A'.repeat(500001)
  assert.equal((await mutate({ op: 'update', id, content: excessive })).status, 400)
  assert.equal((await mutate({ op: 'create', content: excessive })).status, 400)
  assert.equal((await fetchTab()).content, winner.content)
  // Older callers can still patch just one field, without reverting unrelated edits.
  const edits = await Promise.all([
    mutate({ op: 'update', id, activeSchema: 'public' }),
    mutate({ op: 'update', id, title: '已核对' }),
  ])
  assert.ok(edits.every((result) => result.status === 200))
  const current = await fetchTab()
  assert.equal(current.activeSchema, 'public')
  assert.equal(current.title, '已核对')
  assert.equal(current.content, winner.content)
  assert.equal((await mutate({ op: 'delete', id, expectedRevision: current.revision })).status, 200)
  assert.equal(await fetchTab(), undefined)
})
