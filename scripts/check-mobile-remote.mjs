import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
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
  browser = await chromium.launch({
    channel: 'chrome',
    args: ['--host-resolver-rules=MAP mobile.soulstack.test 127.0.0.1', '--no-proxy-server'],
  })
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  await page.route('https://**/*', (route) => route.abort())
  await page.route('**/api/weather/location', (route) => route.fulfill({ json: {} }))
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
  const base = 'http://mobile.soulstack.test:' + server.address().port
  await page.goto(base + '/?mobileToken=' + token + '#today', { waitUntil: 'domcontentloaded' })
  await page.locator('.overview').waitFor({ timeout: 15000 })
  assert.equal(await page.evaluate(() => location.search), '')
  assert.equal(await page.evaluate(() => localStorage.getItem('soulstack.mobile.token')), token)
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
  await page.goto(base + '/?source=test&mobileToken=' + randomUUID() + '#today', {
    waitUntil: 'domcontentloaded',
  })
  await page.getByText(/移动设备配对已失效/).waitFor({ timeout: 10000 })
  assert.equal(await page.getByText('移动入口任务', { exact: true }).count(), 0)
  assert.equal(await page.evaluate(() => localStorage.getItem('soulstack.mobile.snapshot.v1')), null)
  assert.equal(await page.evaluate(() => location.search), '?source=test')
  await page.getByRole('button', { name: '连接设置', exact: true }).click()
  assert.equal(await page.evaluate(() => window.openedSettings), 'open')
  console.log('移动入口通过配对、状态、布局同步、待办写入、接口限制、过期快照清理和原生连接设置检查')
} finally {
  await browser?.close()
  if (server) await new Promise((resolve) => server.close(resolve))
  await close()
}
