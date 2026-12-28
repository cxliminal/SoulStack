import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import express from 'express'
import { clientAssets } from '../server/client-assets.mjs'
import { engine, launchUiBrowser } from './ui-browser.mjs'

// Exercise the shipped page with its production CSP and a script-only iframe.
// The host advances a simulated media clock. No audio source or account is used.
const styles = [
  'partita',
  'miro',
  'nebbia',
  'hanabi',
  'machi',
  'tune',
  'sonnet',
  'tempera',
  'lumiere',
  'metaphor',
  'classic',
  'cadenza',
  'fume',
  'tilt',
  'claddagh',
  'monet',
  'pendolo',
  'cappella',
  'diorama',
  'still',
]
const lines = [
  '石阶留住了日光',
  '风从窗边经过',
  '蓝色的信笺',
  '一朵云落在山间',
  '月光在掌心绕了一圈',
  '山雀飞向清晨',
  '旧巷吹来新风',
  '木窗缓缓推开',
  '望见雨后的海',
  '微光铺满整条街',
  '慢慢醒来',
]
const time = (v) => '00:' + v.toFixed(3).padStart(6, '0')
// Leave only 100 ms between the last syllable of line three and line four.
const wordTime = (i, j, length) => (i === 2 && j === length - 1 ? 11.9 : 4 * i + (j * 3.96) / length)
const lyrics = lines
  .map(
    (line, i) =>
      '[' +
      time(4 * i) +
      ']' +
      [...line].map((char, j) => '<' + time(wordTime(i, j, line.length)) + '>' + char).join('') +
      '<' +
      time(4 * i + 3.96) +
      '>',
  )
  .join('\n')
const compact = process.env.FOLIA_COMPACT === '1'
const video = process.env.FOLIA_VIDEO === '1'
const out = process.env.FOLIA_SHOTS
if (out) await mkdir(out, { recursive: true })
const app = express()
app.get('/storage.mjs', (_, res) => res.sendFile(resolve('client/music-stage-storage.mjs')))
app.get('/music-stage.css', (_, res) => res.sendFile(resolve('client/music-stage.css')))
app.get('/silent.mp4', (_, res) => res.sendFile(resolve('tests/fixtures/folia-silent.mp4')))
app.get('/fixture', (_, res) =>
  res.type('html').send(`<!doctype html>
<meta charset="utf-8"><link rel="icon" href="data:,">
<link rel="stylesheet" href="/music-stage.css">
<style>body{margin:0}</style>
<dialog open class="mp-stage${video ? ' is-video' : ''}">
${video ? '<video class="mp-stage-video" muted playsinline loop src="/silent.mp4"></video>' : ''}
<div class="mp-stage-content" data-video-fit="cover">
<iframe class="mp-stage-frame" sandbox="allow-scripts"></iframe>
</div></dialog>`),
)
app.use(clientAssets(resolve('dist')))
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const host = 'http://127.0.0.1:' + server.address().port
const browser = await launchUiBrowser()
const errors = []
try {
  const page = await browser.newPage({
    viewport: compact ? { width: 390, height: 844 } : { width: 1152, height: 648 },
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(12500)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(response.url())
  })
  await page.route(/^https?:\/\//, (route) =>
    route
      .request()
      .url()
      .startsWith(host + '/')
      ? route.continue()
      : route.abort(),
  )
  await page.goto(host + '/fixture')
  if (video) {
    await page.locator('video').evaluate((el) => el.play())
    await page.waitForFunction(() => document.querySelector('video').currentTime > 0)
  }
  await page.evaluate(
    async ({ lyrics, video }) => {
      const { stageAsset, readTunings, saveTuning } = await import('/storage.mjs')
      const iframe = document.querySelector('iframe')
      window.historyOfStage = []
      addEventListener('message', (event) => {
        if (
          event.source !== iframe.contentWindow ||
          event.origin !== 'null' ||
          event.data !== 'folia-stage:ready'
        )
          return
        const port = event.ports[0]
        window.post = (message) => port.postMessage(message)
        port.onmessage = async ({ data }) => {
          if (data.type === 'image') {
            try {
              const value = await stageAsset(data)
              window.post({ type: 'imageResult', id: data.id, ok: true, value })
            } catch (error) {
              window.post({ type: 'imageResult', id: data.id, ok: false })
              throw error
            }
          } else if (data.type === 'tuning') saveTuning(data.key, data.value)
          else window.historyOfStage.push(data)
        }
        window.post({ type: 'preferences', tunings: readTunings() })
      })
      window.choose = (change) => {
        const options = {
          type: 'options',
          mode: 'partita',
          palette: 'ink',
          scale: 1,
          subtitles: true,
          backdrop: 'latent',
          reduced: false,
          partita: {
            showGuideLines: true,
            useSemanticLayout: true,
            avoidOverlap: null,
            staggerMin: 20,
            staggerMax: 100,
          },
          ...change,
        }
        window.post(options)
      }
      window.song = {
        title: '山间来信',
        artist: '天光',
        album: '原野',
        coverHue: 56,
        lyrics,
        duration: 44,
        video,
      }
      window.drive = (t, rate = 1) =>
        window.post({
          type: 'clock',
          sequence: 1,
          rate,
          position: t,
          time: t,
          paused: false,
          hz: 21.5,
          spectrum: new Uint8Array(1024).map((_, i) =>
            Math.round((132 + 90 * Math.sin(11 * t + i / 8)) * Math.exp(-i / 266)),
          ),
        })
      iframe.src = '/folia-stage/index.html'
    },
    { lyrics, video },
  )
  await page.waitForFunction(() => !!window.post)
  const frame = page.frames().at(-1)
  // The iframe must forward the first mouse movement after a tap, even
  // when reduced motion lets the host's controls disappear in a single frame.
  await frame.evaluate(() => {
    const move = (clientX, pointerType = 'mouse') =>
      document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType, clientX }))
    move(20)
    document.body.click()
    move(37, 'touch')
    move(40)
    move(41)
    document.body.click()
  })
  await page.waitForFunction(() => window.historyOfStage.filter((m) => m.type === 'tap').length >= 2)
  const pointerEvents = await page.evaluate(() =>
    window.historyOfStage.filter((m) => ['tap', 'move'].includes(m.type)).map((m) => m.type),
  )
  assert.deepEqual(pointerEvents.slice(-3), ['tap', 'move', 'tap'], '点击后迅速移动鼠标仍能唤回舞台控制栏')
  await page.evaluate(() => {
    window.choose({})
    window.post({ type: 'song', sequence: 1, song: window.song, time: 13.2, paused: false })
    // An original graphic supplies the image-dependent scenes with a cover.
    const c = document.createElement('canvas')
    c.width = c.height = 400
    const ctx = c.getContext('2d')
    const g = ctx.createLinearGradient(70, 0, 315, 380)
    g.addColorStop(0, '#163252')
    g.addColorStop(0.52, '#6e9da4')
    g.addColorStop(1, '#f3b888')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 400, 400)
    ctx.fillStyle = '#fff3d6'
    ctx.beginPath()
    ctx.arc(262, 138, 49, 0, Math.PI * 2)
    ctx.fill()
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = ['#56798c', '#32516a', '#1a2937'][i]
      ctx.beginPath()
      ctx.moveTo(0, 400)
      for (let x = 0; x <= 400; x++)
        ctx.lineTo(x, 229 + i * 45 + 32 * Math.sin(x / 76 + i * 3) + 10 * Math.cos(x / 38 + i))
      ctx.lineTo(400, 400)
      ctx.fill()
    }
    c.toBlob((blob) => window.post({ type: 'cover', sequence: 1, blob }))
    window.tick = () => {
      const t = 13.12 + Math.min(1.52, (performance.now() - window.start) / 1000)
      window.drive(t)
      window.frameId = requestAnimationFrame(window.tick)
    }
    window.start = performance.now()
    window.tick()
  })
  await page.waitForFunction(() =>
    window.historyOfStage.some((message) => message.type === 'lyrics' && message.timing === 'word'),
  )
  const panel = frame.locator('.native-panel')
  const choose = (options) =>
    page.evaluate((options) => {
      window.start = performance.now()
      window.choose(options)
    }, options)
  const path = (id) => (out ? resolve(out, id + '.png') : undefined)
  let panels = 0
  const frames = new Set()

  for (const mode of styles) {
    await choose({ mode })
    const surface = frame.locator('[data-visualizer-style="' + mode + '"]:not([inert])')
    await surface.waitFor({ state: 'attached' })
    // Wait for Folia's soft-focus exit, font readiness and actual paint.
    await frame.locator('[data-visualizer-style][inert]').first().waitFor({ state: 'detached' })
    await frame.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(1150)
    assert.ok(
      await surface.evaluate(
        (el) =>
          el.textContent.trim() ||
          [...el.querySelectorAll('canvas')].some((c) => c.width > 0 && c.height > 0),
      ),
      mode + ' is empty',
    )
    const pixels = await page.screenshot({ path: path(mode) })
    const { shades, visibleVideo } = await page.evaluate(async (bytes) => {
      const picture = new Image()
      picture.src = 'data:image/png;base64,' + bytes
      await picture.decode()
      const canvas = document.createElement('canvas'),
        ctx = canvas.getContext('2d')
      canvas.width = 176
      canvas.height = 120
      ctx.drawImage(picture, 0, 0, 176, 120)
      const data = ctx.getImageData(0, 0, 176, 120).data
      // The solid blue test video should remain visible beneath the lyrics,
      // even after the player's gradient and the active style have been applied.
      let blue = 0
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
        if (r < 42 && g > 24 && g < 65 && b > g + 4 && g > r + 8) blue++
      }
      return { shades: new Set(new Uint32Array(data.buffer)).size, visibleVideo: blue / (176 * 120) }
    }, pixels.toString('base64'))
    assert.ok(shades > 20, mode + ' did not paint')
    if (video && ['partita', 'classic', 'cadenza', 'fume', 'tilt', 'claddagh'].includes(mode))
      assert.ok(visibleVideo > 0.5, mode + ' obscured the test video')
    frames.add(pixels.toString('base64'))
    if (['partita', 'classic', 'tilt', 'claddagh', 'cadenza', 'cappella', 'still'].includes(mode))
      await checkLineEntry(page, frame, surface, mode)
    if (mode === 'still') continue
    await choose({ mode, editing: 'style' })
    await panel.locator('.native-groups').waitFor()
    assert.ok((await panel.innerText()).trim().length > 4, mode + ' has no controls')
    assert.equal(
      await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      true,
      mode + ' overflows',
    )
    if (out) await page.screenshot({ path: path('panel-' + mode) })
    panels++
    await choose({ mode })
    await panel.waitFor({ state: 'detached' })
  }
  assert.equal(frames.size, 20)
  assert.equal(panels, 19)
  await choose({ editing: 'subtitle' })
  await panel.getByRole('button', { name: '三行' }).click()
  // The portalled option list must actually receive clicks above the panel.
  const firstLine = panel.getByRole('combobox', { name: /第一行/ })
  await firstLine.click()
  await frame.getByRole('option', { name: '翻译', exact: true }).click()
  await panel.getByRole('combobox', { name: '第一行 翻译' }).waitFor()
  const inherited = panel.getByRole('switch', { name: '字幕继承歌词字体' })
  await inherited.click()
  await panel.getByRole('radio', { name: '衬线', exact: true }).click()
  const harmony = panel.getByRole('switch', { name: '显示和声字幕' })
  await harmony.click()
  await page.waitForFunction(async () => {
    const s = (await import('/storage.mjs')).readTunings().typographyTuning?.subtitle
    return s?.style === 'serif' && !s.inherit && !s.harmony && s.layout.split('+').length === 3
  })
  const reset = panel.getByRole('button', { name: '恢复默认参数' })
  if (out) await page.screenshot({ path: path('panel-subtitles') })
  await choose({ editing: 'common' })
  await panel.getByRole('radio', { name: '等宽' }).click()
  if (out) await page.screenshot({ path: path('panel-text') })
  if (!video) {
    // Reuse the bundled open font as a local import. There is no font enumeration.
    const fontDir = resolve('dist/folia-stage/assets')
    const file = (await readdir(fontDir)).find((name) => name.endsWith('.woff2'))
    await panel.getByRole('radio', { name: '自定义字体' }).click()
    await panel.locator('.native-font input[type=file]').setInputFiles({
      name: 'sample.woff2',
      mimeType: 'font/woff2',
      buffer: await readFile(resolve(fontDir, file)),
    })
    await panel.getByRole('radio', { name: 'sample.woff2', checked: true }).waitFor()
    await frame.waitForFunction(() =>
      [...document.fonts].some(
        (face) => face.family.includes('FoliaLocal_common_') && face.status === 'loaded',
      ),
    )

    for (const backdrop of ['latent', 'common', 'nomand', 'sora', 'monet']) {
      await choose({ backdrop, editing: 'background' })
      await panel.locator('.native-groups').waitFor()
      assert.equal(await frame.locator('html').getAttribute('data-backdrop'), backdrop)
      assert.ok((await panel.innerText()).trim().length > 4)
      if (out) await page.screenshot({ path: path('bg-' + backdrop) })
    }
    const uploaded = await readFile('public/icons/soulstack-192.png')
    await panel
      .locator('input[type=file]')
      .first()
      .setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: uploaded })
    await page.waitForFunction(
      async () =>
        !!(await (await import('/storage.mjs')).stageAsset({ op: 'get', key: 'monet_background_image' })),
    )
    await panel.getByRole('button', { name: '清空背景图' }).waitFor()
    await page.waitForFunction(() =>
      window.localStorage.getItem('soulstack.folia.tunings.v1')?.includes('uploaded-global'),
    )
    // Open a fresh document to prove the stored bytes and tuning survive a
    // round trip, independently of the File object selected by the input.
    await page.evaluate(() => {
      cancelAnimationFrame(window.frameId)
      delete window.post
      document.querySelector('iframe').src = '/folia-stage/index.html?restored'
    })
    await page.waitForFunction(() => !!window.post)
    await page.evaluate(() => {
      window.choose({ backdrop: 'monet', editing: 'background' })
      window.post({ type: 'song', sequence: 1, song: window.song, time: 13.2, paused: true })
    })
    await panel.getByText('sample.png', { exact: true }).first().waitFor({ state: 'attached' })
    await panel.getByRole('button', { name: '清空背景图' }).click()
    await page.waitForFunction(
      async () =>
        !(await (await import('/storage.mjs')).stageAsset({ op: 'get', key: 'monet_background_image' })),
    )
  }
  await choose({ editing: 'common' })
  await panel.getByRole('radio', { name: video ? '等宽' : 'sample.woff2', checked: true }).waitFor()
  await reset.click()
  await panel.getByRole('radio', { name: '无衬线', checked: true }).waitFor()
  if (!video)
    await page.waitForFunction(
      async () =>
        !(await (await import('/storage.mjs')).stageAsset({ op: 'get', key: 'lyrics_custom_font' })),
    )
  await choose({ editing: 'subtitle' })
  // Resetting the lyric text must not reset the independent subtitle preferences.
  await panel.getByRole('button', { name: '三行', pressed: true }).waitFor()
  assert.equal(await harmony.getAttribute('aria-checked'), 'false')
  await reset.click()
  await panel.getByRole('button', { name: '单行', pressed: true }).waitFor()
  assert.equal(await harmony.getAttribute('aria-checked'), 'true')
  assert.equal(await inherited.getAttribute('aria-checked'), 'true')
  await choose({ mode: 'partita', partita: { handwriting: true, avoidOverlap: null } })
  await frame.locator('[data-visualizer-style=partita]:not([inert])').waitFor({ state: 'attached' })
  await page.evaluate(() => {
    cancelAnimationFrame(window.frameId)
    window.post({ type: 'clock', sequence: 1, position: 16.12, time: 16.12, paused: true })
  })
  await frame.locator('[data-folia-stroke-write] mask').first().waitFor({ state: 'attached' })
  assert.equal(await frame.locator('html').getAttribute('data-paused'), 'true')
  const offsets = new Set()
  for (const t of [16.2, 16.35, 16.52, 16.92, 17.4, 18.23]) {
    await page.evaluate((t) => window.drive(t), t)
    await page.waitForTimeout(105)
    offsets.add(
      await frame.evaluate(() =>
        Array.from(document.querySelectorAll('[data-folia-stroke-write] polyline'), (line) =>
          line.getAttribute('stroke-dashoffset'),
        ).join(','),
      ),
    )
  }
  assert.ok(offsets.size > 1, 'Handwriting did not advance')
  assert.deepEqual(
    await page.evaluate(() => window.historyOfStage.filter((data) => data.type === 'error')),
    [],
  )
  assert.deepEqual(errors, [])
  console.log(
    engine,
    compact ? '窄屏' : '桌面',
    video ? '视频图层' : '音频舞台',
    '20 种画面、19 组样式参数、文字、字幕、逐笔蒙版均通过。',
  )
} finally {
  await browser.close()
  await server[Symbol.asyncDispose]()
}

async function checkLineEntry(page, frame, surface, mode) {
  const glow = mode === 'partita' || mode === 'classic'
  await page.evaluate(() => cancelAnimationFrame(window.frameId))
  if (glow) {
    // The outgoing word at 11.90 s must not be cut off by the 12 s entrance.
    await page.evaluate(() => window.drive(11.86))
    await frame.locator('html[data-line="2"]').waitFor()
    await page.evaluate(() => window.drive(11.92))
    await frame.locator('html[data-line="3"]').waitFor()
  }
  // Stop advancing the playing clock just before a normal line. Let the
  // actual animation settle so the check does not depend on machine speed.
  await page.evaluate(() => window.drive(15.9))
  const line = mode === 'still' ? 3 : 4
  await frame.locator(`html[data-line="${line}"][data-paused="false"]`).waitFor()
  const next = surface.locator('[data-overlap-fit-line="16"]')
  if (glow) {
    await next.waitFor({ state: 'attached' })
    await frame.waitForFunction(() => {
      // The body and glow each contain a copy of the glyph.
      const words = document.querySelectorAll('[data-overlap-fit-line="16"] .whitespace-nowrap')
      const first = Array.from(words).find((word) => /^月+$/.test(word.textContent))
      return first && Number(getComputedStyle(first).opacity) > 0.5
    })
    const second = next.locator('.whitespace-nowrap').filter({ hasText: /^光+$/ }).first()
    assert.equal(await second.evaluate((word) => getComputedStyle(word).opacity), '0')
    // The second cue is at 16.44. Its in-flight reveal must not remain
    // highlighted when we pause 100 ms before it or scrub back to 16.34.
    const glyph = await second.elementHandle()
    const lit = () => frame.waitForFunction((el) => Number(getComputedStyle(el).opacity) > 0.5, glyph)
    await page.evaluate(() => window.drive(16.34))
    await lit()
    await page.evaluate(() =>
      window.post({ type: 'clock', sequence: 1, position: 16.34, time: 16.34, paused: true }),
    )
    await frame.waitForFunction((el) => Number(getComputedStyle(el).opacity) === 0, glyph)
    await page.evaluate(() => window.drive(16.34))
    await lit()
    // At half speed there is still 200 ms of wall time until the cue.
    // At double speed the same fade must be underway 240 media ms ahead.
    await page.evaluate(() => window.drive(16.34, 0.5))
    await frame.waitForFunction((el) => Number(getComputedStyle(el).opacity) === 0, glyph)
    await page.evaluate(() => window.drive(16.2, 2))
    await lit()
    await glyph.dispose()
  } else if (mode === 'cappella') {
    const first = surface.locator('span[style*="cappella-char-fade"]').filter({ hasText: '月' }).first()
    await first.waitFor({ state: 'attached' })
    assert.equal(await first.evaluate((el) => el.parentElement.textContent), '月')
    await page.evaluate(() => window.drive(16.35))
    await surface.getByText('月光', { exact: true }).first().waitFor({ state: 'attached' })
  }
  // Pausing or scrubbing to that same position must use the source timestamps.
  await page.evaluate(() =>
    window.post({ type: 'clock', sequence: 1, position: 15.9, time: 15.9, paused: true }),
  )
  await frame.locator('html[data-line="3"][data-paused="true"]').waitFor()
  if (glow) await next.waitFor({ state: 'detached' })
  await page.evaluate(() => window.tick())
}
