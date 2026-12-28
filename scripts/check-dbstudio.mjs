import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { engine, launchUiBrowser } from './ui-browser.mjs'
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

  browser = await launchUiBrowser()
  // Test controlled HTTP failures and delayed responses directly. The separate
  // mobile/offline suite exercises the production cache and Service Worker.
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  let stateReads = 0
  let formatterReads = 0
  const formatter = /\/assets\/sql-format-[^/]+\.js$/
  page.on('request', (request) => {
    if (request.url() === url + '/api/db/state') stateReads++
    if (formatter.test(request.url())) formatterReads++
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

  async function checkCompactStudio() {
    for (const [width, height] of [[320, 568], [375, 812], [390, 740], [568, 320], [650, 720], [810, 375]]) {
      await page.setViewportSize({ width, height })
      await page.locator('.dbs-explorer').waitFor({ state: 'hidden' })
      await page.getByRole('textbox', { name: 'SQL 编辑器' }).waitFor()
      const clipped = await page
        .locator('.dbs-topbar, .dbs-top-left, .dbs-top-right, .dbs-conn-picker, .dbs-editor-bar, .dbs-output-tabs, .cm-scroller')
        .evaluateAll((rows) =>
          rows.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
        )
      assert.deepEqual(clipped, [], width + 'px 数据库工具栏和空编辑器应能完整显示')
      // A row can have no overflow of its own while its parent clips the
      // last action or the read/write indicator. Check the actual hit target.
      const controls = '.dbs-top-right button, .dbs-lock-badge, .dbs-editor-bar button, .dbs-output-tabs button'
      await page.waitForFunction((selector) =>
        Array.from(document.querySelectorAll(selector)).every((el) => {
          const box = el.getBoundingClientRect()
          return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
            el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
        }), controls,
      )
      if (width === 810) {
        const [sql, output] = await Promise.all(
          ['.dbs-cm-host', '.dbs-output-pane'].map((selector) => page.locator(selector).boundingBox()),
        )
        assert.ok(sql.x + sql.width <= output.x && output.y + output.height <= height)
      }
    }
    await page.setViewportSize({ width: 1400, height: 900 })
    await page.locator('.dbs-explorer').waitFor()
  }
  await checkCompactStudio()
  const editor = page.getByRole('textbox', { name: 'SQL 编辑器' })
  await editor.press('Escape')
  await page.keyboard.press('Tab')
  assert.ok(!(await editor.evaluate((el) => el.contains(document.activeElement))), '键盘可以移出 SQL 编辑器')

  // 2. One-click connect built-in SoulStack read-only DB
  await page.getByRole('button', { name: /一键接入 SoulStack 本机库/ }).click()
  await page.waitForSelector('.dbs-tree-table-row')
  await checkCompactStudio()

  // Speed search filter in Explorer
  await page.getByLabel('过滤数据库对象').fill('tasks')
  const visibleTables = await page.locator('.dbs-tree-table-row').count()
  assert.ok(visibleTables >= 1)
  await page.getByLabel('过滤数据库对象').fill('')

  // Hold the real optional download. An edit in the meantime must win.
  const writeText = async (target, text) => {
    const box = target.getByRole('textbox', { name: 'SQL 编辑器' })
    await box.press('ControlOrMeta+a')
    await target.keyboard.insertText(text)
  }
  assert.equal(formatterReads, 0, '打开数据库不应下载格式化工具')
  const download = Promise.withResolvers()
  const hold = async (route) => {
    await download.promise
    await route.continue()
  }
  await page.route(formatter, hold)
  try {
    await writeText(page, 'select 1')
    const requested = page.waitForRequest(formatter)
    await page.getByRole('button', { name: '格式化', exact: true }).click()
    await requested
    await page.getByText('正在格式化…').waitFor()
    await writeText(page, 'select 1 + 2')
  } finally {
    download.resolve()
  }
  await page.getByText('正在格式化…').waitFor({ state: 'detached' })
  await page.unroute(formatter, hold)
  assert.equal(await editor.innerText(), 'select 1 + 2')
  await editor.press('ControlOrMeta+Alt+l')
  await editor.getByText('SELECT', { exact: true }).first().waitFor()
  assert.equal((await editor.innerText()).replace(/\s+/g, ' '), 'SELECT 1 + 2')
  await editor.press('ControlOrMeta+z')
  assert.equal(await editor.innerText(), 'select 1 + 2', '格式化可单独撤销')
  assert.equal(formatterReads, 1)
  console.log(engine, 'SQL 格式化按需加载、延迟期间继续编辑、快捷键和单步撤销通过')
  await editor.press('ControlOrMeta+a')
  await editor.press('Backspace')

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
  // Two independent windows, one with an interrupted save. The first new
  // version must remain on disk when the second window saves its copy.
  const waitWrite = (target, op) =>
    target.waitForResponse(
      (r) => r.url() === url + '/api/db/tabs' && r.request().postDataJSON().op === op,
    )
  const added = waitWrite(page, 'create')
  await page.getByTitle('新建 SQL 控制台').click()
  const { tab } = await (await added).json()
  await page.getByRole('tab', { name: new RegExp(tab.title), selected: true }).waitFor()
  // Use a separate HTTP cache. Firefox can reuse the first window's
  // formatter without sending the request we deliberately fail below.
  const other = await browser.newPage({ serviceWorkers: 'block' })
  other.on('pageerror', (error) => errors.push(error.message))
  await other.goto(url + '/#db')
  await other.getByRole('tab', { name: new RegExp(tab.title) }).click()
  const firstSave = waitWrite(page, 'update')
  await writeText(page, 'select 101;')
  assert.equal((await firstSave).status(), 200)
  await other.route('**/api/db/tabs', (route) => route.fulfill({ status: 503, json: { error: 'offline' } }), { times: 1 })
  const unavailable = waitWrite(other, 'update')
  await writeText(other, 'select 202;')
  assert.equal((await unavailable).status(), 503)
  const retry = other.getByRole('button', { name: '重试保存' })
  await retry.waitFor()
  await other.goto(url + '/#today')
  await other.locator('[data-testid="db-studio"]').waitFor({ state: 'detached' })
  await other.goto(url + '/#db')
  await retry.waitFor()
  assert.equal(await other.locator('.cm-content').innerText(), 'select 202;')
  // A failed optional tool cannot trigger a reload or clear an unsaved draft.
  // Firefox rejects a text/plain script as invalid content before it emits
  // the HTTP response event. Use a valid script type to test the 503 itself.
  await other.route(
    formatter,
    (route) => route.fulfill({ status: 503, contentType: 'application/javascript', body: '// unavailable' }),
    { times: 1 },
  )
  const missingTool = other.waitForResponse(formatter)
  await other.getByRole('button', { name: '格式化', exact: true }).click()
  assert.equal((await missingTool).status(), 503)
  await other.getByText('未能加载格式化工具，SQL 已保留。').first().waitFor()
  assert.equal(await other.locator('.cm-content').innerText(), 'select 202;')
  const stale = waitWrite(other, 'update')
  await retry.click()
  assert.equal((await stale).status(), 409)
  const copy = other.getByRole('button', { name: '另存副本', exact: true })
  await copy.waitFor()
  await other.setViewportSize({ width: 375, height: 812 })
  assert.ok(await copy.evaluate((el) => {
    const box = el.getBoundingClientRect()
    return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && el.offsetHeight >= 36
  }))
  await other.locator('.dbs-main').waitFor()
  await other.waitForFunction(() => {
    const el = document.querySelector('.dbs-save-issue button')
    const box = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
  })
  await other.getByText('未能加载格式化工具，SQL 已保留。').first().waitFor({ state: 'hidden' })
  await other.screenshot({ path: 'tmp/dbstudio-conflict.png', animations: 'disabled' })
  const copied = waitWrite(other, 'create')
  await copy.click()
  const { tab: newTab } = await (await copied).json()
  await copy.waitFor({ state: 'hidden' })
  assert.notEqual(tab.id, newTab.id)
  const saved = await (await context.request.get(url + '/api/db/state')).json()
  assert.equal(saved.tabs.find((row) => row.id === tab.id).content, 'select 101;')
  assert.equal(saved.tabs.find((row) => row.id === newTab.id).content, 'select 202;')
  // Restoring must be intentional. Check that CodeMirror also resets its
  // undo history, and the server still contains the independent copy.
  await other.route('**/api/db/tabs', (route) => route.fulfill({ status: 503, json: { error: 'offline' } }), { times: 1 })
  const interrupted = waitWrite(other, 'update')
  await writeText(other, 'select 303;')
  assert.equal((await interrupted).status(), 503)
  const restore = other.getByRole('button', { name: '恢复已保存版本' })
  other.once('dialog', (dialog) => dialog.dismiss())
  await restore.click()
  assert.equal(await other.locator('.cm-content').innerText(), 'select 303;')
  other.once('dialog', (dialog) => dialog.accept())
  await restore.click()
  await restore.waitFor({ state: 'hidden' })
  await other.locator('.cm-content', { hasText: 'select 202;' }).waitFor()
  await other.getByRole('textbox', { name: 'SQL 编辑器' }).press('ControlOrMeta+z')
  assert.equal(await other.locator('.cm-content').innerText(), 'select 202;')
  const finalState = await (await context.request.get(url + '/api/db/state')).json()
  assert.equal(finalState.tabs.find((row) => row.id === newTab.id).revision, newTab.revision)
  await other.close()
  console.log(engine, '控制台跨页草稿、保存重试、双窗口冲突、独立副本和主动恢复通过')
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
