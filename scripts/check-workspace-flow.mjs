// Exercise the production chunks, keyboard paths and non-destructive draft handoffs.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { launchUiBrowser } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { local, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { fixture } from '../tests/fixture.mjs'
import { useCachedWeather } from './browser-weather.mjs'

const { pool, close } = await fixture()
let browser, server, app, page
const errors = []
const calls = []
try {
  const now = local()
  const day = (n) => now.plus({ days: n }).toISODate()
  const today = day(0)
  const adjacent = now.day === now.daysInMonth ? day(-1) : day(1)
  const create = async (title, planDate, attrs = {}) =>
    tx(pool, (db) => mutate(db, { kind: 'task', op: 'create', changes: { title, planDate, ...attrs } }))
  await create('核对场地平面图', day(-2))
  await create('预约布展', adjacent)
  await create('确认参展作品清单', today, { priority: 'high', planTime: '14:30' })
  for (let i = 1; i <= 8; i++) await create('整理胶片 ' + i, today)

  app = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    model: async () => {
      calls.push('model')
      throw new Error('起草问题不应调用模型')
    },
    tagger: async () => [],
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  browser = await launchUiBrowser()
  page = await browser.newPage({
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1280, height: 720 },
    reducedMotion: 'reduce',
    // Playwright must see and hold the real chunk request. Worker retry and
    // offline recovery run with a controlling worker in check-route-recovery.
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(9000)
  page.on('pageerror', (e) => errors.push(e.message))
  await useCachedWeather(page)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const quick = page.getByLabel('快速添加待办')
  const rows = page.locator('.day-window .task-link')
  const search = page.getByLabel('全局搜索输入框')
  const searchFor = async (text) => {
    await page.keyboard.press('Control+k')
    await search.fill(text)
  }
  // A direct task link has never loaded the Today card's stylesheet.
  await page.goto(url + '#tasks')
  await page.locator('.task-panel .task-row').first().waitFor()
  const menu = page.locator('.app-library .library-content')
  assert.equal(await menu.count(), 0)
  await button('更多功能').click()
  await menu.getByRole('link', { name: '学习', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  assert.equal(
    await page.locator('.weather-atmosphere').evaluate((node) => getComputedStyle(node).position),
    'fixed',
  )
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1))
  await page.waitForFunction(() => document.querySelector('.weather-atmosphere').width > 2)
  await page.evaluate(() => {
    localStorage.removeItem('soulstack.weather.live.v2')
    window.dispatchEvent(new StorageEvent('storage', { key: 'soulstack.weather.live.v2' }))
  })
  assert.equal(await page.locator('html').getAttribute('data-weather'), 'none')
  assert.equal(await page.locator('.weather-atmosphere').evaluate((canvas) => canvas.width), 2)
  // Slow optional chunks must not trap users on a pending view. Navigate
  // back with the keyboard before allowing the first response to arrive.
  const viewChunk = '**/assets/task-matrix-*.js'
  const resume = Promise.withResolvers()
  await page.route(
    viewChunk,
    async (route) => {
      await resume.promise
      await route.continue()
    },
    { times: 1 },
  )
  const loading = page.waitForRequest(viewChunk)
  const tabs = page.getByRole('tablist', { name: '切换展示视图' })
  const tab = (name) => tabs.getByRole('tab', { name, exact: true, selected: true })
  try {
    await tab('列表').press('End')
    await loading
    await tab('四象限').waitFor()
    assert.ok(await tab('四象限').evaluate((el) => document.activeElement === el))
    await page.keyboard.press('Home')
    await tab('列表').waitFor()
    await page.locator('.task-panel .task-row').first().waitFor()
  } finally {
    resume.resolve()
  }
  await page.goto(url + '#today')
  await rows.first().waitFor()
  assert.match(await rows.first().innerText(), /核对场地平面图.*延误 2 天/s)
  const order = button('优先处理延误和重要待办')
  assert.equal(await order.getAttribute('aria-pressed'), 'true')
  await order.click()
  assert.equal(await order.getAttribute('aria-pressed'), 'false')
  assert.match(await rows.first().innerText(), /整理胶片/)
  await order.click()
  assert.equal(await order.getAttribute('aria-pressed'), 'true')
  await quick.fill('暂时不提交')
  assert.equal(
    await quick.evaluate(
      (el) =>
        !el.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            isComposing: true,
            cancelable: true,
            bubbles: true,
          }),
        ),
    ),
    true,
  )
  const list = page.locator('.day-window')
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await rows.last().click()
  await page.getByLabel('待办标题', { exact: true }).waitFor()
  await page.goBack()
  await quick.waitFor()
  assert.equal(await quick.inputValue(), '暂时不提交')
  assert.ok(await list.evaluate((el) => el.scrollTop > 0))
  await page.locator('.week [data-date="' + adjacent + '"]').click()
  await rows.filter({ hasText: '预约布展' }).click()
  await page.getByLabel('待办标题', { exact: true }).waitFor()
  await page.goBack()
  await page.locator('.week [data-date="' + adjacent + '"][aria-pressed=true]').waitFor()
  assert.equal(await quick.inputValue(), '')
  await page.locator('.week [data-date="' + today + '"]').click()
  assert.equal(await quick.inputValue(), '暂时不提交')

  // Return while a quick save is still in flight. The previous visit retains
  // both the text and its write lock until the server acknowledges it.
  const blocked = Promise.withResolvers()
  const requests = []
  await page.route('**/api/records', async (route) => {
    requests.push(route.request().postDataJSON())
    await blocked.promise
    await route.continue()
  })
  const posted = page.waitForRequest(url + 'api/records')
  await quick.fill('提交后返回查看')
  await quick.press('Enter')
  await posted
  await rows.first().click()
  await page.getByLabel('待办标题', { exact: true }).waitFor()
  await page.goBack()
  await quick.waitFor()
  assert.equal(await quick.inputValue(), '提交后返回查看')
  assert.ok(await page.locator('.quick [type="submit"]').isDisabled())
  await quick.press('Enter')
  blocked.resolve()
  await rows.filter({ hasText: '提交后返回查看' }).waitFor()
  assert.equal(requests.length, 1)
  assert.equal(await quick.inputValue(), '')
  await page.unroute('**/api/records')

  const home = page.locator('.capture textarea')
  const saved = Promise.withResolvers()
  await page.route(
    '**/api/notes',
    async (route) => {
      await saved.promise
      await route.continue()
    },
    { times: 1 },
  )
  await home.fill('把策展人名单记在本地')
  const postNote = page.waitForRequest(url + 'api/notes')
  const clip = page.waitForResponse(url + 'api/notes')
  await button('存笔记').click()
  assert.equal((await postNote).postDataJSON().markdown, '把策展人名单记在本地')
  await home.fill('这是下一条草稿')
  saved.resolve()
  const { note } = await (await clip).json()
  assert.equal(note.agentAllowed, false)
  assert.match(note.path, /^速记\//)
  await page.getByText('已存入私密速记', { exact: true }).waitFor()
  assert.equal(await home.inputValue(), '这是下一条草稿')
  await home.fill('')
  assert.deepEqual(calls, [])

  await button('安排今天').click()
  // The previous page also has a composer until the chat chunk mounts.
  const composer = page.locator('.chat-page').getByLabel('对话输入')
  const plan = await composer.inputValue()
  assert.match(plan, /^今天有哪些待办要优先处理？.*本地日历/)
  await page.locator('.composer .local-plan').waitFor()
  await composer.fill(plan + '再帮我写一封邮件。')
  await page.locator('.composer button.model-trigger').waitFor()
  assert.equal(await page.locator('.composer .local-plan').count(), 0)
  await composer.fill(plan)
  await page.locator('.composer .local-plan').waitFor()
  assert.deepEqual(calls, [])
  const localTurn = page.waitForResponse(
    (res) => res.url() === url + 'api/chat' && res.request().method() === 'POST',
  )
  await composer.press('Enter')
  assert.ok((await localTurn).ok())
  await page
    .getByText(/按本地待办、日历时间块和会议计算/)
    .first()
    .waitFor()
  assert.deepEqual(calls, [])
  const firstTask = page.getByRole('link', { name: /核对场地平面图/ })
  await firstTask.waitFor()
  assert.equal(await page.locator('.day-answer li a').count(), 3)
  await firstTask.click()
  const taskTitle = page.getByLabel('待办标题', { exact: true })
  await taskTitle.waitFor()
  assert.equal(await taskTitle.inputValue(), '核对场地平面图')
  await page.goBack()
  await firstTask.waitFor()
  await page.reload()
  await firstTask.waitFor()
  const dayLink = page.getByRole('link', { name: '查看当天日历' })
  assert.equal(await dayLink.getAttribute('href'), '#tasks/calendar/' + today)
  await dayLink.click()
  await page.locator('.cal-cell button.cal-day-num[aria-pressed=true][data-date="' + today + '"]').waitFor()
  await page.goBack()
  await dayLink.waitFor()
  assert.deepEqual(calls, [])
  await page.goto(url + '#today')
  await rows.first().waitFor()

  await searchFor('  本月策展回顾  ')
  const dialog = page.locator('dialog.search-window')
  await dialog.getByText('没有找到匹配的记录').waitFor()
  // Returning from the task editor starts a fresh full-text search. Finish
  // it between pointer down and up to catch a moving project button.
  const details = Promise.withResolvers()
  await page.route(
    '**/api/search/details',
    async (route) => {
      await details.promise
      await route.continue()
    },
    { times: 1 },
  )
  for (const [kind, label] of [
    ['待办', '标题'],
    ['项目', '项目名称'],
  ]) {
    const createButton = dialog.getByRole('button', { name: '新建' + kind })
    if (kind === '待办') await createButton.click()
    else {
      await dialog.getByText('正在检索笔记与会议原文…').waitFor()
      const box = await createButton.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      try {
        details.resolve()
        await dialog.getByText('没有找到匹配的记录').waitFor()
        const after = await createButton.boundingBox()
        const offset = Math.max(Math.abs(after.x - box.x), Math.abs(after.y - box.y))
        assert.ok(offset <= 1, '检索完成时新建项目按钮移动了 ' + offset + 'px')
      } finally {
        await page.mouse.up()
      }
    }
    const editor = page.locator('[data-page-surface="true"]')
    assert.equal(await editor.getByLabel(label, { exact: true }).inputValue(), '本月策展回顾')
    await editor.getByRole('button', { name: '返回' }).click()
    await search.waitFor()
    assert.equal(await search.inputValue(), '  本月策展回顾  ')
  }
  await page.route('**/api/search/details', (route) => route.abort(), { times: 1 })
  await search.fill('核对 场地')
  await dialog.locator('.sp-result-item').first().waitFor()
  assert.equal(await dialog.locator('.sp-result-item strong mark').count(), 2)
  const retry = button('部分内容未加载，重试')
  await retry.waitFor()
  const retried = page.waitForResponse((r) => r.url().endsWith('/api/search/details') && r.ok())
  await retry.click()
  await retried
  await search.press('Enter')
  await page.getByLabel('待办标题', { exact: true }).waitFor()
  await page.goBack()
  await search.fill('')
  const overdue = dialog.locator('.search-shortcut').filter({ hasText: '核对场地平面图' })
  await overdue.waitFor()
  assert.equal((await overdue.innerText()).match(/已延误/g)?.length, 1)
  assert.match(await overdue.innerText(), /原定/)
  await button('清空最近搜索').click()
  assert.equal(await dialog.getByText('最近搜索', { exact: true }).count(), 0)
  await button('快捷操作').click()
  await search.fill('＞ 待办')
  await dialog.getByRole('option', { name: /待办日历/ }).waitFor()
  const first = await search.getAttribute('aria-activedescendant')
  await search.press('ArrowDown')
  assert.notEqual(await search.getAttribute('aria-activedescendant'), first)
  await search.fill('> 项目')
  await dialog.getByRole('option', { name: /新建项目/ }).waitFor()
  await search.fill('> 操作记录')
  await dialog.getByRole('option', { name: /操作记录/ }).waitFor()
  await search.press('Enter')
  await page.waitForURL(url + '#history')
  // The hash changes before React commits the new main and closes the dialog.
  await dialog.waitFor({ state: 'detached' })
  await page.locator('main.page-history .history-row').first().waitFor()
  await page.locator('.skip-link').focus()
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'main-content')
  assert.equal(page.url(), url + '#history')

  await page.goto(url + '#chat/compose')
  const draft = composer
  await draft.fill('保留已有草稿')
  await searchFor('下周策展')
  await button('问助手').click()
  await dialog.waitFor({ state: 'detached' })
  assert.match(await draft.inputValue(), /^保留已有草稿\n\n.*下周策展/)
  assert.deepEqual(calls, [])

  await page.goto(url + '#tasks')
  const query = page.getByLabel('搜索待办', { exact: true })
  await query.fill('平面图　核对')
  const found = page.locator('.task-panel .task-row')
  await found.filter({ hasText: '核对场地平面图' }).waitFor()
  assert.equal(await found.count(), 1)
  await query.press('Escape')
  assert.equal(await query.inputValue(), '')
  assert.ok(await query.evaluate((input) => input === document.activeElement))
  await query.fill('不存在的标题')
  await button('清空待办搜索').click()
  assert.equal(await query.inputValue(), '')
  await query.fill('不存在的标题')
  await button('清除筛选').click()
  assert.equal(await query.inputValue(), '')
  await page.locator('.task-panel .task-row').first().waitFor()
  const periods = page.locator('.task-layout .collection-nav .segmented')
  const reminderPeriod = periods.getByRole('button', { name: '提醒', exact: true })
  for (const width of [320, 360, 375, 390, 430, 681, 768, 860, 980]) {
    await page.setViewportSize({ width, height: 844 })
    assert.ok(
      await periods.evaluate((group) => {
        const buttons = [...group.querySelectorAll('button')]
        return (
          buttons.length === 7 &&
          group.scrollWidth <= group.clientWidth + 1 &&
          buttons.every(
            (button) =>
              button.clientWidth >= 34 &&
              button.clientHeight >= 34 &&
              button.scrollWidth <= button.clientWidth + 1,
          )
        )
      }),
      width + 'px 待办时间筛选应完整可见并可点按',
    )
  }
  await page.setViewportSize({ width: 375, height: 812 })
  await reminderPeriod.click()
  assert.equal(await reminderPeriod.getAttribute('aria-pressed'), 'true')
  await page.setViewportSize({ width: 320, height: 640 })
  await periods.waitFor({ state: 'hidden' })
  await button('筛选待办，当前为提醒').click()
  await periods.waitFor()
  assert.equal(await reminderPeriod.getAttribute('aria-pressed'), 'true')
  await periods.getByRole('button', { name: '全部', exact: true }).click()
  await button('筛选待办').click()
  for (const [width, height] of [
    [390, 844],
    [320, 640],
    [768, 1024],
  ]) {
    await page.setViewportSize({ width, height })
    await searchFor('找不到的标题')
    await dialog.getByText('没有找到匹配的记录').waitFor()
    assert.ok(
      await dialog.evaluate((node) => {
        const footer = node.querySelector('footer')
        return (
          footer.scrollWidth <= footer.clientWidth + 1 &&
          node.getBoundingClientRect().bottom <= innerHeight + 1
        )
      }),
      '搜索操作应在 ' + width + 'px 视口内',
    )
    await search.press('Escape')
    await dialog.waitFor({ state: 'detached' })
  }
  await page.goto(url + '#today')
  await rows.first().waitFor()
  for (const width of [320, 375, 390, 768]) {
    await page.setViewportSize({ width, height: 844 })
    assert.ok(
      await page
        .locator('.widget-board-title small, .day-meta')
        .evaluateAll((elements) =>
          elements.every((el) => !el.clientWidth || el.scrollWidth <= el.clientWidth + 1),
        ),
      width + 'px 首页摘要和时刻不应横向截断',
    )
  }
  assert.deepEqual(errors, [])
  console.log('首页优先级、输入法、返回恢复、搜索重试与预填、快捷操作、草稿、筛选和窄屏布局通过')
} catch (error) {
  console.error('工作区检查失败', page?.url(), errors)
  throw error
} finally {
  await browser?.close()
  server?.closeAllConnections()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()))
  await app?.locals.closeAgents?.()
  await close()
}
