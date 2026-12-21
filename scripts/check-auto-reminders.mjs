import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { local } from '../server/db.mjs'
import { appFor } from '../server/app.mjs'

const { pool, close } = await fixture()
let browser, page, server, app
try {
  app = appFor(pool, { permissions: async () => ({ status: 'granted' }), listModels: async () => [] })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  await mkdir('.local', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'America/Los_Angeles',
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push(res.status() + ' ' + res.url())
  })
  const title = '核对样品清单'
  const now = local()
  const day = (days) => now.plus({ days }).toISODate()
  const expected = [day(9) + 'T09:00', day(10) + 'T08:45']
  const planned = [day(9) + 'T11:45', day(10) + 'T11:30']
  const state = async () =>
    (await (await fetch(url + '/api/state')).json()).records.find((t) => t.title === title)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const editor = page.locator('[data-page-surface] form.editor')
  const field = (name) => editor.getByLabel(name, { exact: true })
  const toggle = page.getByRole('checkbox', { name: '自动提醒', exact: true })
  const preview = page.getByRole('list', { name: '自动提醒预览' })
  const schedule = page.getByRole('list', { name: '自动提醒记录' })
  async function times(list, values) {
    const clocks = list.locator('li time')
    await list.locator('li time[datetime="' + values[0] + '"]').waitFor()
    await clocks.nth(values.length - 1).waitFor()
    assert.deepEqual(await clocks.evaluateAll((nodes) => nodes.map((node) => node.dateTime)), values)
  }

  // Clicking a past slot only sets its date, even in another browser timezone.
  await page.goto(url + '/#tasks/calendar/' + day(-1))
  await page.getByRole('tab', { name: '日视图', exact: true }).click()
  await page.getByRole('button', { name: /09:30 添加待办，已过时段/ }).click()
  await editor.waitFor()
  assert.equal(await field('计划日期').inputValue(), day(-1))
  assert.equal(await field('计划时间').inputValue(), '')
  assert.equal(await preview.count(), 0)
  await page.goto('about:blank')

  // Preview uses Beijing wall times even when the browser is in another zone.
  await page.goto(url + '/#tasks')
  await button('新建待办').click()
  await field('标题').fill(title)
  assert.equal(await toggle.isChecked(), true)
  assert.equal(await preview.count(), 0)
  assert.equal(await field('计划时间').isDisabled(), true)
  await field('计划日期').fill(day(10))
  await times(preview, expected)
  await field('标题').fill('小林生日')
  await times(preview, [day(3) + 'T08:00', day(9) + 'T08:00'])
  await field('标题').fill(title)
  await field('计划时间').fill('11:45')
  await times(preview, planned)
  await field('计划日期').fill('')
  assert.equal(await field('计划时间').isDisabled(), true)
  await field('计划日期').fill(day(10))
  assert.equal(await field('计划时间').inputValue(), '')
  await field('计划时间').fill('11:45')
  await toggle.uncheck()
  await preview.waitFor({ state: 'detached' })
  await toggle.check()
  await times(preview, planned)
  await editor.getByRole('button', { name: '保存', exact: true }).click()
  await editor.waitFor({ state: 'detached' })
  const task = await state()
  assert.equal(task.remindAt, null)
  assert.equal(task.planTime, '11:45')
  assert.deepEqual(
    task.autoReminders.map((r) => r.time),
    planned,
  )

  // Two deliveries, one task in filters.
  await page.goto(url + '/#notifications')
  await page.getByRole('tab', { name: /即将触发/ }).click()
  const upcoming = page.locator('[data-view="notification-upcoming"] .sp-info-row').filter({ hasText: title })
  await upcoming.nth(1).waitFor()
  assert.equal(await upcoming.count(), 2)
  for (const [i, value] of planned.entries())
    assert.ok((await upcoming.nth(i).innerText()).includes(value.replace('T', ' ')))
  await page.goto(url + '/#today')
  await page.locator('.agenda .alarm').filter({ hasText: title }).first().waitFor()
  await page.goto(url + '/#tasks/reminders')
  const row = page.locator('.task-row').filter({ hasText: title })
  await row.locator('.task-link').click()
  await times(schedule, planned)
  await page.locator('.notif-override-chip').first().waitFor()
  await page.locator('#task-plan-time').fill('12:30')
  await times(schedule, [day(9) + 'T12:30', day(10) + 'T12:15'])

  // The original manual alarm remains an independently controlled delivery.
  const manual = day(10) + 'T14:30'
  const leads = [day(9) + 'T14:30', day(10) + 'T14:15']
  await page.locator('#task-remind-at').fill(manual)
  await times(preview, [day(9) + 'T12:30', day(10) + 'T12:15'])
  await button('保存提醒').click()
  await button('取消提醒').waitFor()
  await times(schedule, [day(9) + 'T12:30', day(10) + 'T12:15'])
  await button('清除计划时间').click()
  await times(schedule, leads)
  assert.equal((await state()).planTime, null)
  await toggle.click()
  await schedule.waitFor({ state: 'detached' })
  await page.reload()
  await button('取消提醒').waitFor()
  assert.equal(await toggle.isChecked(), false)
  assert.equal((await state()).remindAt, manual)
  assert.equal((await state()).autoReminders.length, 0)
  await toggle.click()
  await times(schedule, leads)
  await button('取消提醒').click()
  await button('取消提醒').waitFor({ state: 'detached' })
  await times(schedule, expected)

  await page.setViewportSize({ width: 375, height: 812 })
  await schedule.scrollIntoViewIfNeeded()
  assert.ok(await schedule.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.screenshot({ path: '.local/auto-reminders.png', animations: 'disabled' })
  await button('完成' + title).click()
  await button('重新开启' + title).waitFor()
  await schedule.waitFor({ state: 'detached' })
  assert.equal((await state()).autoReminders.length, 0)
  assert.deepEqual(errors, [])
  console.log(
    '自动提醒通过 · 北京时间预览、计划时间、生日、首页、提醒筛选、通知时间线、开关、手动提醒、完成和窄屏',
  )
} catch (error) {
  if (page) await page.screenshot({ path: '.local/auto-reminders-failed.png' }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  if (server) {
    await app.locals.closeAgents()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  }
  await close()
}
