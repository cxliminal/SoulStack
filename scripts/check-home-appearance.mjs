// Check the actual widget surfaces at rest and on hover in both themes.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { DateTime } from 'luxon'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'
import { useCachedWeather } from './browser-weather.mjs'
import { engine, launchUiBrowser } from './ui-browser.mjs'

const now = DateTime.fromISO('2026-12-28T12:00', { zone: 'Asia/Shanghai' })
const { pool, close } = await fixture()
const app = appFor(pool, {
  clock: () => now,
  permissions: async () => ({ status: 'granted' }),
  listModels: async () => [],
})
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
let browser
try {
  browser = await launchUiBrowser()
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(6000)
  await page.clock.setFixedTime(now.toJSDate())
  await useCachedWeather(page, now.toMillis())
  await page.addInitScript(() => {
    localStorage.setItem(
      'soulstack.appearance.v1',
      JSON.stringify({
        scene: 'ink',
        motion: 'still',
        transparency: 56,
        blur: 14,
        face: 'auto',
      }),
    )
  })
  await page.goto(url + '/#today')
  const card = page.locator('.folia-home-card')
  await card.waitFor()

  // A shadow clipped by a rectangular parent used to darken both corners.
  // A solid backing keeps the comparison independent of wallpaper decoding.
  const backing = await page.addStyleTag({
    content: '[data-widget-id="folia"] { background-color: #efdfcc; }',
  })
  const rect = await card.boundingBox()
  const corners = async () => {
    const shots = []
    for (const x of [Math.ceil(rect.x), Math.floor(rect.x + rect.width) - 4]) {
      const clip = { x, y: Math.floor(rect.y + rect.height) - 4, width: 4, height: 4 }
      shots.push(await page.screenshot({ clip }))
    }
    return shots
  }
  const before = await corners()
  await card.hover()
  assert.ok(
    (await corners()).every((shot, i) => shot.equals(before[i])),
    'Folia 悬停时圆角外的背景发生变化',
  )
  await backing.evaluate((node) => node.remove())
  await page.mouse.move(0, 0)

  async function checkTheme(tone) {
    await page.locator('html[data-tone=' + tone + ']').waitFor()
    const colors = await page.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d')
      return [
        '.folia-home-copy strong',
        '.folia-home-copy small',
        '.folia-home-open',
        '.widget-board-title > span',
        '.widget-board-title time',
      ].map((selector) => {
        const style = getComputedStyle(document.querySelector(selector))
        ctx.clearRect(0, 0, 1, 1)
        ctx.fillStyle = style.color
        ctx.fillRect(0, 0, 1, 1)
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
        return [selector, 0.2126 * r + 0.7152 * g + 0.0722 * b]
      })
    })
    for (const [name, brightness] of colors)
      assert.ok(tone === 'light' ? brightness < 125 : brightness > 175, tone + ' ' + name)
    assert.doesNotMatch(
      await page.locator('.wordmark img').evaluate((el) => getComputedStyle(el).filter),
      /grayscale|brightness\(0\)/,
      '保留标志的彩色层次',
    )
  }
  await checkTheme('light')
  await page.getByRole('button', { name: '外观', exact: true }).click()
  const panel = page.locator('.appearance-panel')
  await panel.getByRole('button', { name: '暮色', exact: true }).click()
  await panel.getByRole('button', { name: '完成', exact: true }).click()
  await checkTheme('dark')

  console.log(engine + ' 首页深浅主题和 Folia 圆角通过')
} finally {
  await browser?.close()
  await app.locals.closeAgents()
  await server[Symbol.asyncDispose]()
  await close()
}
