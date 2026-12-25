// Use a fresh test database and a clean browser profile for each engine.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { fixture } from '../tests/fixture.mjs'

const engine = process.env.UI_ENGINE || 'chrome'
const { pool, close } = await fixture()
const names = ['01 · 新品调研', '02 · 品牌设计', '03 · 新品发布', '04 · 渠道合作']
const nameOf = (number) => names[number - 1]
const errors = []
let browser, page, server, app
try {
  // Fixed timestamps make the default order independent of clock precision.
  await tx(pool, async (db) => {
    for (const [number, dueDate] of [
      [1, '2030-05-25'],
      [2, null],
      [3, '2030-05-06'],
      [4, '2030-05-18'],
    ]) {
      const { record } = await mutate(db, {
        kind: 'project',
        op: 'create',
        changes: { title: nameOf(number), dueDate },
      })
      await db.query('UPDATE projects SET "createdAt"=$1, "updatedAt"=$1 WHERE id=$2', [
        '2025-01-0' + number + 'T00:00:00Z',
        record.id,
      ])
    }
  })
  const revisions = async () =>
    (await pool.query('SELECT id,version,"updatedAt" FROM projects ORDER BY id')).rows
  const before = await revisions()
  app = appFor(pool, { permissions: async () => ({ status: 'granted' }), listModels: async () => [] })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port + '/#projects'
  await mkdir('.local', { recursive: true })
  browser =
    engine === 'webkit'
      ? await webkit.launch({ executablePath: process.env.UI_EXECUTABLE })
      : await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    viewport: { width: 1440, height: 940 },
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(9000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(response.status() + ' ' + response.url())
  })
  const shot = (name) =>
    page.screenshot({ path: '.local/project-order-' + name + '-' + engine + '.png', animations: 'disabled' })
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const panel = page.locator('.project-workspace .collection-panel')
  const tab = (name) => panel.getByRole('tab', { name, exact: true }).click()
  const menu = page.locator('.ctx-menu')
  const menuItem = (name) => menu.getByRole('menuitem', { name, exact: true })
  const grip = (number) => button('拖动排序 ' + nameOf(number), panel)
  const trigger = button('项目排序', panel)
  const row = (number) => panel.locator('.project-row').filter({ hasText: nameOf(number) })
  async function save(action) {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/project-order' && r.request().method() === 'POST',
      ),
      action(),
    ])
    assert.ok(response.ok(), await response.text())
  }
  async function sort(label) {
    await trigger.click()
    await save(() => page.getByRole('button', { name: new RegExp(label) }).click())
    if ((await trigger.getAttribute('aria-expanded')) === 'true') await page.keyboard.press('Escape')
  }
  async function expectOrder(numbers, selector = '.project-row h3') {
    const expected = numbers.map(nameOf)
    const read = () => panel.locator(selector).evaluateAll((nodes) => nodes.map((n) => n.textContent.trim()))
    try {
      await page.waitForFunction(
        ([selector, names]) => {
          const nodes = document.querySelectorAll('.project-workspace .collection-panel ' + selector)
          return (
            nodes.length === names.length && names.every((name, i) => nodes[i].textContent.trim() === name)
          )
        },
        [selector, expected],
      )
    } catch {
      assert.deepEqual(await read(), expected, selector)
    }
  }

  const initial = [4, 3, 2, 1]
  await page.goto(url)
  await expectOrder(initial)
  await save(() => button('置顶项目 ' + nameOf(2), panel).click())
  await expectOrder([2, 4, 3, 1])
  await page.reload()
  await expectOrder([2, 4, 3, 1])
  await button('取消置顶 ' + nameOf(2), panel).waitFor()
  await sort('项目名称')
  await expectOrder([2, 1, 3, 4])
  await sort('截止日期')
  const byDeadline = [2, 3, 4, 1]
  await expectOrder(byDeadline)
  await shot('list')
  await tab('看板')
  await expectOrder(byDeadline, '.kanban-card .entity-card-title')
  await tab('卡片')
  await expectOrder(byDeadline, '.project-card .entity-card-title')
  await panel
    .locator('.project-card')
    .filter({ hasText: nameOf(2) })
    .click({ button: 'right' })
  await save(() => menuItem('取消置顶').click())
  await expectOrder([3, 4, 1, 2], '.project-card .entity-card-title')

  // Table headings are global sort controls. Empty dates stay last in both directions.
  await tab('表格')
  const titles = 'tbody td:first-child .entity-card-title'
  await expectOrder([3, 4, 1, 2], titles)
  await save(() => button('截止日期', panel.locator('thead')).click())
  await expectOrder([1, 4, 3, 2], titles)
  await tab('列表')
  await expectOrder([1, 4, 3, 2])
  await page.reload()
  await expectOrder([1, 4, 3, 2])
  await sort('恢复默认排序')
  await expectOrder(initial)

  await row(1).click()
  const detail = page.locator('.project-detail')
  await save(() => detail.getByRole('button', { name: /置顶项目/ }).click())
  await detail.getByRole('button', { name: /取消置顶/ }).waitFor()
  await detail.locator('.back').click()
  await expectOrder([1, 4, 3, 2])
  await save(() => button('取消置顶 ' + nameOf(1), panel).click())
  await expectOrder(initial)
  await button('项目操作 ' + nameOf(3), panel).click()
  await menuItem('用此项目信息新建').click()
  const copy = page.locator('.record-workbench input[data-focus]')
  assert.equal(await copy.inputValue(), nameOf(3) + '（副本）')
  await page.keyboard.press('Escape')
  await copy.waitFor({ state: 'hidden' })

  // Filtering out 4 and 2 must leave their slots untouched after moving 1 above 3.
  await sort('手动排序')
  await grip(1).waitFor()
  const search = panel.getByLabel('搜索项目', { exact: true })
  await search.fill('新品')
  await expectOrder([3, 1])
  await button('项目操作 ' + nameOf(1), panel).click()
  await save(() => menuItem('上移').click())
  await expectOrder([1, 3])
  await search.fill('')
  await expectOrder([4, 1, 2, 3])
  await page.reload()
  await expectOrder([4, 1, 2, 3])
  await save(() => grip(2).dragTo(grip(4), { steps: 12 }))
  await expectOrder([2, 4, 1, 3])
  await row(1).click({ button: 'right' })
  await save(() => menuItem('置顶项目').click())
  await expectOrder([1, 2, 4, 3])
  await page.reload()
  await expectOrder([1, 2, 4, 3])
  await save(() => button('取消置顶 ' + nameOf(1), panel).click())
  await expectOrder([2, 4, 1, 3])
  await save(() => grip(4).press('Alt+ArrowUp'))
  await expectOrder([4, 2, 1, 3])
  await save(() => grip(4).press('Alt+ArrowDown'))
  await expectOrder([2, 4, 1, 3])
  await save(() => button('置顶项目 ' + nameOf(2), panel).click())
  await save(() => button('置顶项目 ' + nameOf(1), panel).click())
  await expectOrder([1, 2, 4, 3])
  await save(() => grip(2).dragTo(grip(1), { steps: 12 }))
  await expectOrder([2, 1, 4, 3])
  await save(() => button('取消置顶 ' + nameOf(2), panel).click())
  await save(() => button('取消置顶 ' + nameOf(1), panel).click())
  await expectOrder([2, 4, 1, 3])
  for (const width of [1280, 1194, 1100, 1024, 860, 768, 375]) {
    await page.setViewportSize({ width, height: 812 })
    const layout = await panel.locator('.view-toolbar').evaluate((el) => ({
      width: el.clientWidth,
      content: el.scrollWidth,
      search: el.querySelector('input').getBoundingClientRect().width,
    }))
    assert.ok(layout.content <= layout.width + 1 && layout.search >= 52, width + ' ' + JSON.stringify(layout))
  }

  await page.setViewportSize({ width: 375, height: 812 })
  await shot('mobile')
  await trigger.click()
  await page.getByRole('button', { name: /恢复默认排序/ }).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  await shot('narrow')
  await page.keyboard.press('Escape')
  await button('项目操作 ' + nameOf(2), panel).click()
  await save(() => menuItem('下移').click())
  await expectOrder([4, 2, 1, 3])
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  assert.deepEqual(await revisions(), before, '项目整理不应修改项目版本或更新时间')
  assert.deepEqual(errors, [])
  console.log(engine, '项目置顶、跨视图排序、详情、筛选内移动、拖动、刷新和窄屏操作通过。')
} catch (error) {
  await page?.screenshot({ path: '.local/project-order-failure-' + engine + '.png' }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  server?.close()
  await app?.locals.closeAgents?.()
  await close()
}
