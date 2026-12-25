import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { local, tx } from '../server/db.mjs'
import { startFocus, controlFocus } from '../server/focus.mjs'
import { get, mutate } from '../server/store.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const engine = process.env.UI_ENGINE || 'chrome'
let server, browser, app
try {
  let now = local().startOf('day').minus({ minutes: 1 })
  const title = '阅读《小王子》并记录一次短专注'
  const { record } = await tx(pool, (db) =>
    mutate(db, {
      kind: 'task',
      op: 'create',
      changes: { title, planDate: now.toISODate() },
    }),
  )
  const session = await tx(pool, (db) =>
    startFocus(db, { taskId: record.id, mode: 'pomodoro', focusMinutes: 25 }, now.minus({ minutes: 25 })),
  )
  await tx(pool, (db) =>
    controlFocus(db, { id: session.id, version: session.version, action: 'finish' }, now),
  )
  app = appFor(pool, {
    clock: () => now,
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  browser =
    engine === 'webkit'
      ? await webkit.launch({ executablePath: process.env.UI_EXECUTABLE })
      : await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({
    viewport: { width: 1440, height: 930 },
    reducedMotion: 'reduce',
    locale: 'zh-CN',
  })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url + '/#task/' + record.id)
  const hero = page.locator('.task-hero-badges')
  const group = page.getByRole('group', { name: '待办状态' })
  const selected = (label) => group.getByRole('button', { name: label, exact: true, pressed: true }).waitFor()
  await hero.getByText('进行中', { exact: true }).waitFor()
  await selected('进行中')
  await hero.getByText(/已专注\s*25\s*分钟/).waitFor()
  // No reload or task edit. Leave the detail open across Beijing midnight.
  now = now.plus({ minutes: 1 })
  await hero.getByText('已延误 1 天 · 进行中', { exact: true }).waitFor()
  await selected('进行中')
  const inspector = page.locator('.inspector-block').filter({ has: group })
  assert.doesNotMatch(await inspector.innerText(), /截止日已过/)
  assert.match(await inspector.innerText(), /计划日已过/)
  await mkdir('.local', { recursive: true })
  await page.screenshot({ path: '.local/task-delay-' + engine + '.png', animations: 'disabled' })
  await group.getByRole('button', { name: '未开始', exact: true }).click()
  await hero.getByText('已延误 1 天 · 未开始', { exact: true }).waitFor()
  await group.getByRole('button', { name: '进行中', exact: true }).click()
  await hero.getByText('已延误 1 天 · 进行中', { exact: true }).waitFor()
  const plan = page
    .locator('.inspector-block')
    .filter({ hasText: '计划日期' })
    .filter({ has: page.locator('.quick-date-chips') })
  await plan.getByRole('button', { name: '今天', exact: true }).click()
  await hero.getByText('进行中', { exact: true }).waitFor()
  const current = await get(pool, 'task', record.id)
  assert.equal(current.planDate, now.toISODate())
  assert.equal(current.dueDate, null)
  assert.equal(current.inProgress, true)
  assert.deepEqual(errors, [])
  console.log(engine, '已验证专注进度、跨日自动延误、手动重置与重新排期')
} finally {
  await browser?.close()
  server?.close()
  await app?.locals.closeAgents?.()
  await close()
}
