// End-to-end against a disposable first-party server and a loopback provider.
// The challenge image is a fixture, audio is silence and no external account is used.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { readFile, mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { chromium, webkit, firefox } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'

function silence() {
  const buf = Buffer.alloc(44 + 16000 * 12)
  buf.write('RIFF')
  buf.writeUInt32LE(buf.length - 8, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(8000, 24)
  buf.writeUInt32LE(16000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(buf.length - 44, 40)
  return buf
}
const { pool, close } = await fixture()
const errors = [],
  requests = []
const challenge = await readFile('public/icons/soulstack-192.png')
let mode = 'normal',
  polls = 0
const gateway = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const path = url.pathname
  requests.push({ path, cookie: req.headers.cookie || '' })
  const json = (data) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(data))
  }
  if (path.startsWith('/login/qrcode/')) {
    res.setHeader('Set-Cookie', 'qrid=fixture; Path=/; HttpOnly')
    return json({
      data: { image: '/challenge.png', uuid: 'client-test' },
      expiresIn: mode === 'expire' ? 1 : 28,
    })
  }
  if (path === '/challenge.png') {
    res.setHeader('Content-Type', 'image/png')
    return res.end(challenge)
  }
  if (path === '/login/status') {
    polls++
    if (polls === 1) return json({ code: 200, data: { status: 'scanned' } })
    res.setHeader('Set-Cookie', 'access=server-only; Path=/; HttpOnly')
    return json({ code: 200, data: { status: 'success' } })
  }
  if (path === '/search')
    return json({
      data: { list: [{ id: 'm1', name: '授权测试音频', artist: '本地测试', url: '/silence.wav' }] },
    })
  if (path === '/silence.wav') {
    res.setHeader('Content-Type', 'audio/wav')
    return res.end(silence())
  }
  if (path === '/lyric') return json({ lrc: '[00:00.00]测试起点\n[00:06.00]测试终点' })
  if (path === '/rest/ping.view') return json({ 'subsonic-response': { status: 'ok' } })
  if (path === '/rest/search3.view')
    return json({ 'subsonic-response': { searchResult3: { song: [{ id: 'n1', title: '自有库测试文件' }] } } })
  res.statusCode = 404
  res.end()
}).listen(0, '127.0.0.1')
await once(gateway, 'listening')
const address = 'http://127.0.0.1:' + gateway.address().port
const paired = process.env.MUSIC_PAIRED === '1'
const mobileToken = paired ? randomUUID() + randomUUID() : ''
const app = appFor(pool, {
  mobileToken,
  permissions: async () => ({ status: 'granted' }),
  listModels: async () => [],
  model: async () => {
    throw Error('Offline fallback')
  },
})
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser, page
const engine = process.env.UI_ENGINE || 'chrome'
const out = process.env.MUSIC_SHOTS
const screenshot = async (name) => {
  if (out) {
    await mkdir(out, { recursive: true })
    await page.screenshot({ path: out + '/' + name + '.png', fullPage: name.includes('full') })
  }
}
try {
  const base = 'http://127.0.0.1:' + server.address().port
  const installed = await fetch(base + '/api/modules', {
    method: 'POST',
    headers: { 'X-Soul-Stack': 'local', 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'install', moduleId: 'music-player' }),
  })
  assert.equal(installed.status, 200)
  browser =
    engine === 'chrome'
      ? await chromium.launch({
          channel: 'chrome',
          args: paired
            ? ['--host-resolver-rules=MAP mobile.soulstack.test 127.0.0.1', '--no-proxy-server']
            : [],
        })
      : await { webkit, firefox }[engine].launch({ executablePath: process.env.UI_EXECUTABLE })
  page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(9000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('https://**/*', (route) => route.abort())
  const entry = paired
    ? 'http://mobile.soulstack.test:' + server.address().port + '/?mobileToken=' + mobileToken + '#today'
    : base + '/#music'
  if (paired) {
    await page.route('**/api/weather/location', (route) => route.fulfill({ json: {} }))
    await page.setViewportSize({ width: 390, height: 844 })
  }
  await page.goto(entry, { waitUntil: 'domcontentloaded' })
  if (paired) {
    await page.waitForFunction(() => localStorage.getItem('soulstack.mobile.snapshot.v1'))
    await page.locator('.folia-home-card').click()
    assert.equal(await page.evaluate(() => location.search), '')
  }
  const button = (name, parent = page) => parent.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: '连接在线音源' })
  const start = button('打开音源设置')
  const search = page.getByLabel('搜索曲库')
  const submit = button('获取二维码', dialog)
  const url = dialog.getByLabel('服务地址')
  await page.locator('.mp-shell').waitFor()
  await screenshot('desktop-full')
  await start.click()
  await button('QQ 音乐', dialog).click()
  await url.fill(address)
  await submit.click()
  await dialog.getByAltText('QQ 音乐扫码二维码').waitFor()
  await screenshot('qr')
  await button('酷狗', dialog).click()
  assert.equal(await url.inputValue(), '')
  assert.equal(await dialog.locator('img').count(), 0)
  await url.fill(address)
  await submit.click()
  await dialog.getByAltText('酷狗扫码二维码').waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await page.waitForTimeout(2150)
  assert.equal(polls, 0, '切换音源或关闭后仍在轮询')
  await start.click()
  await button('酷狗', dialog).click()
  await url.fill(address)
  mode = 'expire'
  await submit.click()
  await dialog.getByText(/二维码已过期/).waitFor()
  assert.equal(polls, 0)
  mode = 'normal'
  await button('QQ 音乐', dialog).click()
  await url.fill(address)
  await submit.click()
  await dialog.getByText('已扫码，等待确认').waitFor()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(polls, 2)
  await search.fill('测试')
  const row = page.locator('.mp-track-row').filter({ hasText: '授权测试音频' })
  await row.waitFor()
  await button('加入播放队列', row).click()
  await button('播放', row).click()
  await page.waitForFunction(() => !document.querySelector('.mp-shell audio')?.paused)
  await page.locator('.mp-hero h2').filter({ hasText: '授权测试音频' }).waitFor()
  const currentRow = page.locator('.mp-queue-row.is-current')
  await currentRow.getByText('正在播放', { exact: true }).waitFor()
  await button('暂停授权测试音频', currentRow).click()
  await currentRow.getByText('当前曲目', { exact: true }).waitFor()
  await button('播放授权测试音频', currentRow).click()
  await currentRow.getByText('正在播放', { exact: true }).waitFor()
  await button('歌词舞台', page.locator('.mp-hero')).click()
  await button('测试终点').click()
  await page.waitForFunction(() => document.querySelector('audio').currentTime >= 5.99)
  if (paired) {
    assert.ok(await page.evaluate(() => document.querySelector('audio').currentSrc.startsWith('blob:')))
  }
  const stage = page.getByRole('dialog', { name: '沉浸式歌词舞台' })
  await stage.locator('button[aria-current=true]').filter({ hasText: '测试终点' }).waitFor()
  await button('暂停', stage).click()
  await button('播放', stage).waitFor()
  await screenshot('lyrics')
  const originalSize = page.viewportSize()
  for (const [width, height] of [[320, 568], [568, 320], [844, 390], [1366, 768]]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    const visible = await stage.evaluate((el) => {
      const rect = (selector) => el.querySelector(selector).getBoundingClientRect()
      const line = rect('.mp-stage-lyrics button[aria-current=true]')
      const bar = rect('.mp-stage-bar')
      const text = rect('.mp-stage-lyrics')
      return el.matches(':modal') && el.contains(document.activeElement) &&
        line.top >= text.top - 1 && line.bottom <= text.bottom + 1 &&
        line.left >= 0 && line.right <= innerWidth + 1 &&
        text.bottom < bar.top && bar.bottom <= innerHeight + 1 &&
        bar.left >= 0 && bar.right <= innerWidth + 1
    })
    assert.ok(visible, `歌词行与播放控制应同时可操作 ${width}×${height}`)
    if (width === 844) await screenshot('landscape-lyrics')
  }
  await page.setViewportSize(originalSize)
  await page.keyboard.press('Escape')
  await stage.waitFor({ state: 'detached' })
  for (const path of ['/search', '/lyric', '/silence.wav']) {
    const request = requests.find((r) => r.path === path)
    assert.match(request?.cookie || '', /access=server-only/, path)
    assert.doesNotMatch(request.cookie, /HttpOnly|Path=/)
  }
  await button('酷狗', page.locator('.mp-tabs')).click()
  await page.getByText(/请先在音源设置中连接当前服务/).waitFor()
  assert.equal(requests.filter((r) => r.path === '/search').length, 1)
  await page.locator('.mp-queue-list').getByText('授权测试音频').waitFor()
  await start.click()
  await button('Navidrome', dialog).click()
  await url.fill(address)
  await dialog.getByLabel('Navidrome API Key').fill('fake-private-credential')
  await button('连接', dialog).click()
  await page.locator('.mp-track-list').getByText('自有库测试文件').waitFor()
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    /server-only|fake-private-credential|qrid|client-test/,
  )
  await search.fill('')
  await page.locator('.mp-tabs button').first().click()
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([
      { name: '测试录音.wav', mimeType: 'audio/wav', buffer: silence() },
      {
        name: '测试录音.lrc',
        mimeType: 'text/plain',
        buffer: Buffer.from('[00:00.00]本机标记 A\n[00:04.00]本机标记 B'),
      },
    ])
  await page.locator('.mp-hero h2').filter({ hasText: '测试录音' }).waitFor()
  await button('AI 主题', page.locator('.mp-hero')).click()
  await button('本机标记 B').waitFor()
  await page.keyboard.press('Escape')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.mp-track-list').getByText('测试录音', { exact: true }).waitFor()
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const checkWidth = async () =>
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        '横向溢出 ' + width,
      )
    await checkWidth()
    await screenshot(width + '-full')
    await start.click()
    await button('酷狗', dialog).click()
    await url.fill(address)
    await submit.click()
    await dialog.getByAltText('酷狗扫码二维码').waitFor()
    await button('刷新二维码', dialog).scrollIntoViewIfNeeded()
    await screenshot(width + '-qr')
    assert.ok(await dialog.evaluate((n) => n.scrollWidth <= n.clientWidth + 1), '二维码窗口溢出 ' + width)
    await button('取消', dialog).click()
    await checkWidth()
  }
  page.once('dialog', (dialog) => dialog.accept())
  await button('从曲库移除 测试录音').click()
  await page.locator('.mp-track-list').getByText('测试录音', { exact: true }).waitFor({ state: 'detached' })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.mp-track-list').waitFor()
  assert.equal(
    await page.evaluate(
      async () =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open('soulstack-music-library')
          request.onsuccess = () => {
            const db = request.result
            const count = db.transaction('tracks').objectStore('tracks').count()
            count.onsuccess = () => {
              db.close()
              resolve(count.result)
            }
            count.onerror = () => reject(count.error)
          }
          request.onerror = () => reject(request.error)
        }),
    ),
    0,
  )
  const media = 'https://audio.example.test/clip.wav'
  let fetched = 0
  await page.route(media, async (route) => {
    fetched++
    assert.equal(route.request().headers()['x-soulstack-mobile'], undefined)
    assert.equal(route.request().headers().referer, undefined)
    const body = silence()
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || '')
    if (!range) return route.fulfill({ body, contentType: 'audio/wav' })
    const first = Number(range[1])
    const last = Math.min(Number(range[2] || body.length - 1), body.length - 1)
    await route.fulfill({
      body: body.subarray(first, last + 1),
      contentType: 'audio/wav',
      status: 206,
      headers: { 'Content-Range': `bytes ${first}-${last}/${body.length}`, 'Accept-Ranges': 'bytes' },
    })
  })
  await button('添加 URL').click()
  await page.getByLabel('曲名', { exact: true }).fill('用户地址测试')
  const manualUrl = page.getByLabel('音频 URL', { exact: true })
  await manualUrl.fill('http://audio.example.test/clip.wav')
  await button('添加并播放').click()
  assert.ok(await manualUrl.isVisible())
  assert.equal(fetched, 0)
  await manualUrl.fill(media)
  await button('添加并播放').click()
  await page.waitForFunction((src) => {
    const audio = document.querySelector('.mp-shell audio')
    return audio?.currentSrc === src && audio.readyState >= 1
  }, media)
  assert.ok(fetched > 0, '浏览器必须实际加载用户指定的音频')
  assert.deepEqual(errors, [])
  console.log(
    engine +
      ' Folia 通过扫码切换、关闭、过期、确认、凭据隔离、Navidrome、队列、无声播放、LRC 跳转、主题回退、本机文件持久化、HTTPS 无声样本及四种尺寸。',
  )
} catch (error) {
  if (page) {
    await screenshot('failure')
    console.log(
      await page
        .locator('body')
        .innerText()
        .catch(() => '')
        .then((t) => t.slice(0, 320)),
      errors.slice(0, 3),
    )
  }
  throw error
} finally {
  await browser?.close()
  await app.locals.closeAgents?.()
  await server[Symbol.asyncDispose]()
  await gateway[Symbol.asyncDispose]()
  await close()
}
