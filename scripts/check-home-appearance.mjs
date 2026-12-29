// Check the actual widget surfaces at rest, on hover and after changing dates.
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
  const response = await page.request.post(url + '/api/records', {
    headers: { 'X-Soul-Stack': 'local' },
    data: { kind: 'task', op: 'create', changes: { title: '检查日历标记', planDate: now.toISODate() } },
  })
  assert.ok(response.ok())
  await page.goto(url + '/#today')
  const card = page.locator('.folia-home-card')
  const selected = page.locator('.week-days [data-date][aria-pressed=true]')
  const today = page.locator('.week-days [aria-current=date]')
  const back = page.getByRole('button', { name: '回到今天', exact: true })
  await today.locator('.has-tasks').waitFor()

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

  const checkCalendar = async () => {
    const day = await selected.boundingBox()
    const number = await selected.locator('b').boundingBox()
    assert.ok(day.width > 10 && Math.abs(day.width - day.height) < 1, JSON.stringify(day))
    for (const [pos, size] of [
      ['x', 'width'],
      ['y', 'height'],
    ])
      assert.ok(Math.abs(day[pos] + day[size] / 2 - number[pos] - number[size] / 2) < 1, pos)
    assert.ok(
      await back.evaluate((el) => {
        const line = el.closest('.line')
        const bounds = line.getBoundingClientRect()
        const rect = el.getBoundingClientRect()
        const arrows = el.parentElement.getBoundingClientRect()
        const heading = line.querySelector('.expand-month').getBoundingClientRect()
        return (
          el.scrollWidth <= el.clientWidth + 1 &&
          el.scrollHeight <= el.clientHeight + 1 &&
          rect.left >= heading.right - 1 &&
          arrows.right <= bounds.right + 1 &&
          rect.top >= bounds.top &&
          rect.bottom <= line.nextElementSibling.getBoundingClientRect().top
        )
      }),
      '回到今天应完整显示在标题行',
    )
  }
  await page.locator('.week-days [data-date="2026-12-25"]').click()
  await back.waitFor()
  assert.ok(await today.locator('.has-tasks').isVisible())
  assert.ok(
    await today.evaluate((el) => {
      const ring = getComputedStyle(el)
      const ordinary = getComputedStyle(el.nextElementSibling)
      return ring.boxShadow !== ordinary.boxShadow || ring.borderColor !== ordinary.borderColor
    }),
    '今天应有独立于待办点的描边',
  )
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [1024, 768],
    [880, 550],
    [390, 844],
    [320, 680],
  ]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    await checkCalendar()
  }
  await selected.press('PageUp')
  assert.equal(await page.locator('.week-days [data-date]').count(), 42)
  await checkCalendar()
  await page.locator('.expand-month').click()
  assert.equal(await page.locator('.week-days [data-date]').count(), 7)
  await checkCalendar()
  await back.click()
  assert.equal(await today.getAttribute('aria-pressed'), 'true')
  await page.locator('.expand-month').click()
  await selected.press('PageDown')
  await selected.press('PageDown')
  assert.equal(await page.locator('.week-days [data-date]').count(), 28)
  await checkCalendar()
  await back.click()

  // The adjacent month also needs a measurable grid before the gesture ends.
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const frame = page.locator('.week-window')
  await frame.scrollIntoViewIfNeeded()
  const { x, y, width, height } = await frame.boundingBox()
  await page.mouse.move(x + width * 0.75, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width * 0.35, y + height / 2, { steps: 8 })
  const preview = frame.locator('.date-preview button').first()
  await preview.waitFor()
  const tile = await preview.boundingBox()
  assert.ok(tile.width > 10 && Math.abs(tile.width - tile.height) < 1)
  await page.mouse.up()
  await frame.locator('[data-date="2027-01-28"][aria-pressed=true]').waitFor()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await back.click()

  await page.setViewportSize({ width: 1440, height: 900 })
  async function resizeCalendar(size) {
    await page.getByRole('button', { name: '编辑组件' }).click()
    const saved = page.waitForResponse('**/api/home-layout')
    await page.locator('[data-widget-id="calendar"] select').selectOption(size)
    assert.ok((await saved).ok())
    await page.getByRole('button', { name: '完成', exact: true }).click()
  }
  await resizeCalendar('2x1')
  await page.waitForFunction(() => {
    const frame = document.querySelector('.week-window').getBoundingClientRect()
    const day = document.querySelector('.week-days [aria-current=date]').getBoundingClientRect()
    return day.height >= 20 && day.top >= frame.top - 1 && day.bottom <= frame.bottom + 1
  })
  await resizeCalendar('1x1')
  assert.ok(await page.locator('.week-heading .calendar-day').isVisible())
  assert.ok(await page.locator('.expand-month').isHidden())
  console.log(engine + ' 首页深浅主题、Folia 圆角、月历和周历通过')
} finally {
  await browser?.close()
  await app.locals.closeAgents()
  await server[Symbol.asyncDispose]()
  await close()
}
