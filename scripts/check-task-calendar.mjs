import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { launchUiBrowser } from './ui-browser.mjs'
import { fixture } from '../tests/fixture.mjs'
import { local, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { manageMeeting } from '../server/meetings.mjs'
import { appFor } from '../server/app.mjs'
import { useCachedWeather } from './browser-weather.mjs'

const { pool, close } = await fixture()
let browser, page, server, app
try {
  const day = local()
  const today = day.toISODate()
  const tomorrow = day.plus({ days: 1 }).toISODate()
  const yesterday = day.minus({ days: 1 }).toISODate()
  const add = async (kind, changes) =>
    (await tx(pool, (db) => mutate(db, { kind, changes, op: 'create' }))).record
  const project = await add('project', { title: '年报', dueDate: tomorrow })
  await add('milestone', { title: '确认终稿', projectId: project.id, dueDate: tomorrow })
  const task = await add('task', {
    title: '核对季度数据',
    planDate: tomorrow,
    dueDate: yesterday,
    projectId: project.id,
    inProgress: true,
    priority: 'high',
    tags: ['审计'],
  })
  await add('task', { title: '准备报告', planDate: tomorrow, projectId: project.id })
  await add('task', { title: '无关待办', planDate: today })
  await add('person', { title: '阿星', customFields: [{ name: '生日', value: '1996' + today.slice(4) }] })
  await tx(pool, (db) =>
    manageMeeting(db, { op: 'create', changes: { title: '线上审阅', status: 'completed', taskId: task.id } }),
  )
  app = appFor(pool, { permissions: async () => ({ status: 'granted' }), listModels: async () => [] })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  await mkdir('.local', { recursive: true })
  browser = await launchUiBrowser()
  page = await browser.newPage({ viewport: { width: 1440, height: 880 }, locale: 'zh-CN' })
  const errors = []
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push(res.status() + ' ' + res.url())
  })
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const tab = (name) => page.getByRole('tab', { name, exact: true }).click()
  const field = (name) => page.getByLabel(name, { exact: true })
  const filters = page.locator('.task-layout .collection-nav')
  const rows = page.locator('.task-row')
  const calendar = page.locator('.task-panel [data-task-view=calendar]')
  const detail = calendar.locator('.cal-detail-list')
  const state = async () =>
    (await (await fetch(url + '/api/state')).json()).records.filter((t) => t.kind === 'task')
  await page.goto(url + '/#tasks')
  await rows.nth(2).waitFor()
  assert.equal(await rows.count(), 3)
  await button('明天', filters).click()
  await field('筛选来源').selectOption('projects')
  await field('筛选项目').selectOption(project.id)
  await field('筛选状态').selectOption('delayed')
  await field('筛选优先级').selectOption('high')
  await field('搜索待办').fill('审计')
  assert.equal(await rows.count(), 1)
  await rows.getByText('已延误 1 天 · 进行中').waitFor()
  for (const name of ['卡片', '看板', '甘特图', '表格', '四象限', '日历']) {
    await tab(name)
    const pane = page.locator('.task-viewport')
    assert.ok((await pane.innerText()).includes(task.title), name)
    assert.ok(!(await pane.innerText()).includes('准备报告'), name)
    assert.equal(await field('筛选状态').inputValue(), 'delayed')
    assert.equal(await field('筛选来源').inputValue(), 'projects')
  }
  const selected = calendar.locator(
    '.cal-cell button.cal-day-num[aria-pressed=true][data-date="' + tomorrow + '"]',
  )
  await selected.waitFor()
  assert.equal(await calendar.locator('.cal-grid button button, .cal-grid [role="button"] button').count(), 0)
  assert.equal(await calendar.locator('.cal-grid .cal-pill').count(), 1)
  await selected.press('Tab')
  await calendar.locator('.cal-cell.selected .mini-cal-add:focus').waitFor()
  await page.keyboard.press('Tab')
  const event = calendar.locator('.cal-cell.selected button.cal-pill:focus')
  await event.waitFor()
  assert.ok((await event.innerText()).includes(task.title))
  await page.keyboard.press('Enter')
  await button('返回日历').click()
  await detail.getByText(task.title, { exact: true }).click()
  await button('返回日历').click()
  await detail.getByText(task.title, { exact: true }).waitFor()
  assert.equal(await field('筛选项目').inputValue(), project.id)
  assert.equal(await field('搜索待办').inputValue(), '审计')
  await button('重置', filters).click()
  await detail.getByText(/里程碑.*确认终稿/).waitFor()
  await field('筛选来源').selectOption('meetings')
  await field('筛选项目').selectOption(project.id)
  await tab('列表')
  await rows.getByText(task.title).waitFor()
  await page.locator('.source-events summary').click()
  await page
    .locator('.source-event')
    .getByText(/线上审阅/)
    .waitFor()
  await field('筛选项目').selectOption('all')
  await field('筛选来源').selectOption('birthdays')
  await page.locator('.source-event').getByText(/阿星/).waitFor()
  assert.equal(await rows.count(), 0)
  await tab('日历')
  await button('今天', filters).click()
  const wish = button('创建生日祝福待办 · 阿星')
  await wish.click()
  const editor = page.locator('form.editor')
  assert.equal(await editor.getByPlaceholder('填写待办标题').inputValue(), '祝阿星生日快乐')
  assert.equal(await editor.getByLabel('计划日期', { exact: true }).inputValue(), today)
  assert.equal((await state()).length, 3)
  await button('保存', editor).click()
  await detail.getByText('祝阿星生日快乐', { exact: true }).waitFor()
  assert.equal((await state()).length, 4)
  await wish.click()
  await button('返回日历').click()
  assert.equal((await state()).length, 4)
  await button('重置', filters).click()
  await detail.getByText(/线上审阅/).waitFor()
  await page.screenshot({ path: '.local/task-calendar-merged.png', animations: 'disabled' })
  await page.goto(url + '/#calendar/' + tomorrow)
  await detail.getByText(task.title, { exact: true }).waitFor()
  await tab('表格')
  await page.waitForURL('**/#tasks')
  await page.setViewportSize({ width: 375, height: 812 })
  await button('筛选待办').click()
  await field('筛选来源').selectOption('meetings')
  await button('筛选待办').click()
  await tab('日历')
  await calendar.locator('.cal-grid').waitFor()
  assert.equal(await field('筛选来源').inputValue(), 'meetings')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  await page.screenshot({ path: '.local/task-calendar-merged-mobile.png', animations: 'disabled' })

  await checkCompactMonth(browser, url, errors)

  // Hold the first state response. Local midnight, old links and compact
  // snapshots must not briefly show the previous day or report deleted data.
  const morning = new Date('2027-01-01T00:23:44+08:00')
  const snapshot = await (await fetch(url + '/api/state')).json()
  for (const route of ['today', 'tasks/' + task.id, 'task/' + task.id, 'project/' + project.id]) {
    const cold = await browser.newPage({ timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
    cold.setDefaultTimeout(6000)
    cold.on('pageerror', (e) => errors.push(e.message))
    await cold.clock.setFixedTime(morning)
    await useCachedWeather(cold, morning.getTime())
    if (route.startsWith('task/')) {
      await cold.addInitScript(
        (data) => {
          localStorage.setItem('soulstack.mobile.snapshot.v1', JSON.stringify({ savedAt: Date.now(), data }))
        },
        { ...snapshot, records: [] },
      )
    }
    const { promise, resolve } = Promise.withResolvers()
    await cold.route('**/api/state', async (request) => {
      await promise
      await request.fulfill({ json: { ...snapshot, today: '2027-01-01' } })
    })
    const response = cold.waitForResponse(url + '/api/state')
    try {
      await cold.goto(url + '/#' + route)
      if (route === 'today') {
        await cold.locator('.week-days [aria-current=date][data-date="2027-01-01"]').waitFor()
        assert.equal(await cold.locator('.clock-face').getAttribute('aria-label'), '00:23')
      } else {
        await cold.getByText('正在加载工作区…', { exact: true }).waitFor()
        assert.doesNotMatch(await cold.locator('body').innerText(), /不存在|已删除|回收站查看/)
      }
    } finally {
      resolve()
    }
    await (await response).finished()
    if (route.startsWith('task')) {
      await cold.waitForURL(url + '/#task/' + task.id)
      const title = cold.getByLabel('待办标题', { exact: true })
      await title.waitFor()
      assert.equal(await title.inputValue(), task.title)
    } else if (route.startsWith('project/')) {
      await cold.locator('.project-brief').getByText(project.title, { exact: true }).first().waitFor()
    }
    await cold.close()
  }
  console.log('慢速启动通过 · 北京时间元旦凌晨、待办新旧链接、缺项快照和项目详情')
  assert.deepEqual(errors, [])
  console.log('待办日历通过 · 七视图复合筛选、返回恢复、关联会议、生日草稿及防重复、旧链接、窄屏')
} catch (e) {
  if (page) await page.screenshot({ path: '.local/merged-failed.png' }).catch(() => {})
  throw e
} finally {
  await browser?.close()
  if (server) {
    await app.locals.closeAgents()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  }
  await close()
}

// August 2026 ends in the sixth row. A locator can be "visible" yet sit
// below a nested scroll pane. Check hit targets before Playwright scrolls.
async function checkCompactMonth(browser, url, errors) {
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  })
  phone.setDefaultTimeout(7000)
  phone.on('pageerror', (error) => errors.push(error.message))
  await useCachedWeather(phone)
  const date = '2026-08-31'
  const selected = phone.locator('.cal-cell.selected[data-cell-date] .cal-day-num')
  const resize = (width, height) => phone.setViewportSize({ width, height })
  const verifyMonth = (day, weeks = 0) =>
    phone.waitForFunction(
      ({ day, weeks }) => {
        const hit = (el) => {
          if (!el) return false
          const { x, y, width, height } = el.getBoundingClientRect()
          return (
            width > 0 && height > 0 && el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
          )
        }
        const days = [...document.querySelectorAll('.cal-cell[data-cell-date] .cal-day-num')]
        const target = days.find(
          (el) => el.dataset.date === day && el.getAttribute('aria-pressed') === 'true',
        )
        if (!hit(target) || !hit(document.querySelector('.cal-range-btn'))) return false
        if (scrollY || document.documentElement.scrollWidth > innerWidth + 1) return false
        if (!weeks) return true
        const top = target
          .closest('.cal-grid-wrap')
          .querySelector('.cal-weekdays')
          .getBoundingClientRect().bottom
        const bottom = Math.min(
          ...['.task-viewport', '.cal-workspace', '.cal-grid-wrap'].map(
            (selector) => target.closest(selector).getBoundingClientRect().bottom,
          ),
        )
        const visible = days.filter((button) => {
          const cell = button.closest('.cal-cell').getBoundingClientRect()
          return cell.top >= top - 1 && cell.bottom <= bottom + 1 && hit(button)
        })
        return days.length === 42 && visible.length >= weeks * 7
      },
      { day, weeks },
    )
  try {
    await phone.goto(url + '/#tasks/calendar/' + date)
    await selected.waitFor()
    assert.equal(await selected.getAttribute('data-date'), date)
    assert.ok(await selected.evaluate((el) => el.offsetWidth === el.offsetHeight), '触屏上的日期应保持圆形')
    await verifyMonth(date, 6)
    const toggle = phone.getByRole('button', { name: '筛选待办', exact: true })
    await toggle.click()
    await phone
      .locator('.task-layout .collection-nav .segmented')
      .getByRole('button', { name: '提醒' })
      .waitFor()
    await toggle.click()
    await resize(375, 812)
    await verifyMonth(date, 6)
    await resize(320, 640)
    await verifyMonth(date, 5)
    await resize(320, 568)
    await verifyMonth(date, 3)
    const range = phone.locator('.cal-nav .cal-range-btn')
    assert.ok(
      await range.evaluate((button) => {
        const title = button.querySelector('.cal-range-title')
        const size = parseFloat(getComputedStyle(title).fontSize)
        return title.offsetHeight < 2 * size && button.scrollWidth <= button.clientWidth + 1
      }),
      '窄屏下月份标题应完整显示在一行内',
    )
    // The previous date can also be a visible cell in the next month.
    // Capture the actual focus at each change, before the next paint.
    const focusTrace = await selected.evaluateHandle((button) => {
      button.focus({ preventScroll: true })
      const grid = button.closest('.cal-grid-wrap')
      const days = []
      let previous = button.dataset.date
      const observer = new MutationObserver(() => {
        const day = grid.querySelector('.cal-cell.selected[data-cell-date]')?.dataset.cellDate
        if (!day || day === previous) return
        previous = day
        days.push([day, document.activeElement.dataset.date])
      })
      observer.observe(grid, { subtree: true, childList: true, attributeFilter: ['aria-pressed'] })
      return { days, observer }
    })
    await phone.keyboard.press('ArrowRight')
    await verifyMonth('2026-09-01')
    await phone.keyboard.press('ArrowLeft')
    await verifyMonth(date)
    const trace = await focusTrace.evaluate(({ days, observer }) => {
      observer.disconnect()
      return days
    })
    await focusTrace.dispose()
    assert.deepEqual(trace, [
      ['2026-09-01', '2026-09-01'],
      [date, date],
    ])
    await resize(844, 390)
    await verifyMonth(date)
    for (const name of ['列表', '卡片', '看板', '甘特图', '表格', '四象限', '日历']) {
      await phone.getByRole('tab', { name, exact: true }).click()
      const view = phone.getByRole('region', { name: '待办' + name, exact: true })
      await view.waitFor()
      const space = await view.evaluate((area) => {
        const box = area.getBoundingClientRect()
        return Math.min(innerHeight, box.bottom) - Math.max(0, box.top)
      })
      assert.ok(space >= 100, '横屏待办' + name + '仅剩 ' + space + 'px')
    }
    await verifyMonth(date)
    await resize(667, 375)
    await verifyMonth(date)
    const appearance = phone.locator('.work-tools .appearance-trigger')
    assert.ok(
      await appearance.evaluate((button) => {
        const rect = button.getBoundingClientRect()
        return (
          rect.right <= innerWidth &&
          button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
        )
      }),
      '横屏顶栏的外观按钮必须完整可点',
    )
    await resize(568, 320)
    await phone.getByRole('tab', { name: '列表', exact: true }).click()
    const check = phone.locator('.task-panel .task-row .check').first()
    assert.ok(await check.evaluate((el) => el.offsetWidth === el.offsetHeight), '触屏勾选框应保持圆形')
    const bar = phone.getByRole('tablist', { name: '切换展示视图' })
    assert.ok(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), '横屏应展示全部七种待办视图')
    const search = phone.getByRole('textbox', { name: '搜索待办' })
    await search.fill('展览')
    assert.ok(await search.evaluate((el) => el.clientWidth >= 60), '清空按钮出现后仍应留出搜索词的空间')
    await search.press('Escape')
    assert.equal(await search.inputValue(), '')
    assert.ok(await search.evaluate((el) => el === document.activeElement))
    console.log('月历通过 · 六周、月末日期、跨月键盘导航、筛选切换与七种横屏视图')
  } finally {
    await phone.close()
  }
}
