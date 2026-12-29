// Use independent browser contexts to catch client-only changes to saved geometry.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { launchChrome } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const app = appFor(pool, { permissions: async () => ({ status: 'granted' }), listModels: async () => [] })
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
let browser
try {
  browser = await launchChrome()
  const errors = []
  const writes = []
  const device = async (width = 1440, height = 900) => {
    const page = await browser.newPage({
      viewport: { width, height },
      reducedMotion: 'reduce',
      permissions: ['geolocation'],
      geolocation: { latitude: 31.2, longitude: 121.4 },
      locale: 'zh-CN',
      serviceWorkers: 'block',
    })
    page.setDefaultTimeout(6000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('response', (r) => {
      if (r.url().endsWith('/api/home-layout')) writes.push(r.status())
    })
    await page.route('https://**/*', (route) => route.abort())
    // A successful geocoder can still lack the locality. Fall back to a
    // labelled network location without inventing a temperature or city.
    await page.route('https://api.bigdatacloud.net/**', (route) => route.fulfill({ json: {} }))
    await page.route('https://api.open-meteo.com/**', async (route) => {
      const params = new URL(route.request().url()).searchParams
      assert.equal(params.get('forecast_hours'), '24')
      assert.ok(!params.has('daily'))
      const hourly = Array.from(
        { length: 24 },
        (_, hour) => '2026-12-25T' + String(hour).padStart(2, '0') + ':00',
      )
      await route.fulfill({
        json: {
          current: { time: hourly[0], temperature_2m: 14, weather_code: 65, is_day: 1 },
          hourly: { time: hourly, temperature_2m: hourly.map((_, i) => 14 + (i % 7)) },
        },
      })
    })
    await page.route('**/api/weather/location', (route) =>
      route.fulfill({ json: { city: '测试城市', latitude: 31.2, longitude: 121.4 } }),
    )
    await page.goto(url + '/#today', { waitUntil: 'domcontentloaded' })
    await page.locator('.widget-item').first().waitFor()
    return page
  }
  const card = (page, id) => page.locator('[data-widget-id="' + id + '"]')
  const box = async (page, id) => card(page, id).boundingBox()
  const saved = async (page, action) => {
    const response = page.waitForResponse((r) => r.url().endsWith('/api/home-layout'))
    await action()
    const result = await response
    assert.equal(result.status(), 200, result.ok() ? undefined : await result.text())
  }
  const page = await device(1440, 1020)
  await page.locator('.weather-hourly-chart').waitFor()
  assert.match(await card(page, 'weather').innerText(), /测试城市/)
  assert.doesNotMatch(await card(page, 'weather').innerText(), /实时联动/)
  assert.equal(await page.locator('html').getAttribute('data-weather'), 'rain')
  assert.equal(await page.locator('html').getAttribute('data-weather-intensity'), 'heavy')
  assert.equal((await page.locator('.weather-chart-line').getAttribute('d')).split(' C ').length, 24)
  assert.doesNotMatch(await card(page, 'weather').innerText(), /体感 0°|降水 0%|湿度 0%|北风 0/)
  for (const [width, height] of [
    [320, 680],
    [390, 844],
    [844, 390],
    [1440, 1020],
  ]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        ),
    )
    const chart = await page.locator('.weather-hourly-chart').boundingBox()
    assert.ok(chart.width > 90 && chart.height > 30)
    const weatherRect = await box(page, 'weather')
    if (width <= 390) {
      const precision = page.locator('.weather-short-status')
      assert.equal(await precision.innerText(), '估算')
      assert.ok(await precision.isVisible())
      assert.ok(await precision.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    }
    const boardRect = await page.locator('.widget-board').boundingBox()
    assert.ok(weatherRect.height <= boardRect.height + 1, '屏幕无法完整显示天气')
    if (width === 844) {
      for (const id of ['weather', 'calendar', 'tasks']) {
        const rect = await box(page, id)
        assert.ok(rect.y + rect.height <= boardRect.y + boardRect.height + 1, id + ' 横屏未完整显示')
      }
      assert.ok(await page.getByRole('button', { name: '编辑组件' }).isVisible())
    }
    assert.ok(
      await page
        .locator('.weather-card')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
    )
  }
  const ids = ['clock', 'focus', 'folia', 'reminders']
  const cells = await Promise.all(ids.map((id) => box(page, id)))
  for (const [i, cell] of cells.entries()) {
    assert.ok(Math.abs(cell.width - cell.height) < 1)
    if (i) assert.ok(Math.abs(cell.x - cells[i - 1].x - cell.width - 14) < 1 && cell.y === cells[0].y)
  }
  const task = await box(page, 'tasks'),
    weather = await box(page, 'weather')
  assert.ok(Math.abs(task.y + task.height - weather.y - weather.height) < 1)
  await page.getByRole('button', { name: '编辑组件' }).click()
  const drag = async (dx, dy) => {
    const handle = await card(page, 'clock').locator('.widget-drag-handle').boundingBox()
    const x = handle.x + handle.width / 2
    const y = handle.y + handle.height / 2
    const step = cells[0].width + 14
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx * step, y + dy * step, { steps: 12 })
    await page.locator('.widget-drop-preview').waitFor()
  }
  await drag(1, 0)
  await page.locator('.widget-item.is-pushed').first().waitFor()
  await page.waitForTimeout(450)
  assert.equal(writes.length, 0, '拖拽预览不能提交')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.locator('.widget-drop-preview').waitFor({ state: 'detached' })
  assert.deepEqual(await box(page, 'clock'), cells[0])
  assert.equal(writes.length, 0, '取消后不应写入')
  await drag(4, 3)
  await saved(page, () => page.mouse.up())
  assert.deepEqual(await box(page, 'tasks'), task, '放到待办可见底边下方不应挤走待办')
  const moved = await box(page, 'clock')
  assert.ok(Math.abs(moved.x - task.x) < 1 && Math.abs(moved.y - task.y - task.height - 14) < 1)
  await saved(page, () => page.getByRole('button', { name: '自动排版' }).click())
  assert.deepEqual(await box(page, 'clock'), cells[0])
  const firstRows = await page
    .locator('.widget-item')
    .evaluateAll((tiles) => tiles.map((el) => el.getBoundingClientRect().bottom))
  assert.ok(Math.max(...firstRows) <= task.y + task.height + 1, '默认七块应该紧凑地排在前三行')
  await saved(page, () => card(page, 'tasks').locator('.widget-resize-handle').press('ArrowDown'))
  assert.equal(await card(page, 'tasks').getAttribute('data-widget-size'), 'task-large')
  await saved(page, () => card(page, 'tasks').locator('select').selectOption('fit-weather'))
  const attached = await box(page, 'tasks')
  const anchor = await box(page, 'weather')
  assert.ok(Math.abs(attached.y + attached.height - anchor.y - anchor.height) < 1)
  assert.ok(attached.x >= anchor.x + anchor.width || anchor.x >= attached.x + attached.width)
  await saved(page, () => page.getByRole('button', { name: '自动排版' }).click())
  await saved(page, () => card(page, 'folia').locator('select').selectOption('2x1'))
  assert.equal(await card(page, 'folia').getAttribute('data-widget-size'), '2x1', 'resize must not snap back')
  await saved(page, () => card(page, 'clock').locator('.widget-remove').click())
  await page.getByRole('button', { name: '添加组件' }).click()
  await page.getByRole('menuitem', { name: /项目健康/ }).click()
  await card(page, 'projects').waitFor()
  await page.getByRole('button', { name: '添加组件' }).click()
  await page.getByRole('menuitem', { name: /自定义卡片/ }).click()
  await page.getByPlaceholder('卡片标题').fill('跨设备验证')
  await page.locator('.widget-create-panel textarea').fill('**目标** 与 [入口](#tasks)')
  await page.getByPlaceholder('可选 https://…').fill(url + '/mark.svg')
  await page.locator('.widget-create-preview img').evaluate((image) => image.decode())
  await page.getByLabel('选择本机图片').setInputFiles('public/icons/soulstack-192.png')
  await page.locator('.widget-create-preview img[src^="data:image/png;"]').waitFor({ state: 'attached' })
  await page.getByPlaceholder('图片替代文字').fill('标志')
  await page.getByRole('button', { name: '添加操作' }).click()
  const action = page.locator('.widget-create-action-row input')
  await action.nth(0).fill('去待办')
  await action.nth(1).fill('#tasks')
  const previewLinks = page.locator('.widget-create-preview a[href="#tasks"]')
  assert.equal(await previewLinks.count(), 2)
  assert.ok(
    await previewLinks.evaluateAll((links) => links.every((link) => {
      link.focus()
      return link !== document.activeElement
    })),
    '预览中的正文和快捷操作不能跳走或抢走输入焦点',
  )
  await saved(page, () => page.getByRole('button', { name: '保存卡片' }).click())
  await page.getByRole('button', { name: '完成', exact: true }).click()
  const first = await page.request
    .get(url + '/api/state')
    .then((r) => r.json())
    .then((x) => x.homeLayout)
  assert.ok(
    first.widgets.some((w) => w.custom?.title === '跨设备验证' && w.custom.actions[0]?.url === '#tasks'),
  )
  const other = await device(390, 844)
  for (const current of [other, page]) {
    await current.reload({ waitUntil: 'domcontentloaded' })
    await card(current, 'projects').waitFor()
    assert.equal(await card(current, 'clock').count(), 0, 'hidden widget returned')
    assert.equal(await card(current, 'learning').count(), 0, 'unexpected hidden widget')
    assert.equal(await card(current, 'folia').getAttribute('data-widget-size'), '2x1')
    await current.getByText('跨设备验证', { exact: true }).first().waitFor()
    await current.getByRole('link', { name: '去待办', exact: true }).waitFor()
    const photo = current.getByAltText('标志').first()
    await photo.scrollIntoViewIfNeeded()
    assert.match(await photo.getAttribute('src'), /^data:image\/png;base64,/)
    await photo.evaluate((image) => image.decode())
    assert.equal(await photo.evaluate((image) => image.naturalWidth), 192)
  }
  for (const w of [320, 390, 844]) {
    await other.setViewportSize({ width: w, height: w === 844 ? 390 : 844 })
    const project = card(other, 'projects')
    const entry = project.getByRole('link', { name: '打开项目健康' })
    await entry.scrollIntoViewIfNeeded()
    await other.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    const metrics = await project.locator('.capability-card').evaluate((el) => {
      const header = el.querySelector('.capability-card-head').getBoundingClientRect()
      const body = el.querySelector('.capability-card-body').getBoundingClientRect()
      const link = el.querySelector('a').getBoundingClientRect()
      return {
        overlap: header.bottom - body.top,
        overscroll: el.scrollHeight - el.clientHeight,
        touch: Math.min(link.height, link.width),
      }
    })
    assert.ok(
      metrics.overlap < 1 && metrics.overscroll < 2 && metrics.touch >= 40,
      JSON.stringify({ w, metrics }),
    )
  }
  await other.setViewportSize({ width: 390, height: 844 })
  await card(other, 'projects').getByRole('link', { name: '打开项目健康' }).click()
  await other.waitForURL('**/#projects')
  await other.goto(url + '/#today', { waitUntil: 'domcontentloaded' })
  await card(other, 'projects').waitFor()
  await other.waitForTimeout(750)
  const second = await page.request
    .get(url + '/api/state')
    .then((r) => r.json())
    .then((x) => x.homeLayout)
  assert.deepEqual(second, first, 'just opening a synced layout must not rewrite the revision')
  assert.ok(
    writes.every((x) => x === 200),
    String(writes),
  )
  const response = await page.request.post(url + '/api/records', {
    headers: { 'X-Soul-Stack': 'local' },
    data: { kind: 'task', op: 'create', changes: { title: '每隔两天发布一个作品' } },
  })
  assert.equal(response.status(), 200)
  const { record: focusTask } = await response.json()
  await pool.query(
    `INSERT INTO focus_sessions(mode,status,"taskId","elapsedSeconds","startedAt","endedAt")
      VALUES ('stopwatch','completed',$1,60,now()-interval '1 minute',now())`,
    [focusTask.id],
  )
  for (const current of [page, other]) {
    await current.reload({ waitUntil: 'domcontentloaded' })
    const focus = card(current, 'focus')
    await focus.getByRole('button', { name: '开始每隔两天发布一个作品的专注' }).click()
    const select = current.locator('main.page-focus').getByLabel('关联待办')
    assert.equal(await select.inputValue(), focusTask.id, '专注工作台应选中卡片上的那条待办')
  }
  // A reset workspace must displace both the cached server revision and
  // the legacy local layout, without the browser republishing either.
  const beforeReset = writes.length
  await page.route('**/api/state', async (route) => {
    const response = await route.fetch({ headers: { ...route.request().headers(), 'if-none-match': '' } })
    const state = await response.json()
    state.homeLayout = { columns: 8, widgets: [], revision: null, rowHeight: 64, gap: 14 }
    await route.fulfill({ response, json: state })
  })
  await page.goto(url + '/#today')
  await card(page, 'projects').waitFor()
  for (let refresh = 0; refresh < 2; refresh++) {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await card(page, 'clock').waitFor()
    assert.equal(await card(page, 'projects').count(), 0)
    assert.equal(await page.getByText('跨设备验证', { exact: true }).count(), 0)
    assert.equal(await page.locator('.widget-item').count(), 7)
  }
  assert.equal(writes.length, beforeReset, '空布局不能触发浏览器回写')

  // After a permission reset, automatic refresh should explain the estimate.
  // Only an explicit retry asks the native bridge for permission again.
  await page.evaluate(() => localStorage.removeItem('soulstack.weather.live.v2'))
  await page.addInitScript(() => {
    window.locationCalls = []
    navigator.geolocation.getCurrentPosition = () => window.locationCalls.push('browser')
    const soulLocation = {
      async postMessage({ source }) {
        window.locationCalls.push(source)
        if (source === 'user') sessionStorage.setItem('granted', 'yes')
        return sessionStorage.getItem('granted')
          ? { latitude: 30, longitude: 120 }
          : { authorizationRequired: true }
      },
    }
    window.webkit = { messageHandlers: { soulLocation } }
  })
  await page.route('https://api.bigdatacloud.net/**', (route) =>
    route.fulfill({ json: { city: '授权城市' } }),
  )
  await page.reload()
  const relocate = page.getByRole('button', { name: '重新定位', exact: true })
  await page.locator('.weather-hourly-chart').waitFor()
  assert.match(await relocate.getAttribute('title'), /macOS.*定位权限/)
  assert.match(await card(page, 'weather').innerText(), /网络推测/)
  const estimate = await page.evaluate(() => JSON.parse(localStorage.getItem('soulstack.weather.live.v2')))
  await relocate.click()
  await card(page, 'weather').getByText('授权城市', { exact: true }).waitFor()
  assert.doesNotMatch(await relocate.getAttribute('title'), /定位权限/)
  assert.deepEqual(await page.evaluate(() => window.locationCalls), ['automatic', 'user'])
  await page.reload()
  await card(page, 'weather').getByText('授权城市', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.locationCalls), [])
  // A late grant should replace a stale network estimate automatically.
  await page.evaluate((old) => {
    localStorage.setItem('soulstack.weather.live.v2', JSON.stringify({ ...old, fetchedAt: 0 }))
  }, estimate)
  await page.reload()
  await card(page, 'weather').getByText('授权城市', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.locationCalls), ['automatic'])
  assert.deepEqual(errors, [])
  console.log(
    '首页组件通过双设备读写、城市回退、24 小时实况、横屏、鼠标拖拽与撤销、碰撞、自动排版、键盘缩放、隐藏状态、尺寸、富文本/图片/快捷操作、刷新、静默读取和关联待办专注检查',
  )
} finally {
  await browser?.close()
  await app.locals.closeAgents?.()
  await server[Symbol.asyncDispose]()
  await close()
}
