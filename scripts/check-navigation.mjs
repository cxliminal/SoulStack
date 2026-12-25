import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'
import { defaultDock, dockLimit } from '../shared/dock.mjs'

const { pool, close } = await fixture()
const app = appFor(pool, { permissions: async () => ({ status: 'granted' }) })
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const errors = []
let browser, page
const modal = () => page.locator('.dock-editor')
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const click = (name, scope) => button(name, scope).click()
const port = (key) => page.locator('.dock [data-port="' + key + '"]')
const keys = (s = '.dock a') =>
  page.locator(s).evaluateAll((els) => els.map((el) => el.dataset.port || el.dataset.dockItem))
const shot = (name) => page.screenshot({ path: '.local/navigation-' + name + '.png', animations: 'disabled' })
const open = async (context = false) => {
  if (context) await port('launcher').click({ button: 'right' })
  else {
    await click('更多功能')
    await click('自定义导航')
  }
  await modal().waitFor()
}
const save = async () => {
  await click('保存导航')
  await modal().waitFor({ state: 'hidden' })
}
async function resize(width, height) {
  await page.setViewportSize({ width, height })
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  )
  await page.evaluate(() =>
    Promise.all(
      document
        .querySelector('.dock')
        .getAnimations()
        .map((a) => a.finished.catch(() => {})),
    ),
  )
  const issues = await page.evaluate(() => {
    const issues = []
    const box = (sel) => document.querySelector(sel).getBoundingClientRect()
    const dock = box('.dock'),
      tools = box('.work-tools'),
      brand = box('.wordmark')
    if (dock.left < 0 || dock.right > innerWidth || dock.top < 0 || dock.bottom > innerHeight + 1)
      issues.push('dock outside ' + JSON.stringify(dock))
    if (dock.top < tools.bottom && (dock.right > tools.left + 1 || dock.left < brand.right - 1))
      issues.push('tools overlap')
    for (const p of document.querySelectorAll('.dock .port')) {
      const b = p.getBoundingClientRect()
      if (b.width < 30 || b.left < dock.left - 1 || b.right > dock.right + 1)
        issues.push('clipped ' + p.dataset.port + ' ' + b.width)
    }
    return issues
  })
  assert.deepEqual(issues, [], width + '×' + height + ' ' + issues.join(','))
}
async function drag(src, dest) {
  const grip = (key) => page.locator('[data-dock-item="' + key + '"] .de-grip')
  const [a, b] = await Promise.all([grip(src).boundingBox(), grip(dest).boundingBox()])
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 16 })
  await page.mouse.up()
}
try {
  await mkdir('.local', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: { width: 1380, height: 850 }, locale: 'zh-CN' })
  page.setDefaultTimeout(4800)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url)
  await port('today').waitFor()
  assert.deepEqual(await keys(), defaultDock)
  const back = button('返回', page.locator('.history-buttons')),
    forward = button('前进', page.locator('.history-buttons'))
  assert.ok((await back.isDisabled()) && (await forward.isDisabled()))
  await port('tasks').click()
  await port('projects').click()
  const mouseSide = (button) =>
    page.evaluate((button) => {
      for (const type of ['mousedown', 'mouseup', 'auxclick']) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button })
        if (document.body.dispatchEvent(event)) throw Error('未接管鼠标侧键 ' + type)
      }
    }, button)
  await page.locator('.project-workspace').waitFor()
  await mouseSide(3)
  await page.waitForURL('**/#tasks')
  await page.locator('.history-buttons button[aria-label="前进"]:enabled').waitFor()
  await mouseSide(4)
  await page.waitForURL('**/#projects')
  await page.locator('.project-workspace').waitFor()
  assert.ok(await forward.isDisabled())
  await mouseSide(4)
  await back.click()
  await page.waitForURL('**/#tasks')
  await forward.click()
  await page.waitForURL('**/#projects')
  await back.click()
  await page.waitForURL('**/#tasks')
  await page.reload()
  await forward.click()
  await page.waitForURL('**/#projects')
  await page.goBack()
  await port('today').click()
  await page.locator('.dock .today.active').waitFor()
  assert.ok(await forward.isDisabled())
  await shot('initial')
  await open()
  const search = modal().getByLabel('搜索可选功能')
  await search.fill('日历')
  assert.equal(await button('固定 日历', modal()).count(), 0)
  assert.equal(await button('取消固定 日历', modal()).count(), 0)
  await search.clear()
  await click('固定 会议')
  await click('上移 会议')
  await click('上移 会议')
  const withMeetings = ['today', 'tasks', 'meetings', 'projects', 'chat']
  await button('编辑 会议').focus()
  await page.keyboard.press('Alt+ArrowUp')
  assert.deepEqual(await keys('[data-dock-item]'), ['today', 'meetings', 'tasks', 'projects', 'chat'])
  await page.keyboard.press('Alt+ArrowDown')
  assert.deepEqual(await keys('[data-dock-item]'), withMeetings)
  await click('固定 笔记')
  await click('上移 笔记')
  await drag('notes', 'today')
  assert.deepEqual(await keys('[data-dock-item]'), ['notes', ...withMeetings])
  await drag('notes', 'meetings')
  assert.deepEqual(await keys('[data-dock-item]'), [
    'today',
    'tasks',
    'meetings',
    'notes',
    'projects',
    'chat',
  ])
  await drag('notes', 'today')
  await click('编辑 笔记')
  await page.getByLabel('显示名称').fill('灵感本')
  await click('图标 书签')
  await shot('editor')
  await save()
  await port('tasks').click()
  await page.getByLabel('筛选状态').selectOption('delayed')
  const checkCalendar = async () => {
    await page.locator('.page-tasks [data-task-view=calendar] .cal-grid').waitFor()
    assert.deepEqual(await keys(), ['notes', ...withMeetings])
    assert.deepEqual(await keys('.dock a[aria-current=page]'), ['tasks'])
  }
  await page.getByRole('tab', { name: '日历', exact: true }).click()
  await checkCalendar()
  assert.equal(await page.getByLabel('筛选状态').inputValue(), 'delayed')
  await page.getByRole('tab', { name: '列表', exact: true }).click()
  await page.locator('.page-tasks [data-task-view=list]').waitFor()
  assert.equal(await page.getByLabel('筛选状态').inputValue(), 'delayed')
  await page.goto(url + '/#calendar')
  await checkCalendar()
  const entry = port('notes')
  assert.equal(await entry.getAttribute('aria-label'), '灵感本')
  await entry.locator('svg.lucide-bookmark').waitFor()
  await entry.click()
  await page.getByText('写下第一篇笔记').waitFor()
  assert.equal(await entry.getAttribute('aria-current'), 'page')
  await page.reload()
  await entry.waitFor()
  await entry.focus()
  await page.keyboard.press('ArrowRight')
  assert.ok(await port('today').evaluate((el) => el === document.activeElement))
  await open(true)
  await click('移除 待办')
  await page.getByLabel('搜索可选功能').fill('人脉字段')
  await page.getByLabel('搜索可选功能').press('Enter')
  await page.getByLabel('搜索可选功能').clear()
  await click('固定 学习')
  await click('固定 人脉')
  assert.ok(await button('固定 深度专注').isDisabled())
  await click('编辑 今天')
  await page.getByLabel('显示名称').fill('工作和生活的每日安排')
  await save()
  const full = ['notes', 'today', 'meetings', 'projects', 'chat', 'person-fields', 'learning', 'people']
  assert.equal(full.length, dockLimit)
  assert.deepEqual(await keys(), full)
  for (const [w, h] of [
    [1440, 900],
    [1152, 740],
    [960, 750],
    [861, 730],
    [860, 720],
    [780, 1024],
    [740, 360],
    [540, 370],
    [375, 749],
    [320, 660],
  ]) {
    await resize(w, h)
    if ([1440, 861, 740, 320].includes(w)) await shot('w' + w)
  }
  assert.deepEqual(await keys(), full.slice(0, 5))
  await click('更多功能')
  const remaining = page.locator('.dock-overflow a')
  assert.deepEqual(await remaining.evaluateAll((links) => links.map((a) => a.hash.slice(1))), full.slice(5))
  await click('自定义导航')
  await modal().waitFor()
  await shot('narrow')
  assert.ok(
    await modal().evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth && el.querySelector('.de-content').scrollWidth <= el.clientWidth,
    ),
  )
  await click('恢复默认')
  await click('取消')
  await resize(1280, 760)
  assert.deepEqual(await keys(), full)
  await open(true)
  await modal().getByRole('checkbox').check()
  await save()
  await page.reload()
  await page.locator('.shell.compact .dock').waitFor()
  assert.equal(await entry.locator('.port-label').isVisible(), false)
  await click('更多功能')
  await click('紧凑导航')
  await page.locator('.shell:not(.compact) .dock').waitFor()
  await click('关闭菜单')
  await open(true)
  await click('移除 笔记')
  const other = await browser.newPage({ locale: 'zh-CN' })
  other.setDefaultTimeout(5200)
  await other.goto(url)
  await click('更多功能', other)
  await click('自定义导航', other)
  await click('恢复默认', other)
  await click('保存导航', other)
  await other.locator('.dock-editor').waitFor({ state: 'hidden' })
  await other.close()
  await page.bringToFront()
  if (await button('保存导航').isEnabled()) await click('保存导航').catch(() => {})
  await button('载入最新设置').waitFor({ timeout: 8000 })
  assert.ok(await button('保存导航').isDisabled())
  await click('载入最新设置')
  assert.deepEqual(await keys('[data-dock-item]'), defaultDock)
  for (const name of ['今天', '待办', '项目', '对话']) await click('移除 ' + name)
  await save()
  assert.deepEqual(await keys(), [])
  await open()
  await click('恢复默认')
  await save()
  assert.deepEqual(await keys(), defaultDock)
  assert.deepEqual(errors, [])
  console.log('导航通过 · 多窗口、拖动、键盘、改名换图标、紧凑、手机溢出、空导航和恢复默认')
} catch (e) {
  console.error('errors', errors)
  if (page) await shot('failed').catch(() => {})
  throw e
} finally {
  await browser?.close()
  await app.locals.closeAgents()
  server.closeAllConnections()
  await server[Symbol.asyncDispose]()
  await close()
}
