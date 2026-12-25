// Walk the installed extension as a user. Use a stub transport to avoid visiting any media website.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

const scratch = await mkdtemp(join(tmpdir(), 'ss-media-browser-'))
process.env.SOULSTACK_DBSTUDIO_KEY_FILE = join(scratch, 'key')
const { pool, close } = await fixture()
const errors = [],
  calls = [],
  revealed = []
let browser,
  server,
  app,
  page,
  installed = false
try {
  const mediaOptions = {
    inspect: async () => ({
      ready: installed,
      canSetup: !installed,
      directory: '/Downloads/SoulStack',
      versions: {
        python: installed ? '3.13' : '',
        ytdlp: installed ? '2026' : '',
        gallery: installed ? '1.32' : '',
        ffmpeg: '7',
        ffprobe: '7',
      },
    }),
    setup: async () => {
      installed = true
      return mediaOptions.inspect()
    },
    reveal: async (path) => {
      revealed.push(path)
      return { ok: true }
    },
    run: async ({ operation, options, onEvent, signal }) => {
      if (operation === 'probe')
        return {
          title: '本地样片',
          duration: 180,
          subtitles: ['zh', 'en'],
          automatic: [],
          formats: [
            {
              format_id: '137',
              ext: 'mp4',
              width: 1920,
              height: 1080,
              fps: 60,
              vcodec: 'avc1',
              acodec: 'none',
              filesize: 123000,
            },
            { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'aac' },
          ],
        }
      if (operation === 'validate') return { event: 'validated' }
      calls.push(options)
      if (options.type === 'live') {
        await once(signal, 'abort')
        assert.equal(signal.reason, 'finish')
      }
      if (options.source === 'media' && !options.cursor) {
        onEvent({ event: 'cursor', value: 'next_page+44==' })
        onEvent({ event: 'progress', bytes: 120, total: 500, speed: 23 })
        await once(signal, 'abort')
        return
      }
      onEvent({ event: 'log', text: '文件已保存在本机' })
      onEvent({ event: 'file', kind: 'media', path: '样片/视频.mp4', size: 4321 })
    },
  }
  app = appFor(pool, {
    mediaOptions,
    listModels: async () => [],
    permissions: async () => ({ status: 'granted' }),
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-first-run'] })
  page = await browser.newPage({ viewport: { width: 1380, height: 900 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(7000)
  page.on('pageerror', (e) => errors.push(e.message))
  const btn = (name, p = page) => p.getByRole('button', { name, exact: true })
  const input = (name) => page.locator('.md-compose [name="' + name + '"]')
  const fold = (section) => page.locator('.md-compose [data-section="' + section + '"] summary').click()
  const job = page.locator('.md-job').first()
  const completed = () => job.locator('.md-completed').waitFor()
  await page.goto(url + '/#media-downloads')
  await page.locator('.mod-gate-card').waitFor()
  await page.goto(url + '/#modules')
  const card = page.locator('[data-module-id=media-downloads]')
  await btn('安装模块', card).click()
  await btn('卸载', card).waitFor()
  await page.goto(url + '/#today')
  await btn('更多功能').click()
  await page.locator('.extension-links a[href="#media-downloads"]').click()
  await btn('检查环境').click()
  await btn('安装下载器').click()
  await page.locator('.md-version').filter({ hasText: '3.13' }).waitFor()
  await page.locator('.md-version').first().waitFor()
  assert.equal(await page.locator('.md-version').count(), 5)
  await page.keyboard.press('Escape')
  await btn('组件就绪').waitFor()
  await page.setViewportSize({ width: 1280, height: 800 })
  const box = await btn('开始下载').boundingBox()
  assert.ok(box.y + box.height < 800)
  await btn('打开下载目录').click()
  await page.locator('.md-presets button').filter({ hasText: '提取 MP3' }).click()
  assert.equal(await input('audio').inputValue(), 'mp3')
  await btn('重置').click()
  await input('input').fill('https://example.org/watch?v=demo')
  await btn('解析画质').click()
  await page.locator('.md-formats button').filter({ hasText: '1920 × 1080' }).click()
  assert.ok(await input('height').isDisabled())
  await fold('clip')
  await input('clipFrom').fill('1:00')
  await input('clipTo').fill('2:00')
  await input('precise').check()
  await page.getByText('赞助段', { exact: true }).click()
  await fold('subtitles')
  await input('subs').selectOption('srt')
  await input('embedSubs').check()
  await btn('开始下载').click()
  await completed()
  assert.equal(calls[0].clipFrom, '60')
  assert.equal(calls[0].formatId, '137')
  assert.deepEqual(calls[0].sponsors, ['sponsor'])
  assert.ok(calls[0].embedSubs)
  await job.locator('.md-job-link').click()
  assert.equal(await page.getByRole('button', { name: '发送到视频编码' }).count(), 0)
  await page.locator('.md-result').click()
  await btn('复用设置', page.locator('section.md-details')).click()
  await page.locator('section.md-details').waitFor({ state: 'hidden' })
  assert.deepEqual(revealed, [undefined, '样片/视频.mp4'])
  assert.equal(await input('input').inputValue(), 'https://example.org/watch?v=demo')
  await btn('重置').click()
  await input('input').fill('https://x.com/example')
  await input('source').selectOption('media')
  await input('input').fill('@example')
  await fold('filter')
  await input('filter').fill('height >= 1080')
  await fold('twitter')
  await input('replies').selectOption('self')
  await input('quoted').check()
  await fold('archive')
  await input('pack').selectOption('zip')
  await input('stopAfter').fill('6')
  await btn('选择浏览器').click()
  await input('browser').selectOption('firefox')
  await fold('naming')
  await input('folder').fill('选题/样本')
  for (const width of [1024, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    const oversized = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('.md-layout,.md-compose,.md-queue')]
        .filter((el) => el.scrollWidth > el.clientWidth + 2)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
    )
    assert.deepEqual(oversized, [], '内容超出 ' + width + 'px ' + JSON.stringify(oversized))
  }
  await page.setViewportSize({ width: 1360, height: 800 })
  await btn('开始归档').click()
  await job.locator('progress').waitFor()
  assert.equal(calls[1].url, 'https://x.com/example/media')
  assert.equal(calls[1].browser, 'firefox')
  assert.equal(calls[1].stopAfter, 6)
  assert.equal(calls[1].replies, 'self')
  assert.equal(calls[1].folder, '选题/样本')
  assert.equal(await input('browser').inputValue(), '')
  await btn('取消任务', job).click()
  await btn('从游标续传', job).click()
  await completed()
  assert.equal(calls[2].cursor, 'next_page+44==')
  await btn('重置').click()
  await input('input').fill('https://x.com/i/broadcasts/example')
  await btn('开始录制').click()
  await btn('结束并保存', job).click()
  await completed()
  assert.equal(calls[3].archive, false)
  await job.locator('.md-job-link').click()
  await btn('移除记录').click()
  await btn('确认移除记录').click()
  await page.locator('section.md-details').waitFor({ state: 'hidden' })
  await page.goto(url + '/#modules')
  const encoder = page.locator('[data-module-id=video-encoder]')
  await btn('安装模块', encoder).click()
  await btn('卸载', encoder).waitFor()
  await page.goto(url + '/#media-downloads')
  await job.locator('.md-job-link').click()
  await btn('发送到视频编码').click({ timeout: 4000 })
  await page.locator('#ve-input').waitFor()
  assert.equal(await page.locator('#ve-input').inputValue(), '/Downloads/SoulStack/样片/视频.mp4')
  assert.equal(new URL(page.url()).hash, '#video-encoder')
  await page.goto(url + '/#modules')
  await btn('卸载', card).click()
  await btn('确认卸载模块').click()
  await btn('安装模块', card).waitFor()
  await page.goto(url + '/#media-downloads')
  await page.locator('.mod-gate-card').waitFor()
  assert.deepEqual(errors, [])
  console.log('媒体下载与归档浏览器检查通过，覆盖安装、入口、设置、格式、队列、游标续传、录制、窄屏与卸载。')
} catch (error) {
  if (page) console.error((await page.locator('body').innerText()).slice(-750))
  throw error
} finally {
  await browser?.close()
  if (server) {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
  await app?.locals.closeAgents()
  await close()
  await rm(scratch, { recursive: true, force: true })
}
