// Real local media, Web Audio and a disposable DB. UI_ENGINE=webkit selects WebKit.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright-core'
import { tx } from '../server/db.mjs'
import { manageMeeting } from '../server/meetings.mjs'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'

const { pool, close } = await fixture()
const server = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  listModels: async () => [],
}).listen(0, '127.0.0.1')
let browser, page
const engine = process.env.UI_ENGINE || 'chrome'
const errors = []
try {
  await once(server, 'listening')
  await mkdir('.local', { recursive: true })
  const url = 'http://127.0.0.1:' + server.address().port
  browser =
    engine === 'webkit'
      ? await webkit.launch({ executablePath: process.env.UI_EXECUTABLE })
      : await chromium.launch({ channel: 'chrome' })
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 1366, height: 900 },
    reducedMotion: 'reduce',
  })
  page = await context.newPage()
  page.setDefaultTimeout(8500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push([res.status(), res.url()])
  })
  await page.addInitScript(() => {
    // Meter final output instead of relying on the player's UI or play promise.
    const meters = new Map()
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (target, ...rest) {
      if (target === this.context.destination) {
        const meter = this.context.createAnalyser()
        meters.set(this.context, meter)
        connect.call(this, meter)
      }
      return connect.call(this, target, ...rest)
    }
    const makeMedia = AudioContext.prototype.createMediaElementSource
    AudioContext.prototype.createMediaElementSource = function (el) {
      window.song = el
      window.engine = this
      return makeMedia.call(this, el)
    }
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.loop && this.buffer?.duration > 20) window.engine = this.context
      return start.apply(this, args)
    }
    window.level = () => {
      const meter = meters.get(window.engine)
      if (!meter || window.engine.state === 'closed') return 0
      const samples = new Float32Array(meter.fftSize)
      meter.getFloatTimeDomainData(samples)
      return Math.max(...samples)
    }
  })
  const click = async (name, scope = page) => scope.getByRole('button', { name, exact: true }).click()
  const pop = page.locator('dialog.fm-library')
  const overlay = page.locator('.focus-overlay')
  const audible = () => page.waitForFunction(() => window.level() > 0.0001)
  const silent = () =>
    page.waitForFunction(() => window.level() === 0 && (!window.song || window.song.paused))
  const shot = async (name) => {
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          'html,dialog,.fm-panel,.fm-list,.fm-lanes,.fm-compact,.focus-card,.focus-overlay',
        ),
      ]
        .filter((el) => el.scrollWidth > el.clientWidth + 2)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
    )
    assert.deepEqual(overflow, [])
    await page.screenshot({ path: '.local/fm-' + engine + '-' + name + '.png', animations: 'disabled' })
  }
  await page.goto(url + '/#focus')
  const launch = page.locator('main.page-focus')
  await click('选择专注音乐', launch)
  await shot('library')
  assert.equal(await page.evaluate(() => !!window.engine), false)
  await click('书页里的银杏', pop)
  await audible()
  await click('收藏书页里的银杏', pop)
  await click('下一首', pop)
  await page.waitForFunction(() => window.song.src.endsWith('ac-ink.m4a') && window.song.currentTime > 0)
  await click('上一首', pop)
  await pop.getByLabel('搜索全部声音').fill('白噪音')
  await click('白噪音', pop)
  await click('移除音乐', pop)
  await page.waitForFunction(() => window.song.paused && !window.song.src)
  await audible()
  await click('清空搜索', pop)
  await pop.locator('.fm-tabs button').nth(2).click()
  await click('雨窗钢琴', pop)
  await pop.getByLabel('音乐音量').fill('36')
  await pop.getByLabel('环境声音量').fill('16')
  await pop.getByLabel('音乐播放顺序').selectOption('repeat')
  await page.waitForFunction(() => window.song.loop && window.song.currentTime > 0 && window.level() > 0.0001)
  await pop.locator('button[aria-label="晨光巴赫"]').click()
  await page.waitForFunction(() => window.song.src.endsWith('bach-01.m4a') && window.song.currentTime > 0)
  await pop.locator('.fm-list').evaluate((el) => {
    for (const title of ['雨夜自习室', '竹林听泉', '雨窗钢琴'])
      el.querySelector('button[aria-label="' + title + '"]').click()
  })
  await page.waitForFunction(
    () =>
      window.song.src.endsWith('ac-pressed-leaves.m4a') &&
      window.song.currentTime > 0 &&
      window.level() > 0.0001,
  )
  await shot('mix')
  await page.setViewportSize({ width: 375, height: 700 })
  await shot('small')
  await page.keyboard.press('Escape')
  await pop.waitFor({ state: 'detached' })
  await silent()
  await page.setViewportSize({ width: 1366, height: 900 })
  await shot('launcher')
  await page.reload()
  await click('选择专注音乐', launch)
  assert.equal(await pop.getByLabel('音乐音量').inputValue(), '36')
  assert.equal(await pop.getByLabel('环境声音量').inputValue(), '16')
  assert.equal(await pop.getByLabel('音乐播放顺序').inputValue(), 'repeat')
  await pop.getByRole('button', { name: '取消收藏书页里的银杏' }).waitFor()
  await click('完成', pop)
  await click('严格', launch)
  await click('开始专注', launch)
  await overlay.waitFor()
  await audible()
  await shot('running')
  const peer = await page.context().newPage()
  await peer.goto(url + '/#today')
  await peer.locator('.focus-overlay').waitFor()
  assert.equal(
    await peer.evaluate(
      () => performance.getEntriesByType('resource').filter((r) => r.name.includes('/focus-audio/')).length,
    ),
    0,
  )
  await peer.close()
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, {
      op: 'create',
      changes: { title: '录音避让', consentConfirmed: true, status: 'recording' },
    }),
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await silent()
  await tx(pool, (db) =>
    manageMeeting(db, {
      op: 'update',
      id: meeting.id,
      version: meeting.version,
      changes: { status: 'completed' },
    }),
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await audible()
  await click('暂停', overlay)
  await silent()
  await click('继续', overlay)
  await audible()
  await click('选择专注音乐', overlay)
  await pop.getByLabel('音乐播放顺序').selectOption('sequence')
  await page.waitForFunction(() => !window.song.loop && window.song.readyState >= 2)
  await page.evaluate(() => {
    window.song.currentTime = window.song.duration - 0.4
  })
  await page.waitForFunction(() => window.song.src.endsWith('ac-ink.m4a') && window.song.currentTime > 0)
  await click('完成', pop)
  await pool.query(
    `UPDATE focus_sessions SET "phaseEndsAt"=now()+interval '3 seconds', "resumedAt"=now()-interval '1497 seconds', version=version+1 WHERE status='running'`,
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await overlay.getByText('本轮完成', { exact: false }).waitFor()
  await silent()
  await click('进入休息', overlay)
  await overlay.getByText(/短休息/).waitFor()
  await silent()
  await click('选择专注音乐', overlay)
  await pop.getByLabel('休息时继续').check()
  await audible()
  await click('完成', pop)
  await click('跳过休息', overlay)
  await overlay.getByText(/番茄专注/).waitFor()
  await click('关闭专注音乐', overlay)
  await silent()
  await click('播放专注音乐', overlay)
  await audible()
  await click('结束并结算', overlay)
  await overlay.waitFor({ state: 'detached' })
  await silent()
  await page.goto(url + '/#focus')
  await click('自由正计时', launch)
  await click('严格', launch)
  await click('开始专注', launch)
  await overlay.waitFor()
  await audible()
  await click('取消专注', overlay)
  await click('确认取消', overlay)
  await overlay.waitFor({ state: 'detached' })
  await silent()
  assert.deepEqual(errors, [])
  console.log(engine, 'focus audio OK')
} catch (error) {
  console.error(
    errors,
    await page?.evaluate(() => [
      location.hash,
      window.engine?.state,
      window.level?.(),
      window.song?.src,
      window.song?.paused,
      window.song?.currentTime,
      document.querySelector('.fm-bottom')?.innerText,
    ]),
  )
  await page?.screenshot({ path: '.local/fm-' + engine + '-error.png' })
  throw error
} finally {
  await browser?.close()
  server.close()
  await close()
}
