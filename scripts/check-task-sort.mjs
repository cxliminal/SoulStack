import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { local, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { appFor } from '../server/app.mjs'

const { pool, close } = await fixture()
let app, server, browser, page
try {
  const day = local()
  const date = (days) => day.plus({ days }).toISODate()
  const create = async (kind, changes) =>
    (await tx(pool, (db) => mutate(db, { kind, op: 'create', changes }))).record
  const first = await create('project', { title: '策划' })
  const second = await create('project', { title: '交付' })
  const title = (n) => '排序样例 ' + n
  // Odd and even tasks belong to different projects. 1 and 3 share a
  // deadline, 4 has none, and all five active tasks share today's plan.
  for (const [n, priority, due, op] of [
    [1, 'low', 1],
    [2, 'high', 2],
    [3, 'high', 1],
    [4, 'medium', null],
    [5, 'high', 3],
    [6, 'high', -1, 'complete'],
    [7, 'high', -2, 'cancel'],
  ]) {
    const task = await create('task', {
      title: title(n),
      projectId: n % 2 ? first.id : second.id,
      priority,
      planDate: date(op ? due : 0),
      dueDate: due === null ? null : date(due),
    })
    if (op) await tx(pool, (db) => mutate(db, { kind: 'task', op, id: task.id, version: task.version }))
  }

  app = appFor(pool, { permissions: async () => ({ status: 'granted' }), listModels: async () => [] })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  await mkdir('.local', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push(res.status() + ' ' + res.url())
  })

  const panel = page.locator('.task-panel')
  const menu = page.getByRole('dialog', { name: '待办排序' })
  const button = (name, scope = menu) => scope.getByRole('button', { name, exact: true })
  const field = (name) => menu.getByLabel(name, { exact: true })
  const tab = (name) => panel.getByRole('tab', { name, exact: true }).click()
  const trigger = button('排序', panel)
  async function openMenu() {
    await trigger.click()
    await menu.waitFor()
  }
  async function closeMenu() {
    await button('完成').click()
    await menu.waitFor({ state: 'hidden' })
  }
  async function expectOrder(numbers, selector = '.task-row .task-title') {
    const titles = panel.locator(selector)
    await titles.nth(numbers.length - 1).waitFor({ state: 'attached' })
    assert.deepEqual(await titles.allTextContents(), numbers.map(title), selector)
  }
  const savedOrder = [5, 2, 1, 3, 4, 6, 7]
  const all = [1, 2, 3, 4, 5, 6, 7]
  await page.goto(url + '/#tasks')
  await openMenu()
  await button('截止优先').click()
  assert.equal(await field('第 1 排序条件').inputValue(), 'dueDate')
  assert.equal(await field('第 2 排序条件').inputValue(), 'priority')
  await expectOrder([3, 1, 2, 5, 4, 7, 6])
  await field('截止日期排序方向').selectOption('desc')
  await expectOrder([5, 2, 3, 1, 4, 6, 7])
  await button('移除优先级').click()
  await field('添加排序条件').selectOption('title')
  await expectOrder(savedOrder)
  await button('上移待办标题').click()
  await expectOrder(all)
  await button('下移待办标题').click()
  await field('已完成和已取消放最后').uncheck()
  await expectOrder([5, 2, 1, 3, 6, 7, 4])
  await field('已完成和已取消放最后').check()
  await button('保存为方案').click()
  await field('排序方案名称').fill('倒序检查')
  await button('保存').click()
  await button('恢复默认').click()
  await button('倒序检查').click()
  await closeMenu()
  await page.reload()
  await expectOrder(savedOrder)
  await openMenu()
  assert.equal(await button('倒序检查').getAttribute('aria-pressed'), 'true')
  await closeMenu()

  await tab('卡片')
  await expectOrder(savedOrder, '[data-view=task-cards] .entity-card-title')
  await tab('看板')
  await expectOrder([5, 2, 1, 3, 4], '.kanban-cards[data-scroll-pane=notStarted] .entity-card-title')
  await tab('甘特图')
  await expectOrder([5, 1, 3, 7, 2, 4, 6], '.gantt-row-label')
  await tab('四象限')
  await expectOrder([5, 2, 3, 6, 7], '.matrix-quad.q1 .entity-card-title')
  await tab('日历')
  await expectOrder([5, 2, 1, 3, 4], '.cal-detail-list .cal-detail-row.layer-task .cal-item-title')

  await tab('表格')
  await openMenu()
  await button('恢复默认').click()
  await closeMenu()
  const header = (name) => button(name, panel.locator('thead'))
  const table = 'tbody .task-title'
  const primary = panel.locator('th[aria-sort]')
  assert.equal(await primary.getAttribute('aria-sort'), 'ascending')
  await header('计划日期').click()
  assert.equal(await primary.getAttribute('aria-sort'), 'descending')
  await header('优先级').click()
  await header('待办标题').click({ modifiers: ['Shift'] })
  assert.equal(await primary.getAttribute('aria-sort'), 'ascending')
  await primary.getByText('优先级').waitFor()
  await panel.locator('th[data-sort-level="2"]').getByText('待办标题').waitFor()
  await expectOrder([2, 3, 5, 6, 7, 4, 1], table)
  await header('待办标题').click({ modifiers: ['Shift'] })
  await expectOrder([7, 6, 5, 3, 2, 4, 1], table)
  await tab('列表')
  await expectOrder([7, 6, 5, 3, 2, 4, 1])
  await tab('表格')
  await header('待办标题').click()
  await expectOrder(all, table)
  await tab('列表')

  await openMenu()
  await button('手动排序').click()
  await closeMenu()
  await expectOrder(all)
  const projectFilter = page.getByLabel('筛选项目', { exact: true })
  await projectFilter.selectOption(first.id)
  await expectOrder([1, 3, 5, 7])
  await panel.locator('.task-reorder-grip').first().press('Alt+ArrowDown')
  await expectOrder([3, 1, 5, 7])
  await projectFilter.selectOption('all')
  const manualOrder = [3, 2, 1, 4, 5, 6, 7]
  await expectOrder(manualOrder)
  await page.reload()
  await expectOrder(manualOrder)
  const grips = panel.locator('.task-reorder-grip')
  await grips.first().dragTo(grips.nth(2), { steps: 10 })
  await expectOrder([2, 1, 3, 4, 5, 6, 7])
  await grips.nth(2).click()
  await button('移到最前', page.getByRole('dialog', { name: '移动待办' })).click()
  await expectOrder(manualOrder)

  // Change projects directly to catch preferences leaking across route changes.
  async function visitProject(project) {
    await page.goto(url + '/#project/' + project.id)
    await page.getByRole('heading', { name: project.title, exact: true }).waitFor()
  }
  await visitProject(first)
  await openMenu()
  assert.equal(await button('倒序检查').count(), 0)
  assert.ok(await button('恢复默认').isDisabled())
  await button('高优先级在前').click()
  await closeMenu()
  await expectOrder([3, 5, 1, 7])
  await visitProject(second)
  await openMenu()
  assert.ok(await button('恢复默认').isDisabled())
  await field('添加排序条件').selectOption('title')
  await field('待办标题排序方向').selectOption('desc')
  await closeMenu()
  await expectOrder([6, 4, 2])
  await visitProject(first)
  await expectOrder([3, 5, 1, 7])
  await page.goto(url + '/#tasks')
  await page.getByLabel('搜索待办', { exact: true }).waitFor()
  await expectOrder(manualOrder)
  await openMenu()
  await button('倒序检查').click()
  await expectOrder(savedOrder)
  await button('删除排序方案 倒序检查').click()
  await button('确认删除').click()
  await closeMenu()
  await page.reload()
  await expectOrder(savedOrder)
  await openMenu()
  assert.equal(await button('倒序检查').count(), 0)
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await trigger.evaluate((el) => el === document.activeElement))
  await page.setViewportSize({ width: 320, height: 568 })
  await openMenu()
  await button('智能排序').click()
  const addRule = field('添加排序条件')
  const remaining = await addRule.locator('option:enabled').evaluateAll((nodes) => nodes.map((n) => n.value))
  for (const key of remaining) await addRule.selectOption(key)
  assert.equal(await menu.locator('.ts-rules li').count(), 14)
  assert.ok(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth && el.offsetHeight <= innerHeight))
  await closeMenu()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  assert.deepEqual(errors, [])
  console.log('待办排序通过 · 组合规则、方案持久化、七视图、Shift 表头、筛选后手动排序、项目隔离')
} catch (e) {
  if (page) await page.screenshot({ path: '.local/task-sort-failed.png' }).catch(() => {})
  throw e
} finally {
  await browser?.close()
  if (server) {
    await app.locals.closeAgents()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  }
  await close()
}
