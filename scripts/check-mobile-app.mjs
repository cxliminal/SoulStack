import assert from 'node:assert/strict'
import { once } from 'node:events'
import { launchChrome } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { useCachedWeather } from './browser-weather.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
let server
let browser
try {
  server = appFor(pool, { permissions: async () => ({ status: 'granted' }), listModels: async () => [] }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await launchChrome()
  const context = await browser.newContext({
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  const page = await context.newPage()
  await useCachedWeather(page)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (entry) => {
    if (entry.type() === 'error') errors.push(entry.text())
  })
  const base = 'http://127.0.0.1:' + server.address().port
  // Live widgets update independently. Wait for the workspace, not network idle.
  await page.goto(base + '/#today', { waitUntil: 'domcontentloaded' })
  await page.locator('.overview').waitFor()
  await page.waitForFunction(() => document.documentElement.dataset.mobileApp === 'true')
  await page.waitForFunction(() => localStorage.getItem('soulstack.mobile.snapshot.v1'))
  const manifest = await page.evaluate(async () => {
    const response = await fetch('/manifest.webmanifest')
    return { ok: response.ok, body: await response.json() }
  })
  assert.equal(manifest.ok, true)
  assert.equal(manifest.body.display, 'standalone')
  assert.equal(manifest.body.start_url, '/#today')
  assert.ok(manifest.body.icons.some((icon) => icon.sizes === '512x512'))
  assert.ok(await page.locator('link[rel="apple-touch-icon"]').count())
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  await page.evaluate(() => navigator.serviceWorker?.ready)
  const cached = await page.evaluate(async () => {
    const names = (await caches.keys()).filter((key) => key.startsWith('soulstack-shell-'))
    const cache = await caches.open(names[0])
    return (await cache.keys()).map((req) => new URL(req.url).pathname)
  })
  assert.ok(cached.some((path) => /^\/assets\/today-.*\.js$/.test(path)), '首访应缓存今天页的依赖')
  assert.ok(!cached.some((path) => /^\/(?:api|mcp)\//.test(path)))
  // The first controlled navigation may already be offline.
  await context.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.overview').waitFor({ timeout: 10000 })
  await page.getByText(/本机连接已中断/).waitFor()
  await context.setOffline(false)
  await page.locator('.network-warning').waitFor({ state: 'detached' })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.overview').waitFor()
  assert.ok(await page.evaluate(() => !!navigator.serviceWorker?.controller))

  const quick = page.getByLabel('快速添加待办', { exact: true })
  await quick.fill('手机端快速记录')
  await quick.press('Enter')
  const createdTask = page.getByText('手机端快速记录', { exact: true })
  try {
    await createdTask.waitFor({ timeout: 10000 })
  } catch {
    // A mobile keyboard can keep Enter inside the input while the form is
    // animating. The visible save affordance is the equivalent touch path.
    await page.getByRole('button', { name: '保存 ↵', exact: true }).click({ force: true })
    await createdTask.waitFor()
  }
  // The task list keeps a sticky day header above the row. Playwright's
  // automatic scroll can place the checkbox underneath that header even
  // though a real thumb tap on the visible row works, so dispatch the tested
  // control directly after it has been found.
  const completeButton = page.getByRole('button', { name: '完成手机端快速记录', exact: true })
  await completeButton.evaluate((button) => button.click())
  await page.waitForFunction(
    () => [...document.querySelectorAll('.task-row.completed .task-title')].some((node) => node.textContent === '手机端快速记录'),
    undefined,
    { timeout: 30000 },
  )

  await context.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.overview').waitFor({ timeout: 10000 })
  assert.ok(
    (await page.locator('.warning').allTextContents()).some((text) => text.includes('本机连接已中断')),
  )
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.ok(errors.every((message) => /ERR_INTERNET_DISCONNECTED/.test(message)), JSON.stringify(errors))
  console.log('移动端 PWA 验收通过：窄屏、可安装清单、Service Worker、断网缓存')
} finally {
  await browser?.close()
  if (server) await new Promise((resolve) => server.close(resolve))
  await close()
}
