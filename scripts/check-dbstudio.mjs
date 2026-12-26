import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { closeAllDbStudioPools } from '../server/dbstudio-drivers.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const errors = []
let browser, server
const tmpDir = await mkdtemp(join(tmpdir(), 'soulstack-db-e2e-'))
process.env.SOULSTACK_DBSTUDIO_ALLOW_TMP_SQLITE = '1'
const sqlitePath = join(tmpDir, 'e2e-shop.sqlite')

try {
  const mockSqlAssist = async (payload) => ({
    sql: `SELECT id, title, status FROM tasks LIMIT 10;`,
    explanation: `已基于 ${payload.tables.length} 张表结构生成只读查询语句。`,
    warnings: [],
    suggestions: ['建议为高频过滤列 status 建立索引'],
  })

  server = appFor(pool, {
    sqlAssistModel: mockSqlAssist,
    permissions: async () => ({ status: 'granted', detail: '测试授权' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`

  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--no-first-run'],
  })
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  const page = await context.newPage()
  let stateReads = 0
  page.on('request', (request) => {
    if (request.url() === url + '/api/db/state') stateReads++
  })
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') {
      const txt = m.text()
      // Intentional HTTP 409 from RiskConfirmModal gate is expected
      if (txt.includes('status of 409')) return
      errors.push('console: ' + txt)
    }
  })

  await mkdir('tmp', { recursive: true })

  // 1. Navigate to #db while uninstalled -> must show ModuleNotInstalledPage gate & clean library
  await page.goto(`${url}/#db`, { waitUntil: 'networkidle' })
  await page.waitForSelector('.mod-gate-card')
  assert.equal(await page.locator('[data-testid="db-studio"]').count(), 0, 'Uninstalled #db must be blocked')
  assert.equal(await page.locator('.extension-links').count(), 0, 'Library must not show uninstalled modules')

  // Install directly from the gate card and verify Data Studio + library pin activate immediately
  await page.getByRole('button', { name: /立即安装并进入/ }).click()
  await page.waitForSelector('[data-testid="db-studio"]')
  await page.getByRole('button',{name:'更多功能'}).click()
  await page.waitForSelector('.extension-links')
  await page.getByRole('button',{name:'关闭菜单'}).click()

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  assert.equal(overflow, false, 'Data Studio must not cause horizontal document overflow')

  // 2. One-click connect built-in SoulStack read-only DB
  await page.getByRole('button', { name: /一键接入 SoulStack 本机库/ }).click()
  await page.waitForSelector('.dbs-tree-table-row')

  // Speed search filter in Explorer
  await page.getByLabel('过滤数据库对象').fill('tasks')
  const visibleTables = await page.locator('.dbs-tree-table-row').count()
  assert.ok(visibleTables >= 1)
  await page.getByLabel('过滤数据库对象').fill('')

  // 3. Run SQL in CodeMirror 6 console + EXPLAIN plan
  await page.locator('.cm-content').click()
  const sample = "SELECT 'SoulStack' AS app, 42 AS answer;"
  await page.keyboard.type(sample)
  assert.equal(await page.locator('.cm-content').innerText(), sample, 'Rapid input should preserve the entire statement')
  await page.getByRole('button', { name: /运行/ }).first().click()
  await page.waitForSelector('.dbs-data-table td')
  const cellText = await page.locator('.dbs-data-table tbody tr td').nth(1).textContent()
  assert.ok(cellText.includes('SoulStack'))

  // Click cell to verify Aggregates Bar
  await page.locator('.dbs-data-table tbody tr td').nth(2).click()
  await page.waitForSelector('[data-testid="aggregates-bar"]')
  const aggText = await page.locator('[data-testid="aggregates-bar"]').textContent()
  assert.ok(aggText.includes('Sum 42'))

  // Run EXPLAIN
  await page.getByRole('button', { name: '执行计划' }).first().click()
  await page.waitForSelector('.dbs-plan-table')

  // Screenshot 1: Console + Explain / Builtin PG
  await page.screenshot({ path: 'tmp/dbstudio-console.png' })

  // 4. Open ER Diagram
  await page.getByRole('button', { name: 'ER 图' }).first().click()
  await page.waitForSelector('.dbs-er-svg .dbs-er-card')
  await page.screenshot({ path: 'tmp/dbstudio-er.png' })

  // 5. Open AI SQL Copilot drawer & run generate
  await page.getByRole('button', { name: 'AI 副驾驶' }).click()
  await page.waitForSelector('.dbs-privacy-banner')
  await page.getByRole('button', { name: '运行 AI SQL 副驾驶' }).click()
  await page.waitForSelector('.dbs-ai-result')
  const aiText = await page.locator('.dbs-ai-result').textContent()
  assert.ok(aiText.includes('SELECT id, title, status FROM tasks LIMIT 10;'))
  await page.screenshot({ path: 'tmp/dbstudio-ai.png' })
  await page.getByLabel('关闭抽屉').click()

  // 6. Create writable SQLite DB via modal, create table, verify RiskConfirmModal & inline grid edit!
  await page.getByRole('button', { name: '新建连接' }).click()
  await page.getByPlaceholder('例如：订单中心测试库').fill('E2E SQLite')
  await page.locator('[data-page-surface="true"] select').first().selectOption('sqlite')
  await page.getByPlaceholder('/Users/yourname/data/demo.sqlite').fill(sqlitePath)
  await page.getByText('若文件不存在则创建新的空 SQLite 数据库').click()
  await page.getByText('只读保护模式（推荐）').click() // uncheck readOnly -> writable
  await page.getByRole('button', { name: '创建连接' }).click()
  await page.locator('.dbs-tree-conn-row', { hasText: 'E2E SQLite' }).waitFor({ state: 'visible' })

  // Switch console tab to E2E SQLite and run CREATE TABLE + INSERT (triggers RiskConfirmModal!)
  await page.locator('.dbs-tab').first().click()
  const picker = page.getByLabel('切换当前数据源')
  const sqliteId = await picker.locator('option', { hasText: 'E2E SQLite (SQLite)' }).getAttribute('value')
  assert.ok(sqliteId)
  // Rerender the shell while the old connection is still in the database.
  // Rehydrating the console here would silently redirect the next query.
  const release = Promise.withResolvers()
  const saving = page.waitForRequest((r) =>
    r.url() === url + '/api/db/tabs' && r.postDataJSON().connectionId === sqliteId,
  )
  const delaySwitch = async (route) => {
    if (route.request().postDataJSON().connectionId === sqliteId) await release.promise
    await route.continue()
  }
  await page.route('**/api/db/tabs', delaySwitch)
  let beforeSave
  try {
    await picker.selectOption(sqliteId)
    await saving
    await page.getByRole('button', { name: '更多功能' }).click()
    await page.getByRole('button', { name: '关闭菜单' }).click()
    await page.locator('.dbs-tree-conn-row', { hasText: 'E2E SQLite' }).waitFor()
    beforeSave = { reads: stateReads, selected: await picker.inputValue() }
  } finally {
    release.resolve()
  }
  assert.equal((await (await saving).response()).status(), 200)
  await page.unroute('**/api/db/tabs', delaySwitch)
  assert.equal(beforeSave.reads, 1, 'Only opening Data Studio should initialize its console tabs')
  assert.equal(beforeSave.selected, sqliteId, 'Pending connection switch lost across a shell update')
  await page.locator('.cm-content').click()
  await page.keyboard.press('ControlOrMeta+A')
  const sql = "CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT, price INT); INSERT INTO items VALUES (1, '咖啡', 28), (2, '抹茶', 32);"
  await page.keyboard.insertText(sql)
  assert.equal(await page.locator('.cm-content').innerText(), sql)
  const gate = page.waitForResponse(url + '/api/db/query')
  await page.getByRole('button', { name: '全部运行' }).click()
  const response = await gate
  assert.equal(response.request().postDataJSON().connectionId, sqliteId)
  assert.equal(response.request().postDataJSON().sql, sql)
  assert.equal(response.status(), 409)
  assert.equal((await response.json()).requiresConfirmation, true)
  await page.waitForSelector('text=高危数据库操作安全确认')
  await page.getByRole('button', { name: '确认执行' }).click()
  await page.waitForSelector('text=结果 2')

  // Open `items` table data grid (exact table name, distinct from built-in `custom_extension_items`), double-click cell to stage inline edit, preview SQL & commit!
  await page.locator('.dbs-tree-table-row', { hasText: /^items/ }).last().getByTitle('打开表数据', { exact: true }).click()
  await page.waitForSelector('.dbs-data-table tbody tr')
  await page.locator('.dbs-data-table tbody tr').first().locator('td').nth(3).dblclick()
  await page.locator('.dbs-inline-editor input').fill('手冲咖啡')
  await page.locator('.dbs-ok-btn').click()
  await page.waitForSelector('text=待提交')
  await page.getByRole('button', { name: '预览 SQL & 提交' }).click()
  await page.waitForSelector('text=预览暂存 SQL 并单事务提交')
  await page.getByRole('button', { name: '确认提交事务' }).click()
  await page.waitForSelector('text=预览暂存 SQL 并单事务提交', { state: 'detached' })
  await page.locator('.dbs-data-table tbody tr', { hasText: '手冲咖啡' }).waitFor({ state: 'visible' })
  await page.screenshot({ path: 'tmp/dbstudio-grid.png' })

  // A deleted source must not silently fall back to a different connection.
  await page.locator('.dbs-tab').first().click()
  page.once('dialog', (dialog) => dialog.accept())
  const sqlite = page.locator('.dbs-tree-conn-row', { hasText: 'E2E SQLite' })
  await sqlite.getByTitle('删除连接', { exact: true }).click()
  await sqlite.waitFor({ state: 'detached' })
  assert.equal(await picker.inputValue(), '')
  assert.ok(await page.getByRole('button', { name: '全部运行' }).isDisabled())
  await picker.selectOption({ index: 1 })
  assert.ok(await picker.inputValue())
  assert.ok(await page.getByRole('button', { name: '全部运行' }).isEnabled())
  console.log('Data source switch survived pending save. Confirmation required. Deleted source left the console unbound.')
  assert.deepEqual(errors, [], `Browser errors detected: ${errors.join('\n')}`)
  console.log('Data Studio E2E OK! Screenshots saved under tmp/dbstudio-*.png')
} finally {
  await browser?.close()
  await closeAllDbStudioPools()
  server?.closeAllConnections?.()
  if (server) await new Promise((r) => server.close(r))
  await close()
  await rm(tmpDir, { recursive: true, force: true })
}
