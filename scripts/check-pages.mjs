import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { mutate } from '../server/store.mjs'
import { local } from '../server/db.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const errors = []
let browser, server

try {
  // Seed realistic records so every standalone page renders rich live content!
  const proj = await mutate(pool, {
    kind: 'project',
    op: 'create',
    actor: 'manual',
    changes: { title: '工作台体验升级', goal: '保留当前位置，便于快速查找相关记录' },
  })
  const task = await mutate(pool, {
    kind: 'task',
    op: 'create',
    actor: 'manual',
    changes: {
      title: '完成全局搜索与通知诊断页验收',
      description: '检查所有独立页面的 KPI、双栏布局与返回导航',
      priority: 'high',
      projectId: proj.record.id,
      planDate: local().toISODate(),
      remindAt: local().plus({days:1}).toISODate() + 'T09:30',
    },
  })
  await mutate(pool, {
    kind: 'person',
    op: 'create',
    actor: 'manual',
    changes: { title: '林舟', organization: 'SoulStack Lab', jobTitle: '架构师' },
  })

  server = appFor(pool, {
    permissions: async () => ({ status: 'granted', detail: '已获 macOS 本机通知授权' }),
    listModels: async () => [{ id: 'gpt-5.4', label: 'GPT-5.4', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' }],
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`

  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-first-run'] })
  const context = await browser.newContext({ viewport: { width: 1360, height: 880 } })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text())
  })

  await mkdir('tmp', { recursive: true })

  const search = page.getByRole('dialog', { name: '全局搜索', exact: true })
  const input = search.getByLabel('全局搜索输入框')
  const trigger = page.getByRole('button', { name: '搜索', exact: true })
  await page.goto(url + '/#tasks')
  const quick = page.getByLabel('快速添加待办')
  await quick.fill('未提交的草稿')
  const original = await page.evaluate(() => [location.href, history.length, document.title])

  // Typing immediately after the shortcut must never edit the underlying draft.
  const { promise: pending, resolve: release } = Promise.withResolvers()
  await page.route('**/assets/search-results-*.js', async (route) => {
    await pending
    await route.continue()
  }, { times: 1 })
  try {
    await page.keyboard.press('Control+k')
    await page.keyboard.type('search')
    assert.equal(await input.inputValue({ timeout: 3000 }), 'search')
    assert.equal(await quick.inputValue(), '未提交的草稿')
    await page.keyboard.press('Escape')
    await search.waitFor({ state: 'detached' })
  } finally {
    release()
  }
  await trigger.click()
  await search.waitFor({ timeout: 5000 })
  assert.equal(await search.evaluate((el) => el.matches(':modal')), true)
  assert.ok(await input.evaluate((el) => el === document.activeElement))
  assert.deepEqual(await page.evaluate(() => [location.href, history.length, document.title]), original)
  assert.equal(await page.locator('main.page-tasks').count(), 1)
  await search.locator('.search-discover').waitFor()
  await page.screenshot({ path: 'tmp/search-window.png', animations: 'disabled' })
  await input.fill('全局搜索')
  await search.locator('.sp-result-item mark').first().waitFor()
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'detached' })
  assert.ok(await trigger.evaluate((el) => el === document.activeElement))
  assert.equal(await quick.inputValue(), '未提交的草稿')
  await quick.focus()
  await page.keyboard.press('Control+k')
  await input.fill('全局搜索')
  await page.keyboard.press('Meta+k')
  assert.equal(await input.inputValue(), '全局搜索')
  await page.mouse.click(8, 8)
  await search.waitFor({ state: 'detached' })
  assert.ok(await quick.evaluate((el) => el === document.activeElement))
  assert.deepEqual(await page.evaluate(() => [location.href, history.length, document.title]), original)
  await page.keyboard.press('Meta+k')
  await input.fill('全局搜索')
  await input.press('Enter')
  await page.waitForURL(url + '/#task/' + task.record.id)
  await search.waitFor({ state: 'detached' })
  await trigger.click()
  await input.fill('全局搜索')
  await input.press('Enter')
  await search.waitFor({ state: 'detached' })
  assert.equal(page.url(), url + '/#task/' + task.record.id)
  await page.goBack()
  await input.waitFor()
  assert.equal(await input.inputValue(), '全局搜索')
  assert.equal(page.url(), url + '/#tasks')
  await search.getByRole('button', { name: '关闭搜索' }).click()
  await search.waitFor({ state: 'detached' })
  console.log('搜索窗口保留当前页面、输入草稿和焦点，打开结果后可返回搜索')

  const routes = [
    ['notifications', '多通道消息通知中心', 'tmp/page-notifications.png'],
    ['tools', '数据与效率工具中心', 'tmp/page-tools.png'],
    ['models', 'AI 模型与引擎中心', 'tmp/page-models.png'],
    ['workspaces', '本地资料目录管理中心', null],
    ['birthdays', '生日提醒与农历纪念日中心', 'tmp/page-birthdays.png'],
    ['categories', '项目分类树工作台', null],
    ['person-fields', '人脉自定义字段工作台', null],
    ['relation-types', '人脉关系类型工作台', null],
    ['review', '间隔复习专注工作室', null],
    ['review-settings', '间隔复习策略与提醒中心', null],
    ['focus', '深度专注', null],
    [`receipt/${task.receipt.id}`, '操作回执', 'tmp/page-receipt.png'],
  ]

  for (const [hash, expectedText, shot] of routes) {
    console.log('Checking #' + hash)
    await page.goto(`${url}/#${hash}`, { waitUntil: 'networkidle' })
    await page.waitForSelector('.soul-page-header', { timeout: 6000 })
    const h1Text = await page.locator('.soul-page-heading').textContent()
    assert.ok(h1Text.includes(expectedText), `Route #${hash} expected "${expectedText}", got "${h1Text}"`)
    if(hash==='focus'){
      await page.locator('.focus-preview strong').waitFor()
      await page.getByRole('button',{name:'自由正计时'}).click()
      assert.equal(await page.locator('.focus-preview strong').innerText(),'00:00')
    }
    // Standalone pages do not mount a hidden search window.
    const dialogCount = await page.locator('dialog').count()
    assert.equal(dialogCount, 0, `Route #${hash} must not render <dialog>`)
    // Zero horizontal overflow
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
    assert.equal(overflow, false, `Route #${hash} has horizontal overflow`)
    if (shot) await page.screenshot({ path: shot })
  }

  // A bookmarked search link still opens the same window.
  await page.goto(`${url}/#search`, { waitUntil: 'networkidle' })
  await search.waitFor()
  assert.equal(await page.locator('main.page-search').count(), 0)
  await input.fill('全局搜索')
  await page.waitForSelector('.sp-result-item')
  await page.screenshot({ path: 'tmp/search-results.png', animations: 'disabled' })

  // Test Editor full-page sub-flow (ZERO <dialog>!)
  await search.getByRole('button', { name: '新建待办' }).click()
  await page.waitForSelector('[data-page-surface="true"]')
  assert.equal(await page.locator('dialog').count(), 0, 'Task editor must be a full page, not <dialog>')
  await page.screenshot({ path: 'tmp/page-editor.png' })
  await page.locator('[data-page-surface="true"]').getByRole('button', { name: '返回' }).click()
  await page.waitForSelector('[data-page-surface="true"]', { state: 'detached' })
  await input.waitFor()
  assert.equal(await input.inputValue(), '全局搜索')
  await input.press('Escape')
  await search.waitFor({ state: 'detached' })
  await page.waitForURL(url + '/#receipt/' + task.receipt.id)

  const phone = await context.newPage()
  phone.setDefaultTimeout(6000)
  phone.on('pageerror', (e) => errors.push('phone: ' + e.message))
  await phone.setViewportSize({ width: 390, height: 844 })
  await phone.goto(url + '/#search')
  const modal = phone.getByRole('dialog', { name: '全局搜索' })
  const query = modal.getByLabel('全局搜索输入框')
  await query.waitFor()
  const before = await phone.evaluate(() => history.length)
  await query.fill('全局搜索')
  await phone.setViewportSize({ width: 390, height: 366 })
  await phone.locator('html[data-keyboard]').waitFor()
  const hit = modal.getByRole('option', { name: /完成全局搜索与通知诊断页验收/ })
  await hit.waitFor()
  assert.ok(await modal.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight))
  await phone.setViewportSize({ width: 320, height: 568 })
  await modal.getByRole('combobox', { name: '搜索分类' }).selectOption('task')
  await modal.getByLabel('快速过滤').selectOption('reminder')
  await hit.click()
  await modal.getByRole('button', { name: '打开详情' }).waitFor()
  assert.ok(await modal.evaluate((el) => el.scrollWidth === el.clientWidth))
  await modal.getByRole('button', { name: '返回结果' }).click()
  assert.ok(await hit.evaluate((el) => el === document.activeElement))
  await hit.click()
  const complete = modal.getByRole('button', { name: '完成', exact: true })
  await complete.click()
  await modal.getByRole('button', { name: '撤回' }).click()
  await complete.waitFor()
  assert.equal(await query.inputValue(), '全局搜索')
  await modal.getByRole('button', { name: '关闭搜索' }).click()
  await phone.waitForURL(url + '/#today')
  assert.equal(await phone.evaluate(() => history.length), before)
  await phone.close()
  console.log('窄屏支持软键盘、筛选、预览、返回结果和窗口内撤回，旧书签可直接关闭')

  assert.deepEqual(errors, [], `Browser errors: ${errors.join('\n')}`)
  console.log('Search window, 12 standalone pages and full-page editor passed.')
} catch (err) {
  if (errors.length) console.error('Captured browser errors:\n' + errors.join('\n'))
  throw err
} finally {
  await browser?.close()
  server?.closeAllConnections?.()
  if (server) await new Promise((r) => server.close(r))
  await close()
}
