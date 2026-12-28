// Regression test for recording stability. While a local recorder is active,
// background workspace polling must not repaint the shell every five seconds.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { launchChrome } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { manageMeeting } from '../server/meetings.mjs'
import { fixture } from '../tests/fixture.mjs'
import { tx } from '../server/db.mjs'

process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR = ''
const root = await mkdtemp(join(tmpdir(), 'soulstack-recording-stability-'))
process.env.SOULSTACK_MEETING_AUDIO_DIR = root
const { pool, close } = await fixture()
let browser, server
try {
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, {
      op: 'create',
      changes: { title: '录音页面稳定性', consentConfirmed: true, status: 'recording' },
    }),
  )
  server = appFor(pool, { permissions: async () => ({ status: 'denied' }) }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  browser = await launchChrome({ args: ['--autoplay-policy=no-user-gesture-required'] })
  const context = await browser.newContext({
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    serviceWorkers: 'block',
    hasTouch: true,
  })
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext()
      const source = ctx.createOscillator()
      const destination = ctx.createMediaStreamDestination()
      source.connect(destination)
      source.start()
      await ctx.resume()
      return destination.stream
    }
    window.__pageLifecycle = { pageshow: 0, load: 0 }
    addEventListener('pageshow', () => window.__pageLifecycle.pageshow++)
    addEventListener('load', () => window.__pageLifecycle.load++)
  })
  const page = await context.newPage()
  page.setDefaultTimeout(7500)
  let stateRequests = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/state')) stateRequests++
  })
  await page.goto(base + '/#meetings/' + meeting.id)
  await page.getByText('录音页面稳定性', { exact: true }).first().waitFor()
  await page.getByRole('button', { name: '开启麦克风与实时转写' }).click()
  await page.locator('.recording-status').filter({ hasText: '录音中' }).waitFor()
  await page.goto(base + '/#tasks')
  await page.locator('main.page-tasks').waitFor()
  const baseline = stateRequests
  const lifecycle = await page.evaluate(() => ({ ...window.__pageLifecycle }))
  await page.waitForTimeout(6200)
  assert.equal(stateRequests, baseline, '录音期间不应触发后台 /api/state 轮询')
  assert.deepEqual(await page.evaluate(() => window.__pageLifecycle), lifecycle, '录音期间不应刷新文档')
  assert.equal(await page.locator('.media-dock').count(), 1)
  const desktop = page.viewportSize()
  for (const width of [540, 568, 667, 812, 844]) {
    await page.setViewportSize({ width, height: 375 })
    const fits = await page.locator('.workbar').evaluate((bar) => {
      const visible = (target) => {
        const { x, y, width, height } = target.getBoundingClientRect()
        return (
          x >= 0 &&
          x + width <= innerWidth &&
          target.contains(document.elementFromPoint(x + width / 2, y + height / 2))
        )
      }
      const dock = bar.querySelector('.dock')
      return (
        document.documentElement.scrollWidth <= innerWidth + 1 &&
        dock.scrollWidth <= dock.clientWidth + 1 &&
        visible(bar.querySelector('.recording-status')) &&
        visible(bar.querySelector('.appearance-trigger'))
      )
    })
    assert.ok(fits, width + 'px 触屏横向录音时，录音入口、导航和外观按钮应同时可用')
  }
  await page.setViewportSize(desktop)
  await page.route('**/assets/chat-*.js', (route) => route.fulfill({ status: 404, body: '' }))
  await page.goto(base + '/#chat')
  await page.locator('main.page-chat .page-error').waitFor()
  await page.locator('.recording-status').filter({ hasText: '录音中' }).waitFor()
  assert.equal(await page.locator('.media-dock').count(), 1)
  assert.equal(stateRequests, baseline, '其他页面加载失败时不得刷新录音所在的窗口')
  console.log('✓ 录音期间工作区不轮询、不刷新文档，悬浮录音条保持稳定')
} finally {
  await browser?.close()
  server?.close()
  await close()
  await rm(root, { recursive: true, force: true })
}
