import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium, webkit } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'

const { pool, close } = await fixture()
const server = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  listModels: async () => [],
  model: async () => {
    throw Error('Unexpected model call')
  },
}).listen(0, '127.0.0.1')
await once(server, 'listening')

const engine = process.env.UI_ENGINE || 'chrome'
const browser =
  engine === 'webkit'
    ? await webkit.launch({
        executablePath:
          process.env.UI_EXECUTABLE ||
          process.env.HOME + '/Library/Caches/ms-playwright/webkit-2359/pw_run.sh',
      })
    : await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
page.setDefaultTimeout(10000)
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
const routes = ['#today', '#tasks', '#calendar', '#chat', '#notes', '#meetings']
try {
  for (const route of routes) {
    await page.goto('http://127.0.0.1:' + server.address().port + '/' + route, {
      waitUntil: 'domcontentloaded',
    })
    await page.waitForTimeout(450)
    const result = await page.evaluate(() => {
      const root = document.documentElement
      const pseudo = (element, selector) => getComputedStyle(element, selector).backgroundColor
      const track = pseudo(root, '::-webkit-scrollbar-track')
      const corner = pseudo(root, '::-webkit-scrollbar-corner')
      const all = [...document.querySelectorAll('*')]
        .filter((element) => {
          const style = getComputedStyle(element)
          return (
            (style.overflowY === 'auto' ||
              style.overflowY === 'scroll' ||
              style.overflowX === 'auto' ||
              style.overflowX === 'scroll') &&
            (element.scrollHeight > element.clientHeight + 1 ||
              element.scrollWidth > element.clientWidth + 1)
          )
        })
        .slice(0, 80)
        .map((element) => ({
          tag: element.tagName,
          className: String(element.className || '').slice(0, 120),
          overflow: getComputedStyle(element).overflow,
          track: pseudo(element, '::-webkit-scrollbar-track'),
        }))
      return {
        track,
        corner,
        rootBackground: getComputedStyle(root).backgroundColor,
        bodyBackground: getComputedStyle(document.body).backgroundColor,
        all,
      }
    })
    assert.equal(result.rootBackground, 'rgba(0, 0, 0, 0)', route + ' root background')
    assert.equal(result.track, 'rgba(0, 0, 0, 0)', route + ' scrollbar track')
    assert.equal(result.corner, 'rgba(0, 0, 0, 0)', route + ' scrollbar corner')
    assert.equal(result.bodyBackground, 'rgba(0, 0, 0, 0)', route + ' body background')
    console.log(
      route,
      JSON.stringify({
        track: result.track,
        corner: result.corner,
        scrollables: result.all.length,
        samples: result.all.slice(0, 3),
      }),
    )
  }
  assert.deepEqual(errors, [], 'page errors')
  console.log(engine + '-scrollbars passed')
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  await close()
}
