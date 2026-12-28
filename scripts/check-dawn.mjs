import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { engine, launchUiBrowser } from './ui-browser.mjs'
import { fixture } from '../tests/fixture.mjs'
import { useCachedWeather } from './browser-weather.mjs'
import { appFor } from '../server/app.mjs'
import { local } from '../server/db.mjs'

const { pool, close } = await fixture()
let app, server, browser, workspaceTime
try {
  app = appFor(pool, {
    clock: () => workspaceTime ?? local(),
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    model: async () => {
      throw Error('Unexpected model call')
    },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  await mkdir('.local', { recursive: true })
  browser = await launchUiBrowser()
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  await useCachedWeather(page)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(6000)
  const el = (selector) => page.locator(selector)
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const shot = async (name) => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, name)
    await page.screenshot({ path: '.local/' + engine + '-' + name + '.png', animations: 'disabled' })
  }
  const state = () => fetch(url + '/api/state').then((r) => r.json())
  const select = async (route) => {
    await page.evaluate((hash) => {
      location.hash = hash
    }, route)
    await el(route.split('/')[0] === 'calendar' ? 'main.page-tasks [data-task-view=calendar] .cal-grid' : 'main.page-' + route.split('/')[0]).waitFor()
  }
  const checkCalendarFrame = async (width) => {
    // The month is open by default. Its frame must remain square when toggled.
    const month = el('.month-open .week-days button')
    await month.nth(27).waitFor()
    const initial = await el('.week').boundingBox()
    await btn('收起月历').click()
    await page.waitForFunction(() => document.querySelectorAll('.week-days button[data-date]').length === 7)
    const collapsed = await el('.week').boundingBox()
    await btn('展开月历').click()
    await month.nth(27).waitFor()
    const final = await el('.week').boundingBox()
    for (const [phase, box] of Object.entries({ initial, collapsed, final })) {
      assert.ok(
        Math.abs(box.width - box.height) < 1 && Math.abs(box.height - initial.height) < 1,
        `${engine} at ${width}px, ${phase} calendar = ${box.width} × ${box.height}, initial height ${initial.height}`,
      )
    }
  }
  await page.goto(url)
  await el('.day-off').waitFor()
  await shot('empty')
  const library = el('.app-library:popover-open')
  // A deliberate click used to miss an attachment button while the
  // expanded composer was collapsing on mousedown.
  const attachStart = await el('.home-compose .attach-trigger').boundingBox()
  await el('.home-compose textarea').focus()
  await el('.home-compose .attach-trigger').click({ delay: 150 })
  await el('.home-compose .attach-popover').waitFor()
  const attachEnd = await el('.home-compose .attach-trigger').boundingBox()
  assert.ok(Math.abs(attachStart.x - attachEnd.x) < 3, 'composer expands around fixed buttons')
  await page.keyboard.press('Escape')
  await el('.home-compose .attach-popover').waitFor({ state: 'detached' })
  const toggleCompact = async () => {
    await btn('更多功能').click()
    await library.waitFor()
    await btn('紧凑导航').click()
    await btn('关闭菜单').click()
    await library.waitFor({ state: 'hidden' })
  }
  assert.equal(
    await page.evaluate(() =>
      performance.getEntriesByType('resource').some((r) =>
        /\/(dbstudio|github-stars|mcp|query-editor|editor-core|notes|sql-format|meetings|voice|task-detail|tools|search-results|notifications-page)-.*\.js/.test(r.name),
      ),
    ),
    false,
  )
  assert.ok(
    await page.evaluate(
      () =>
        CSS.supports('backdrop-filter', 'blur(10px)') ||
        CSS.supports('-webkit-backdrop-filter', 'blur(10px)'),
    ),
  )
  const panel = el('.appearance-panel')
  await btn('外观').click()
  await panel.waitFor()
  const gallery = panel.getByRole('group', { name: '外观主题', exact: true })
  const themes = gallery.getByRole('button')
  await themes.first().waitFor()
  const allThemes = await themes.count()
  const currentScene = await el('html').getAttribute('data-scene')
  await page.waitForFunction(() => {
    const tile = document.querySelector('.scene-options button span')
    return tile && getComputedStyle(tile).backgroundImage !== 'none'
  })
  assert.ok(
    await themes.last().locator('span').evaluate((tile) => getComputedStyle(tile).backgroundImage === 'none'),
    '外观首次打开时不下载屏幕外的最后一屏缩略图',
  )
  await btn('伙伴', panel).click()
  assert.equal(await themes.count(), 3)
  assert.equal(await gallery.locator('button[tabindex="0"]').count(), 1)
  await themes.first().press('ArrowRight')
  assert.ok(await themes.nth(1).evaluate((button) => button === document.activeElement))
  await page.keyboard.press('End')
  assert.ok(await themes.last().evaluate((button) => button === document.activeElement))
  await btn('生肖', panel).click()
  assert.equal(await themes.count(), 12)
  await themes.first().press('ArrowDown')
  assert.ok(await themes.nth(4).evaluate((button) => button === document.activeElement))
  await page.keyboard.press('ArrowUp')
  assert.ok(await themes.first().evaluate((button) => button === document.activeElement))
  await btn('全部', panel).click()
  assert.equal(await themes.count(), allThemes)
  assert.equal(await el('html').getAttribute('data-scene'), currentScene, '浏览主题不更换壁纸')
  await btn('海岸', panel).click()
  await panel.getByLabel('玻璃通透度').press('ArrowRight')
  await panel.getByLabel('磨砂强度').press('End')
  await btn('完成', panel).click()
  await panel.locator('.scene-options').waitFor({ state: 'detached' })
  await page.reload()
  await el('.week-days').waitFor()
  assert.equal(await el('html').getAttribute('data-scene'), 'coast')
  assert.equal(await panel.locator('.scene-options').count(), 0, '刷新后外观设置应按需加载')
  await btn('外观').click()
  assert.equal(await panel.getByLabel('玻璃通透度').inputValue(), '57')
  assert.equal(await panel.getByLabel('磨砂强度').inputValue(), '40')
  await btn('完成', panel).click()
  const frost = async (selector, pseudo = null) =>
    el(selector).evaluate((node, pseudo) => {
      const style = getComputedStyle(node, pseudo)
      return style.backdropFilter || style.webkitBackdropFilter
    }, pseudo)
  for (const pane of ['.dock', '.day-list', '.home-compose', '.week', '.agenda', '.search-button']) {
    assert.match(await frost(pane), /blur\(40px\)/, pane)
  }
  await btn('外观').click()
  await btn('暮色', panel).click()
  await btn('恢复默认', panel).click()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await el('html').getAttribute('data-scene'), 'tide')
  // Sliding across the dock previews pages, without navigating until
  // release. Leaving the bar vertically cancels the whole gesture.
  const checkHighlight = () =>
    page.waitForFunction(() => {
      const port = document.querySelector('.dock .port.active')?.getBoundingClientRect()
      const glass = document.querySelector('.dock > .liquid-selection')?.getBoundingClientRect()
      return (
        port?.width > 0 &&
        glass &&
        ['left', 'right', 'top', 'bottom'].every((edge) => Math.abs(port[edge] - glass[edge]) <= 1.5)
      )
    })
  await checkHighlight()
  const dockSlide = async (destination, cancel = false) => {
    const origin = await el('.dock .today').boundingBox()
    const target = await el('.dock .' + destination).boundingBox()
    const x = target.x + target.width / 2
    const y = target.y + target.height / 2
    await page.mouse.move(origin.x + origin.width / 2, y)
    await page.mouse.down()
    await page.mouse.move(x, y, { steps: 10 })
    await el('.dock[data-sliding] .active.' + destination).waitFor()
    assert.ok(await el('main.page-today').isVisible())
    if (cancel) await page.mouse.move(x, y + 120)
    await page.mouse.up()
    await el('.dock[data-sliding]').waitFor({ state: 'hidden' })
  }
  await dockSlide('projects', true)
  await el('.dock .today.active').waitFor()
  await checkHighlight()
  await dockSlide('launcher')
  await library.waitFor()
  await checkHighlight()
  await page.keyboard.press('Escape')
  await library.waitFor({ state: 'hidden' })
  await el('.dock .today').press('ArrowRight')
  assert.ok(await el('.dock .tasks').evaluate((node) => document.activeElement === node))
  await toggleCompact()
  await page.reload()
  await el('.compact').waitFor()
  await shot('dock')
  await el('.dock a[href="#tasks"]').click()
  await el('.page-tasks').waitFor()
  await checkHighlight()
  await btn('新建待办').click()
  const editor = el('[data-page-surface]')
  await editor.waitFor()
  for (const pane of ['.soul-page-header', '.soul-page-card']) {
    const surfaces = editor.locator(pane)
    const count = await surfaces.count()
    assert.ok(count > 0, pane)
    for (let i = 0; i < count; i++) {
      const blur = await surfaces.nth(i).evaluate((node) => {
        const style = getComputedStyle(node)
        return style.backdropFilter || style.webkitBackdropFilter
      })
      assert.match(blur, /blur\(14px\)/, pane)
    }
  }
  const dock = await el('.dock').boundingBox()
  const editorFrame = await editor.locator('.soul-page-shell').boundingBox()
  assert.ok(editorFrame.y >= dock.y + dock.height && editorFrame.x > 0)
  assert.ok(editorFrame.x + editorFrame.width <= page.viewportSize().width)
  const description = editor.locator('textarea').first()
  await description.fill('测试输入焦点')
  const refresh = page.waitForResponse((r) => r.url().endsWith('/api/state'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await refresh
  assert.ok(await description.evaluate((e) => e === document.activeElement))
  await btn('外观').click()
  await panel.waitFor()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await description.inputValue(), '测试输入焦点')
  await page.setViewportSize({ width: 375, height: 812 })
  const editorHeader = editor.locator('.soul-page-header')
  assert.ok(
    await editorHeader.evaluate((node) => node.scrollHeight <= node.clientHeight + 1),
    'editor heading fits on mobile',
  )
  await shot('mobileEditor')
  const scrollArea = editor.locator('.record-fields')
  const beforeScroll = await editor.locator('.editor .actions').boundingBox()
  await scrollArea.evaluate((node) => (node.scrollTop = node.scrollHeight))
  assert.ok(await scrollArea.evaluate((node) => node.scrollTop > 0))
  const afterScroll = await editor.locator('.editor .actions').boundingBox()
  assert.ok(
    Math.abs(beforeScroll.y - afterScroll.y) < 1 &&
      afterScroll.y >= (await scrollArea.boundingBox()).y + (await scrollArea.boundingBox()).height - 1,
    'editor fields scroll without moving or crossing the action bar',
  )
  assert.ok(
    await editor.locator('.editor .actions').evaluate((node) => {
      const rect = node.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= innerHeight
    }),
    'editor actions visible after scrolling',
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.keyboard.press('Escape')
  await editor.waitFor({ state: 'detached' })
  await toggleCompact()
  await select('today')
  await page.getByLabel('快速添加待办').fill('未保存的草稿')
  await el('.week-days button[aria-pressed=true]').press('ArrowDown')
  const next = local().plus({ days: 7 }).toISODate()
  const quick = page.getByLabel('快速添加待办')
  assert.equal(await quick.inputValue(), '')
  await quick.fill('下周读书小组')
  await quick.press('Enter')
  await el('.day-list .task-row').waitFor()
  assert.equal((await state()).records.find((x) => x.title === '下周读书小组').planDate, next)
  await btn('回到今天').click()
  await el('.day-off').waitFor()
  assert.equal(await quick.inputValue(), '未保存的草稿')
  await quick.fill('收拾画具')
  await quick.press('Enter')
  const complete = btn('完成收拾画具')
  assert.equal(
    await complete.evaluate((node) => {
      const row = node.closest('.task-row')
      const style = getComputedStyle(row)
      return Number(style.opacity) === 1 && style.translate === 'none'
    }),
    true,
    'A newly added task must be visible at its final position immediately',
  )
  const [completion] = await Promise.all([
    page.waitForResponse((res) => res.url() === url + '/api/records' && res.request().method() === 'POST'),
    complete.click(),
  ])
  assert.equal(completion.status(), 200)
  await el('.finished').waitFor()
  assert.equal((await state()).records.find((x) => x.title === '收拾画具').status, 'completed')
  // The tick may finish animating, but the old row must stop accepting input
  // immediately and leave the DOM once the animation ends.
  assert.equal(await btn('完成收拾画具').count(), 0)
  await el('.day-entry .task-row').waitFor({ state: 'detached' })
  await checkCalendarFrame(1440)
  await btn('下一月').click()
  await btn('上一月').click()
  await btn('收起月历').click()
  if (await btn('回到今天').isVisible()) await btn('回到今天').click()
  await btn('下一周').click()
  await el('.day-list .task-row').waitFor()
  await btn('上一周').click()
  await el('.finished').waitFor()
  // Follow the drag in place, cancel a short gesture, then hand the
  // completed selection to the calendar without losing the chosen day.
  const turn = async (amount) => {
    const track = el('.date-track')
    await el('.date-preview').waitFor({ state: 'detached' })
    const rect = await track.boundingBox()
    const x = rect.x + rect.width / 2
    const y = rect.y + rect.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + amount, y, { steps: 7 })
    await el('.date-preview[inert]').waitFor({ state: 'attached' })
    await page.waitForFunction(
      (left) => Math.abs(document.querySelector('.date-track').getBoundingClientRect().left - left) < 2,
      rect.x + amount,
    )
    await page.mouse.up()
    await el('.date-preview').waitFor({ state: 'detached' })
  }
  const selectedDate = async () => el('.date-track [data-date][aria-pressed=true]').getAttribute('data-date')
  const originalDay = await selectedDate()
  await turn(-21)
  assert.equal(await selectedDate(), originalDay)
  await turn(-126)
  assert.equal(await selectedDate(), next)
  await el('.week-heading a').click()
  await el('.cal-grid.month').waitFor()
  assert.equal(await selectedDate(), next)
  await page.getByRole('tab', { name: '周视图' }).click()
  await turn(140)
  assert.equal(await selectedDate(), originalDay)
  await el('.cal-cell button.cal-day-num[aria-pressed=true]').press('PageDown')
  assert.equal(await selectedDate(), next)
  await select('calendar/2028-02-29')
  await el('.cal-grid.month [aria-pressed=true][data-date="2028-02-29"]').waitFor()
  await el('.cal-cell button.cal-day-num[aria-pressed=true]').press('ArrowRight')
  await el('.cal-cell button.cal-day-num[data-date="2028-03-01"]:focus').waitFor()
  await select('today')
  await btn('开始专注').click()
  await el('.focus-preview').waitFor()
  await shot('launcher')
  await btn('自由正计时').click()
  assert.equal(await el('.focus-preview strong').innerText(), '00:00')
  await btn('番茄钟').click()
  await btn('严格').click()
  await btn('开始专注').click()
  const overlay = el('.focus-overlay')
  await overlay.waitFor()
  await shot('timer')
  await page.keyboard.press('Meta+k')
  assert.ok(!page.url().endsWith('#search'))
  assert.equal(await el('dialog.search-window').count(), 0)
  await btn('暂停', overlay).click()
  await btn('继续', overlay).waitFor()
  assert.equal(await overlay.getAttribute('data-running'), 'false')
  await btn('继续', overlay).click()
  await btn('暂停', overlay).waitFor()
  await page.setViewportSize({ width: 375, height: 812 })
  await shot('timerMobile')
  await btn('取消专注', overlay).click()
  await shot('cancelMobile')
  await btn('确认取消', overlay).click()
  await overlay.waitFor({ state: 'detached' })
  await select('today')
  await btn('开始专注').click()
  await el('.focus-preview').waitFor()
  await btn('自由正计时').click()
  await btn('严格').click()
  await btn('开始专注').click()
  await btn('结束并结算', overlay).click()
  await el('.focus-review-form').waitFor()
  await btn('保存为专注记录').waitFor()
  await btn('仅保留时长，暂不写记录').click()
  await el('.week').waitFor()
  await btn('更多功能').click()
  await library.waitFor()
  assert.equal(await library.locator('.launch-grid .launch-item').count(), 12)
  assert.equal(await library.locator('.launch-grid a[href="#calendar"]').count(), 0)
  assert.equal(await library.getByRole('link', { name: '笔记', exact: true }).getAttribute('href'), '#notes')
  await shot('drawer')
  await btn('关闭菜单').click()
  await library.waitFor({ state: 'hidden' })
  await btn('外观').click()
  await panel.waitFor()
  await btn('完成', panel).click()
  await library.waitFor({ state: 'hidden' })
  await btn('更多功能').click()
  await page.keyboard.press('Escape')
  await library.waitFor({ state: 'hidden' })
  await select('tasks')
  const selectedTab = el('.view-switcher button[aria-selected="true"]')
  await selectedTab.press('End')
  assert.equal(await selectedTab.innerText(), '四象限')
  await selectedTab.press('Home')
  assert.equal(await selectedTab.innerText(), '列表')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [
    [568, 320],
    [844, 390],
    [932, 430],
  ]) {
    await page.setViewportSize({ width, height })
    await select('today')
    await checkHighlight()
    const dock = await el('.dock').boundingBox()
    const week = await el('.week').boundingBox()
    assert.ok(dock.y + dock.height <= week.y, 'landscape dock must not cover the calendar')
    assert.ok(await el('.dock').evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      0,
      'landscape ' + width,
    )
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await btn('收起月历').click()
  await btn('下一周').click()
  await btn('在所选日期新建待办').click()
  await editor.waitFor()
  assert.equal(await editor.getByLabel('计划日期', { exact: true }).inputValue(), next)
  await page.keyboard.press('Escape')
  await editor.waitFor({ state: 'detached' })
  await toggleCompact()
  assert.ok(await el('.dock .today .port-label').isHidden(), 'phone compact mode hides labels')
  await toggleCompact()
  assert.ok(await el('.dock .today .port-label').isVisible())
  await select('chat')
  for (const [width, start, height] of [
    [390, 844, 482],
    [768, 1024, 620],
  ]) {
    await page.setViewportSize({ width, height: start })
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await el('.chat-bottom textarea').focus()
    await page.setViewportSize({ width, height })
    await el('html[data-keyboard]').waitFor()
    assert.ok(await el('.dock').isHidden())
    assert.ok(await el('.chat-bottom .send').evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight))
    await el('.chat-bottom textarea').blur()
    await el('html[data-keyboard]').waitFor({ state: 'detached' })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await select('learning')
  const heatmap = el('.heatmap-cell[tabindex="0"]')
  await heatmap.press('ArrowLeft')
  await page.waitForFunction(() => document.activeElement.matches('.heatmap-cell[tabindex="0"]'))
  assert.equal(await heatmap.count(), 1)
  assert.equal(await heatmap.getAttribute('data-date'), local().minus({ days: 7 }).toISODate())
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.matches('.heatmap-cell')), false)
  for (const width of [320, 390, 768, 980, 1366]) {
    await page.setViewportSize({ width, height: 820 })
    await select('today')
    await checkCalendarFrame(width)
    await btn('下一月').click()
    await btn('上一月').click()
    await btn('收起月历').click()
    if (await btn('回到今天').isVisible()) await btn('回到今天').click()
    await btn('下一周').click()
    await el('.day-list .task-row').waitFor()
    await btn('回到今天').click()
    assert.equal(await page.evaluate(() => getComputedStyle(document.body, '::after').animationName), 'none')
    for (const route of [
      'today',
      'tasks',
      'projects',
      'people',
      'chat',
      'learning',
      'meetings',
      'automations',
      'calendar',
      'memory',
      'history',
      'trash',
      'modules',
      'models',
      'workspaces',
      'notifications',
      'focus',
    ]) {
      await select(route)
      assert.equal(await el('main .loading[role=alert]').count(), 0, route)
      const sheet = el(
        [
          'main .work-sheet',
          'main .soul-page-content:not(:has(>.sp-kpi-grid,>.sp-two-col))',
          'main .soul-page-content > .sp-kpi-grid',
          'main .soul-page-content > .sp-two-col .soul-page-card',
        ].join(','),
      ).first()
      const filter = (await sheet.count())
        ? await sheet.evaluate((el) => {
            const style = getComputedStyle(el, '::before')
            return style.backdropFilter || style.webkitBackdropFilter
          })
        : route === 'today'
          ? await frost('.day-list')
          : route === 'chat'
            ? await frost('.chat-page .transcript,.chat-page.welcome')
            : route === 'calendar'
              ? await frost('.task-panel.lens')
              : ['tasks', 'projects'].includes(route)
                ? await frost('.collection-panel.lens, .collection-stage > .view-toolbar')
                : await frost('main', '::before')
      assert.match(filter, /blur\(/, route + ' at ' + width)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      assert.equal(overflow, 0, route + ' at ' + width)
    }
    const urlBefore = page.url()
    await btn('搜索').click()
    const panel = el('dialog.search-window[open]')
    await panel.waitFor()
    assert.match(await frost('dialog.search-window'), /blur\(/)
    assert.equal(page.url(), urlBefore)
    const { width: w, height: h } = await panel.boundingBox()
    assert.ok(w < width && h < 820, 'search must stay inside the viewport at ' + width)
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    assert.equal(page.url(), urlBefore)
  }
  // Advance less than the regular five-second poll. The clock must
  // refresh the day's work independently when Shanghai crosses midnight.
  await page.close()
  // A controlling worker in WebKit can bypass page.route after the first
  // request. Advance the real server clock too, exercising its ETag change.
  workspaceTime = local().set({
    year: 2026, month: 12, day: 31, hour: 23, minute: 59, second: 58, millisecond: 500,
  })
  const midnight = await browser.newPage({ timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' })
  await useCachedWeather(midnight, workspaceTime.toMillis())
  midnight.on('pageerror', (e) => errors.push(e.message))
  midnight.setDefaultTimeout(6000)
  await midnight.clock.install({ time: new Date('2026-12-31T23:59:54+08:00') })
  await midnight.clock.pauseAt(workspaceTime.toJSDate())
  const initialState = midnight.waitForResponse(url + '/api/state')
  await midnight.goto(url + '/#today')
  await (await initialState).finished()
  // A frozen clock can also freeze the transition out of the lazy page fallback.
  // Spend the first half-second of our 1650 ms budget on the initial render.
  await midnight.clock.runFor(500)
  const currentDay = (date) => midnight.locator(`.week-days [data-date="${date}"][aria-current=date][aria-pressed=true]`)
  await currentDay('2026-12-31').waitFor()
  assert.equal(await midnight.locator('.clock-face').getAttribute('aria-label'), '23:59')
  workspaceTime = workspaceTime.plus({ milliseconds: 1650 })
  await midnight.clock.runFor(1150)
  await currentDay('2027-01-01').waitFor()
  assert.equal(await midnight.locator('.clock-face').getAttribute('aria-label'), '00:00')
  await midnight.close()
  assert.deepEqual(errors, [])
  console.log(
    'Glass desktop/mobile checks passed: appearance, dock, editor focus, week/month, task dates, timer, library, reduced motion and 90 layout checks.',
  )
} finally {
  await browser?.close()
  if (server) await server[Symbol.asyncDispose]()
  await app?.locals.closeAgents()
  await close()
}
