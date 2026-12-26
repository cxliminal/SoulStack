// Disposable db. The model is injected so the browser never sends records outside the fixture.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'
import { tx, local } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'

const { pool, close } = await fixture()
let browser, server, page, app
const errors = []
const screenshots = process.env.PLANNING_SCREENSHOTS
async function capture(label) {
  if (screenshots) {
    await mkdir(screenshots, { recursive: true })
    await page.screenshot({ path: screenshots + '/' + label + '.png', animations: 'disabled' })
  }
}
try {
  const day = local().plus({ weeks: 1 }).startOf('week')
  const date = day.toISODate()
  const tomorrow = day.plus({ days: 1 }).toISODate()
  const task = async (changes) =>
    (await tx(pool, (db) => mutate(db, { kind: 'task', op: 'create', changes }))).record
  const a = await task({
    title: '设计访谈提纲',
    estimateMinutes: 45,
    priority: 'high',
    dueDate: tomorrow,
    remindAt: tomorrow + 'T11:15',
  })
  const b = await task({ title: '校对文稿', planDate: date, estimateMinutes: 60 })
  app = appFor(pool, {
    clock: () => day.set({ hour: 8 }),
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    planningModel: async (_pool, { tasks, instruction }) => {
      assert.equal(instruction, '下午写作')
      assert.equal(tasks.length, 2)
      return [{ taskId: b.id, date, start: '14:30', reason: '下午集中校对' }]
    },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const state = async () => (await fetch(base + '/api/state')).json()
  browser =
    process.env.UI_ENGINE === 'webkit'
      ? await webkit.launch({ executablePath: process.env.UI_EXECUTABLE })
      : await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 1280, height: 820 },
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(6500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.url() + ' ' + r.status())
  })
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const pane = page.locator('section.plan-surface')
  const action = (name) => btn(name, pane).click()
  const fit = async (scope) =>
    assert.ok(await scope.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), '横向溢出')
  // Force a cold start where the shell renders before the state request.
  // The real workspace date is deliberately different from the browser's.
  const ready = Promise.withResolvers()
  await page.route(
    '**/api/state',
    async (route) => {
      await ready.promise
      await route.continue()
    },
    { times: 1 },
  )
  try {
    await page.goto(base + '/#calendar', { waitUntil: 'domcontentloaded' })
    await page.getByRole('status').filter({ hasText: '正在读取日历和工作时间' }).waitFor()
    assert.equal(await btn('空闲时间分析').count(), 0)
  } finally {
    ready.resolve()
  }
  await page.locator('.cal-panel-head').getByText(date, { exact: false }).first().waitFor()
  await btn('空闲时间分析').click()
  await action('工作时间')
  const work = pane.locator('input[type=checkbox]').last()
  if (await work.isChecked()) await work.uncheck()
  await action('保存工作时间')
  await pane.getByText(/7 天空闲/).waitFor()
  await action('返回')
  await pane.waitFor({ state: 'detached' })
  assert.equal((await state()).planning.hours.workdaysOnly, false)
  const create = async (title, from, to) => {
    await btn('时间块').click()
    await pane.locator('input[maxlength="500"]').fill(title)
    await pane.getByLabel('开始时间', { exact: true }).fill(from)
    await pane.getByLabel('结束时间', { exact: true }).fill(to)
  }
  await create('梳理材料', '09:00', '10:30')
  await action('保存时间块')
  await page.locator('.cal-detail-list').getByText('梳理材料').waitFor()
  await create('组内沟通', '10:00', '11:00')
  assert.ok(await btn('保存时间块', pane).isDisabled())
  await capture('conflict')
  await pane.getByText('仍然保留重叠时段').click()
  await action('保存时间块')
  await page.locator('.cal-cell.selected .cal-conflict-flag').waitFor()
  assert.deepEqual(
    (await state()).timeBlocks.map((block) => block.date),
    [date, date],
  )
  await page.locator('.conflict-count').click()
  await pane.getByText(/10:00–10:30 冲突/).waitFor()
  await capture('capacity')
  await action('返回')
  await btn('AI 排程').click()
  await action('全选结果')
  await pane.getByPlaceholder(/上午写作/).fill('下午写作')
  await action('工作时间')
  await btn('保存工作时间', pane).waitFor()
  await action('返回')
  assert.equal(await pane.getByPlaceholder(/上午写作/).inputValue(), '下午写作')
  assert.equal(await pane.locator('input[type="checkbox"]:checked').count(), 2)
  await capture('choose')
  await action('生成 AI 方案')
  await pane.getByText('下午集中校对').waitFor()
  assert.equal((await state()).timeBlocks.length, 2)
  await pane.getByText('设计访谈提纲').click()
  await capture('preview')
  await action('确认写入 1 项')
  await btn('撤销本次排程').waitFor()
  const after = await state()
  assert.equal(after.timeBlocks.length, 3)
  assert.equal(after.timeBlocks.find((i) => i.taskId === b.id).start, '14:30')
  assert.equal(after.records.find((i) => i.id === a.id).planDate, null)
  await page.locator('[data-slot="30"] .reservation-band').waitFor()
  await capture('applied')
  await btn('16:30 新建时间块').click()
  assert.equal(await pane.getByLabel('开始时间', { exact: true }).inputValue(), '16:30')
  await action('返回')
  await btn('撤销本次排程').click()
  await page.locator('.plan-undo').waitFor({ state: 'detached' })
  assert.equal((await state()).timeBlocks.length, 2)
  await page.locator('.cal-detail-list').getByText('组内沟通').click()
  await action('删除时间块')
  await action('确认删除')
  await pane.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.conflict-count').count(), 0)
  await page.goto(base + '/#tasks')
  await page.getByRole('tab', { name: '日历', exact: true }).click()
  await page
    .locator('.task-plan-queue button')
    .first()
    .dragTo(page.locator('.cal-cell[data-date="' + date + '"]'))
  await page
    .locator('.cal-cell[data-date="' + date + '"] .cal-pill')
    .filter({ hasText: a.title })
    .waitFor()
  const moved = (await state()).records.find((t) => t.id === a.id)
  assert.equal(moved.planDate, date)
  assert.equal(moved.dueDate, tomorrow)
  assert.equal(moved.remindAt, a.remindAt)
  await capture('tasks')
  await btn('查看 ' + date + ' 的当日日程').click()
  await page.locator('.cal-detail-list').getByText('梳理材料').waitFor()
  await page.setViewportSize({ width: 375, height: 812 })
  await btn('AI 排程').click()
  await action('全选结果')
  await fit(pane)
  const choices = pane.locator('.plan-choices')
  assert.ok((await choices.boundingBox()).height > 40)
  await choices.getByText('校对文稿').click()
  assert.equal(await choices.locator('input:checked').count(), 1)
  await choices.getByText('校对文稿').click()
  await capture('mobile')
  await action('仅本地排程')
  await pane.getByText(/本地排程 ·/).waitFor()
  await fit(pane)
  await action('确认写入 2 项')
  await btn('撤销本次排程').waitFor()
  await page.reload()
  await page.locator('.cal-detail-list').getByText(a.title).waitFor()
  assert.equal((await state()).timeBlocks.length, 3)
  assert.deepEqual(errors, [])
  console.log(
    '规划验收通过 · 工作时间、时间块、冲突、AI 预览与部分采纳、撤销、待办拖动、手机本地排程、刷新持久化',
  )
} catch (e) {
  console.error(errors)
  if (page) await capture('failure')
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
