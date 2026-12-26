import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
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
  browser = await chromium.launch({ channel: 'chrome' })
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
  await calendar.locator('.cal-cell[aria-pressed=true][data-date="' + tomorrow + '"]').waitFor()
  assert.equal(await calendar.locator('.cal-grid .cal-pill').count(), 1)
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
      await cold.addInitScript((data) => {
        localStorage.setItem('soulstack.mobile.snapshot.v1', JSON.stringify({ savedAt: Date.now(), data }))
      }, { ...snapshot, records: [] })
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
