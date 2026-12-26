import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { useCachedWeather } from './browser-weather.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const errors = []
let browser, server

try {
  const mockModel = async (input) => {
    if (input.text.includes('直播选品')) {
      return {
        summary: '已为你设计「直播选品复盘台」扩展（内容与电商运营），包含 4 个结构化字段，批准后将自动创建并安装到侧栏。',
        actions: [
          {
            kind: 'extension',
            op: 'create',
            targetId: null,
            dependsOn: null,
            evidence: input.text,
            changes: {
              moduleId: 'live-selection',
              title: '直播选品复盘台',
              shortName: '选品复盘',
              industry: 'content_ecommerce',
              icon: 'ShoppingBag',
              summary: '按状态追踪爆款选品，自动统计预估 GMV 与投放 ROI 均值',
              highlights: ['支持表格、看板与卡片三视图切换', '自动计算预估 GMV 合计与 ROI 均值'],
              tags: ['直播电商', '选品', 'ROI'],
              extensionFields: [
                { key: 'stage', label: '选品状态', type: 'select', required: true, options: ['初筛', '测款中', '主推'], unit: '', showInTable: true, summaryOp: 'none' },
                { key: 'gmv', label: '预估GMV', type: 'currency', required: false, options: [], unit: '元', showInTable: true, summaryOp: 'sum' },
                { key: 'roi', label: '投放ROI', type: 'number', required: false, options: [], unit: '', showInTable: true, summaryOp: 'avg' },
                { key: 'reviewDate', label: '下次复盘', type: 'date', required: false, options: [], unit: '', showInTable: true, summaryOp: 'none' },
                { key: 'notes', label: '复盘备注', type: 'textarea', required: false, options: [], unit: '', showInTable: false, summaryOp: 'none' },
              ],
              defaultView: 'table',
              groupByField: 'stage',
              autoInstall: true,
              pinned: true,
            },
          },
        ],
      }
    }
    return { summary: '收到', actions: [] }
  }

  server = appFor(pool, {
    model: mockModel,
    permissions: async () => ({ status: 'granted', detail: '已获 macOS 本机通知授权' }),
    listModels: async () => [],
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`

  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-first-run'] })
  const context = await browser.newContext({ viewport: { width: 1380, height: 900 } })
  const page = await context.newPage()
  await useCachedWeather(page)
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text())
  })

  await mkdir('tmp', { recursive: true })

  // 1. Open #today -> verify db & mcp are NOT in the universal library and no side-extensions group exists
  await page.goto(`${url}/#today`, { waitUntil: 'networkidle' })
  await page.getByRole('button',{name:'更多功能'}).click()
  await page.waitForSelector('.app-library:popover-open')
  assert.equal(await page.locator('.app-library a[href="#db"]').count(), 0, 'Uninstalled #db must not appear in library')
  assert.equal(await page.locator('.app-library a[href="#mcp"]').count(), 0, 'Uninstalled #mcp must not appear in library')
  assert.equal(await page.locator('.app-library a[href="#modules"]').count(), 1, '#modules must be in library')
  assert.equal(await page.locator('.extension-links').count(), 0)

  // 2. Create and install a brand-new custom extension directly inside #chat!
  await page.goto(`${url}/#chat`, { waitUntil: 'networkidle' })
  await page.getByLabel('对话输入').fill('帮我创建一个直播选品复盘扩展并安装')
  await page.getByLabel('发送').click()
  await page.waitForSelector('[data-testid="extension-proposal-preview"]')
  await page.screenshot({ path: 'tmp/chat-create-extension.png' })

  // Approve & install directly from chat proposal card
  await page.getByRole('button', { name: '批准并安装' }).click()
  await page.getByRole('button',{name:'更多功能'}).click()
  await page.waitForSelector('.extension-links a[href="#ext/live-selection"]')
  await page.getByRole('button',{name:'关闭菜单'}).click()

  // Click "打开扩展工作台" from the executed receipt right inside chat!
  await page.getByRole('button', { name: /打开扩展工作台/ }).click()
  await page.waitForSelector('[data-testid="custom-extension-workbench"]')

  // Create a live record inside the new custom extension workbench (zero <dialog>!)
  await page.getByRole('button', { name: '新建记录' }).first().click()
  await page.waitForSelector('.ce-form')
  assert.equal(await page.locator('dialog').count(), 0)
  await page.locator('.ce-form input').first().fill('清扬二硫化硒洗发水')
  await page.locator('.ce-form select').first().selectOption('主推')
  await page.locator('.ce-form input[type="number"]').nth(0).fill('128000')
  await page.locator('.ce-form input[type="number"]').nth(1).fill('3.8')
  const nextReview = page.locator('.ce-form .temporal-field input[type="date"]')
  await nextReview.click()
  const calendar = page.locator('.temporal-picker:popover-open')
  await calendar.getByRole('button', { name: '明天', exact: true }).click()
  const date = await nextReview.inputValue()
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/)
  await page.getByRole('button', { name: '确认添加' }).click()
  await page.waitForSelector('.ce-table tbody tr')
  assert.ok((await page.locator('.ce-table tbody').textContent()).includes('清扬二硫化硒洗发水'))
  await page.screenshot({ path: 'tmp/custom-extension-workbench.png' })

  // Switch to Kanban board view
  await page.getByRole('button', { name: '看板' }).click()
  await page.waitForSelector('.ce-board-card')
  const desktop = page.viewportSize()
  await page.setViewportSize({ width: 320, height: 680 })
  const views = page.getByRole('group', { name: '切换视图' })
  await views.getByRole('button', { name: '卡片' }).click()
  await page.locator('.ce-item-card').waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  await page.locator('.ce-item-card').getByRole('button', { name: /编辑/ }).click()
  assert.equal(await nextReview.inputValue(), date)
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await page.setViewportSize(desktop)

  // 3. Navigate to #modules -> verify custom extension appears under 内容与电商运营 alongside built-in modules
  await page.goto(`${url}/#modules`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-module-id="live-selection"]')
  assert.equal(await page.locator('.mod-industry-group').count(), 5)
  assert.equal(await page.locator('dialog').count(), 0)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  assert.equal(overflow, false, '#modules must not cause horizontal overflow')
  await page.screenshot({ path: 'tmp/modules-catalog.png' })

  // A second tab may save after the catalog was opened. Bind the confirmation
  // to the latest version at the moment the user opens it, before they approve.
  await pool.query('UPDATE custom_extension_items SET title=title')
  // 4. Uninstall custom extension via full-page confirm -> #ext/live-selection is immediately gated!
  await page.locator('[data-module-id="live-selection"]').getByRole('button', { name: '卸载' }).click()
  await page.waitForSelector('.mod-uninstall-stack')
  assert.equal(await page.locator('dialog').count(), 0)
  await page.getByRole('button', { name: '确认卸载模块' }).click()
  await page.locator('[data-module-id="live-selection"]').getByRole('button', { name: '安装模块' }).waitFor()

  await page.goto(`${url}/#ext/live-selection`, { waitUntil: 'networkidle' })
  await page.waitForSelector('.mod-gate-card')
  assert.equal((await pool.query('SELECT 1 FROM custom_extension_items')).rowCount,1)
  await page.goto(`${url}/#modules`)
  await page.locator('[data-module-id="live-selection"]').getByRole('button', { name: '安装模块' }).click()
  await page.locator('[data-module-id="live-selection"]').getByRole('button', { name: '卸载' }).waitFor()
  await page.goto(`${url}/#ext/live-selection`)
  await page.waitForSelector('.ce-table tbody tr')
  const renamed='来自另一页的变更'
  await pool.query('UPDATE custom_extension_items SET title=$1,version=version+1',[renamed])
  await page.locator('.ce-table tbody').getByText(renamed,{exact:true}).first().waitFor({timeout:12000})
  console.log('✓ 确认前同步模块版本，卸载重装保留记录，其他页面保存后列表自动更新')

  assert.deepEqual(errors, [], 'Unexpected browser errors: ' + errors.join('\n'))
  console.log('ALL CHAT + CUSTOM EXTENSION E2E CHECKS PASSED')
} finally {
  await browser?.close().catch(() => {})
  server?.closeAllConnections?.()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()))
  await close()
}
