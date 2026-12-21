import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const errors = []
const webhookHits = []
let browser, page, server, mockHook

try {
  // Local mock receiver for Feishu / WeCom / WeChat test sends
  mockHook = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    webhookHits.push({ url: req.url, body: Buffer.concat(chunks).toString('utf8') })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ code: 0, errcode: 0, errmsg: 'ok', success: true }))
  })
  mockHook.listen(0, '127.0.0.1')
  await once(mockHook, 'listening')
  const hookBase = `http://127.0.0.1:${mockHook.address().port}`

  server = appFor(pool, {
    permissions: async () => ({ status: 'granted', detail: '已获得 macOS 通知中心权限' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port

  browser = await chromium.launch({ channel: 'chrome' })
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } })
  page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  await mkdir('.local', { recursive: true })

  // 1. Open Notifications Center
  await page.goto(url + '/#notifications')
  await page.locator('[data-view="notification-channels"]').waitFor()

  // 2. Bind a Feishu Group Webhook channel
  await page.getByRole('button', { name: /绑定新账号/ }).click()
  const form = page.locator('form[aria-label="绑定新通知账号"]')
  await form.waitFor()
  await form.getByRole('button', { name: /飞书 · 群机器人/ }).click()
  await form.getByLabel('通道名称').fill('赢销通工作飞书群')
  await form.getByLabel('适用人群标签').fill('本人 · 工作')
  await form.getByLabel('Webhook 地址').fill(`${hookBase}/feishu`)
  await form.getByLabel('签名密钥（可选）').fill('feishu_demo_secret')
  await form.getByRole('button', { name: '确认绑定账号' }).click()
  await form.waitFor({ state: 'detached' })

  const feishuCard = page.locator('.notif-chan-card', { hasText: '赢销通工作飞书群' })
  await feishuCard.waitFor()

  // 3. Bind a WeChat Push channel (Server酱)
  await page.getByRole('button', { name: /绑定新账号/ }).click()
  await form.waitFor()
  await form.getByRole('button', { name: /微信推送/ }).click()
  await form.getByLabel('微信推送通道').selectOption('serverchan')
  await form.getByLabel('通道名称').fill('我的生活微信')
  await form.getByLabel('适用人群标签').fill('本人 · 生活')
  await form.getByLabel('Server酱 SendKey').fill('SCT_demo_key_12345')
  await form.getByRole('button', { name: '确认绑定账号' }).click()
  await form.waitFor({ state: 'detached' })
  await page.locator('.notif-chan-card', { hasText: '我的生活微信' }).waitFor()

  // 4. Bind a WeCom Webhook channel
  await page.getByRole('button', { name: /绑定新账号/ }).click()
  await form.waitFor()
  await form.getByRole('button', { name: /企业微信 · 群机器人/ }).click()
  await form.getByLabel('通道名称').fill('企微项目提醒机器人')
  await form.getByLabel('适用人群标签').fill('团队协作群')
  await form.getByLabel('Webhook 地址').fill(`${hookBase}/wecom`)
  await form.getByRole('button', { name: '确认绑定账号' }).click()
  await form.waitFor({ state: 'detached' })
  await page.locator('.notif-chan-card', { hasText: '企微项目提醒机器人' }).waitFor()

  // 5. Click "发送测试" on Feishu card -> verify mock server received real HTTP POST!
  await feishuCard.getByRole('button', { name: '发送测试' }).click()
  await feishuCard.locator('.notif-chip.ok', { hasText: '最近测试通过' }).waitFor()
  assert.ok(webhookHits.some((h) => h.url === '/feishu'), '飞书 Webhook 应收到真实测试请求')
  await page.screenshot({ path: '.local/notifications-channels.png', fullPage: false })

  // 6. Switch to Scenario Routing tab, attach WeCom to 定时任务, configure Quiet Hours & capture screenshot
  await page.getByRole('tab', { name: '场景路由与免打扰' }).click()
  await page.locator('[data-view="notification-routes"]').waitFor()
  const autoCard = page.locator('.notif-route-card', { hasText: '定时任务' })
  await autoCard.getByRole('button', { name: /企微项目提醒机器人/ }).click()
  await page.waitForTimeout(150)
  await page.screenshot({ path: '.local/notifications-routes.png', fullPage: false })

  // 7. Switch to Delivery Logs tab -> verify Feishu test log is recorded
  await page.getByRole('tab', { name: /投递日志/ }).click()
  await page.locator('[data-view="notification-logs"] .notif-log-row.sent').first().waitFor()
  await page.screenshot({ path: '.local/notifications-logs.png', fullPage: false })

  // 8. Mobile 375px overflow check
  await page.getByRole('tab', { name: /通道与账号/ }).click()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.waitForTimeout(150)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  assert.equal(overflow, false, '移动端 375px 不应出现水平溢出')

  assert.deepEqual(errors, [], '浏览器不应有控制台错误：' + errors.join('; '))
  console.log('✓ Multi-Channel Notification Center Chrome E2E passed (desktop + mobile)')
} finally {
  if (browser) await browser.close()
  if (server) server.close()
  if (mockHook) mockHook.close()
  await close()
}
