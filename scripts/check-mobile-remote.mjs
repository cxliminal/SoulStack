import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { engine, launchUiBrowser } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const token = randomUUID() + randomUUID()
let server
let browser
try {
  server = appFor(pool, { mobileToken: token, permissions: async () => ({ status: 'granted' }) }).listen(
    0,
    '127.0.0.1',
  )
  await once(server, 'listening')
  const port = server.address().port
  browser = await launchUiBrowser(
    engine === 'chrome'
      ? { args: ['--host-resolver-rules=MAP mobile.soulstack.test 127.0.0.1', '--no-proxy-server'] }
      : { proxy: { server: 'http://127.0.0.1:' + port } },
  )
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: engine !== 'firefox',
    hasTouch: true,
  })
  const page = await context.newPage()
  const errors = []
  context.on('weberror', (event) => errors.push(event.error().message))
  await context.route('https://**/*', (route) => route.abort())
  await context.route('**/api/weather/location', (route) => route.fulfill({ json: {} }))
  await page.addInitScript(() => {
    window.webkit = {
      messageHandlers: {
        soulstackSettings: {
          postMessage: (value) => {
            window.openedSettings = value
          },
        },
      },
    }
  })
  const base = 'http://mobile.soulstack.test:' + port
  await page.goto(base + '/?mobileToken=' + token + '#today', { waitUntil: 'domcontentloaded' })
  await page.locator('.overview').waitFor({ timeout: 15000 })
  assert.equal(await page.evaluate(() => location.search), '')
  assert.equal(await page.evaluate(() => localStorage.getItem('soulstack.mobile.token')), token)
  assert.equal(await page.locator('.dock [href="#chat"], .capture .composer').count(), 0)
  await page.locator('.dock [href="#notes"]').waitFor()
  const clip = page.getByLabel('私密速记', { exact: true })
  await clip.fill('移动端第一行')
  await clip.press('Enter')
  await clip.pressSequentially('ABC')
  const post = page.waitForResponse((r) => r.url().endsWith('/api/notes') && r.request().method() === 'POST')
  await page.getByRole('button', { name: '保存私密速记' }).click()
  const { note } = await (await post).json()
  assert.equal(note.markdown, '移动端第一行\nABC')
  assert.equal(note.agentAllowed, false)
  await page.waitForFunction(() => document.querySelector('.paired-capture textarea')?.value === '')
  await page.getByRole('button', { name: '更多功能', exact: true }).click()
  const library = page.locator('.app-library')
  await library.waitFor()
  assert.equal(await library.locator('a[href="#voice"], a[href="#meetings"], a[href="#chat"]').count(), 0)
  await library.getByRole('link', { name: '深度专注' }).waitFor()
  await library.getByRole('button', { name: '关闭菜单' }).click()
  await page.goto(base + '/#chat/compose')
  await page.getByText(/请在 Mac 上打开/).waitFor()
  await page.getByRole('button', { name: '回到今天' }).click()
  const quick = page.getByLabel('快速添加待办', { exact: true })
  await quick.fill('移动入口任务')
  await quick.press('Enter')
  await page.getByText('移动入口任务', { exact: true }).waitFor()
  const blocked = await page.evaluate(
    async () =>
      (
        await fetch('/api/db/query', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
  )
  assert.equal(blocked, 403)
  await page.getByRole('button', { name: '编辑组件' }).click()
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/home-layout'))
  await page.getByRole('button', { name: '添加组件' }).click()
  await page.getByRole('menuitem', { name: /项目健康/ }).click()
  assert.equal((await saved).status(), 200)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-widget-id="projects"]').waitFor()
  const paired = await page.evaluate(async () => {
    const state = await fetch(new URL('/api/state', location.href))
    return [
      state.status,
      (await state.json()).homeLayout.widgets.some((x) => x.id === 'projects' && x.visible),
    ]
  })
  assert.deepEqual(paired, [200, true])
  // A paired view has a restricted state shape and no access to local agents.
  await page.keyboard.press('Control+k')
  const search = page.getByLabel('全局搜索输入框')
  await search.fill('移动入口')
  const dialog = page.locator('dialog.search-window')
  await dialog.getByText('快捷操作', { exact: true }).waitFor()
  assert.equal(await dialog.getByText('问助手').count(), 0)
  await search.fill('> ')
  await dialog.getByRole('option', { name: /待办日历/ }).waitFor()
  assert.equal(await dialog.getByRole('option', { name: /对话|帮我安排[今明]天/ }).count(), 0)
  await dialog.getByRole('option', { name: /^项目 工作区/ }).click()
  await page.getByRole('button', { name: '项目排序' }).click()
  const sorted = page.waitForResponse((r) => r.url().endsWith('/api/project-order'))
  await page.locator('.project-sort-fields').getByRole('button', { name: '项目名称' }).click()
  assert.equal((await sorted).status(), 200)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.project-sort-trigger[title^="项目名称"]').waitFor()

  // A second tab with the same pairing still shares the workspace. Leave
  // a state response pending there while the first tab changes its pairing.
  const other = await context.newPage()
  const first = other.waitForResponse('**/api/state')
  await other.goto(base + '/?mobileToken=' + token + '#tasks')
  await other.getByText('移动入口任务', { exact: true }).first().waitFor()
  const previous = await (await first).json()
  const pending = other.waitForRequest('**/api/state', { timeout: 5000 })
  const resume = Promise.withResolvers()
  await other.route(
    '**/api/state',
    async (route) => {
      await resume.promise
      await route.fulfill({ json: previous })
    },
    { times: 1 },
  )
  await other.evaluate(() => window.dispatchEvent(new Event('online')))
  await pending
  await page.goto(base + '/?source=test&mobileToken=' + randomUUID() + '#today', {
    waitUntil: 'domcontentloaded',
  })
  await page.getByText(/移动设备配对已失效/).waitFor({ timeout: 10000 })
  assert.equal(await page.getByText('移动入口任务', { exact: true }).count(), 0)
  assert.equal(await page.evaluate(() => localStorage.getItem('soulstack.mobile.snapshot.v1')), null)
  assert.equal(await page.evaluate(() => location.search), '?source=test')
  await page.getByRole('button', { name: '连接设置', exact: true }).click()
  assert.equal(await page.evaluate(() => window.openedSettings), 'open')
  await other.getByRole('heading', { name: '配对信息已更改' }).waitFor({ timeout: 5000 })
  const received = other.waitForResponse('**/api/state', { timeout: 5000 })
  resume.resolve()
  assert.equal((await received).status(), 200)
  await (await received).finished()
  await other.evaluate(() => window.dispatchEvent(new Event('online')))
  const reopen = other.getByRole('button', { name: '重新打开工作区' })
  assert.ok(await reopen.evaluate((el) => el === document.activeElement))
  assert.equal(await other.getByText('移动入口任务', { exact: true }).count(), 0)
  assert.equal(await other.evaluate(() => localStorage.getItem('soulstack.mobile.snapshot.v1')), null)
  await reopen.click()
  await other.getByText(/移动设备配对已失效/).waitFor({ timeout: 10000 })
  assert.equal(await other.evaluate(() => location.hash), '#today')
  assert.deepEqual(errors, [])
  console.log(
    '移动入口通过配对、私密速记、导航、项目排序、布局同步、待办、接口限制、过期快照清理、跨标签页切换和连接设置检查',
  )
} finally {
  await browser?.close()
  if (server) await new Promise((resolve) => server.close(resolve))
  await close()
}
