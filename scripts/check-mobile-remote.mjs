import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const token = 'remote-browser-token-012345678901234567890123456789'
let server
let browser
try {
  server = appFor(pool, { mobileToken: token, permissions: async () => ({ status: 'granted' }) }).listen(0, '0.0.0.0')
  await once(server, 'listening')
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const base = 'http://0.0.0.0:' + server.address().port
  await page.goto(base + '/?mobileToken=' + token + '#today', { waitUntil: 'domcontentloaded' })
  await page.locator('.overview').waitFor({ timeout: 15000 })
  assert.equal(await page.evaluate(() => location.search), '')
  assert.equal(await page.evaluate(() => localStorage.getItem('soulstack.mobile.token')), token)
  const quick = page.getByLabel('快速添加待办', { exact: true })
  await quick.fill('移动入口任务')
  await quick.press('Enter')
  await page.getByText('移动入口任务', { exact: true }).waitFor()
  const blocked = await page.evaluate(async () => (await fetch('/api/db/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })).status)
  assert.equal(blocked, 403)
  console.log('移动入口浏览器验收通过：扫码式令牌进入、状态读取、待办写入、危险接口拦截')
} finally {
  await browser?.close()
  if (server) await new Promise((resolve) => server.close(resolve))
  await close()
}
