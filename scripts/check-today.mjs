// A long day must not push the composer or its send button below the window.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium, firefox, webkit } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { useCachedWeather } from './browser-weather.mjs'
import { local, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const app = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  listModels: async () => [],
  model: async () => {
    throw Error('Unexpected model request')
  },
})
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const engine = process.env.UI_ENGINE || 'chrome'
let browser
try {
  const now = local()
  const today = now.toISODate()
  const tomorrow = now.plus({ days: 1 }).toISODate()
  browser =
    engine === 'chrome'
      ? await chromium.launch({ channel: 'chrome' })
      : await { webkit, firefox }[engine].launch({ executablePath: process.env.UI_EXECUTABLE })
  const page = await browser.newPage({
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  })
  await useCachedWeather(page)
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const el = (selector) => page.locator(selector)
  const list = el('.day-window')
  const input = page.getByLabel('对话输入')
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height })
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
  }
  const check = async (label) => {
    const state = await page.evaluate(() => {
      const dock = document.querySelector('.dock').getBoundingClientRect()
      const bottom = dock.top > innerHeight / 2 ? dock.top : innerHeight
      const visible = (s) => {
        const el = document.querySelector('.home-compose' + s)
        const rect = el.getBoundingClientRect()
        const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        return (
          rect.top >= 0 && rect.bottom <= bottom && rect.width > 0 && rect.height > 0 && el.contains(center)
        )
      }
      const composer = document.querySelector('.home-compose').getBoundingClientRect()
      const quick = document.querySelector('.day-list .quick').getBoundingClientRect()
      return {
        width: innerWidth,
        height: innerHeight,
        top: composer.top,
        bottom: composer.bottom,
        overflow: document.documentElement.scrollHeight - innerHeight,
        visible: composer.top >= 0 && composer.bottom <= bottom && visible(' textarea') && visible(' .send'),
        addVisible: innerWidth <= 860 || quick.bottom <= composer.top,
      }
    })
    assert.ok(state.visible && state.addVisible && state.overflow <= 1, label + ' ' + JSON.stringify(state))
    return state
  }

  await page.goto('http://127.0.0.1:' + server.address().port + '/#today')
  await el('.day-off').waitFor()
  await el('.home-compose button.agent-mode-button').waitFor()
  const sizes = [
    [1470, 838],
    [1280, 720],
    [880, 550],
    [390, 844],
    [768, 1024],
    [844, 390],
    [414, 320],
  ]
  const initial = []
  for (const [w, h] of sizes) {
    await resize(w, h)
    initial.push(await check('empty day'))
  }

  // Seeding the disposable workspace also exercises the other column. Tasks
  // with reminders used to grow the calendar column beyond the viewport.
  await tx(pool, async (db) => {
    for (let i = 0; i < 40; i++) {
      const changes = { title: '核对项目计划与交付日期 ' + i, planDate: today }
      if (i < 6) changes.remindAt = tomorrow + 'T1' + i + ':00'
      await mutate(db, { op: 'create', kind: 'task', changes })
    }
  })
  await page.reload()
  await el('.day-window .task-row').nth(39).waitFor()
  await el('.home-compose button.agent-mode-button').waitFor()
  assert.equal(await el('.agenda .alarm').count(), 5)
  for (const [i, [w, h]] of sizes.entries()) {
    await resize(w, h)
    const before = await check('full day')
    assert.ok(Math.abs(initial[i].bottom - before.bottom) < 1, 'content changed composer position')
    const delta = await list.evaluate((node) => {
      const head = document.querySelector('.day-head')
      const add = document.querySelector('.day-list .quick')
      node.scrollTop = 0
      const y = head.getBoundingClientRect().y
      const bottom = add.getBoundingClientRect().bottom
      node.scrollTop = node.scrollHeight
      const last = node.querySelector('.day-entry:last-of-type .task-row')
      return {
        scrolled: node.scrollTop > 0,
        lastReachable: last.getBoundingClientRect().bottom <= node.getBoundingClientRect().bottom + 1,
        headerMoved: head.getBoundingClientRect().y !== y,
        addMoved: add.getBoundingClientRect().bottom !== bottom,
      }
    })
    assert.deepEqual(
      delta,
      { scrolled: true, lastReachable: true, headerMoved: false, addMoved: false },
      w + 'x' + h,
    )
    assert.deepEqual(await check('scrolled day'), before)
  }
  await resize(1280, 720)
  const before = await check('before keyboard scrolling')
  await list.evaluate((node) => (node.scrollTop = 0))
  await list.hover()
  await page.mouse.wheel(0, 280)
  await page.waitForFunction(() => document.querySelector('.day-window').scrollTop > 0)
  assert.deepEqual(await check('wheel scrolling'), before)
  await list.evaluate((node) => (node.scrollTop = 0))
  await list.press('PageDown')
  await page.waitForFunction(() => document.querySelector('.day-window').scrollTop > 0)
  assert.deepEqual(await check('keyboard scrolling'), before)
  const agenda = el('.agenda-window')
  await agenda.evaluate((node) => (node.scrollTop = node.scrollHeight))
  assert.ok(
    await agenda.evaluate((node) => {
      const link = node.querySelector('.rest .link').getBoundingClientRect()
      return node.scrollTop > 0 && link.bottom <= node.getBoundingClientRect().bottom + 1
    }),
  )
  assert.deepEqual(await check('scrolled reminders'), before)
  await input.fill('多行草稿\n'.repeat(15))
  await check('multi-line draft')
  await input.fill('')
  assert.equal(await el('.expand-month').getAttribute('aria-expanded'), 'true')
  await el('.month-open .week-days button').nth(27).waitFor()
  await check('expanded calendar')
  await el('.expand-month').click()
  await page.getByRole('button', { name: '下一周' }).click()
  await el('.day-off').waitFor()
  await page.getByRole('button', { name: '回到今天' }).click()
  await el('.day-window .task-row').nth(39).waitFor()
  assert.equal(await list.evaluate((n) => n.scrollTop), 0)
  await el('.day-window .check').first().click()
  await el('.finished summary').click()
  await el('.finished .task-row').waitFor()
  await check('expanded completed tasks')
  await page.getByLabel('多选文件').setInputFiles(
    Array.from({ length: 6 }, (_, i) => ({
      name: '需求' + i + '.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('本地测试'),
    })),
  )
  await el('.attachment-draft .attachment-row').first().waitFor()
  await input.fill('带附件的多行草稿\n'.repeat(15))
  for (const [w, h] of sizes) {
    await resize(w, h)
    await check('draft with attachments')
  }
  await input.blur()
  await resize(390, 844)
  await input.focus()
  await resize(390, 482)
  await el('html[data-keyboard]').waitFor()
  await check('phone keyboard')
  assert.deepEqual(errors, [])
  console.log(
    'Today passed: empty and busy days, independent scrolling, reminders, calendar, drafts and completed tasks.',
  )
} finally {
  await browser?.close()
  await app.locals.closeAgents()
  await server[Symbol.asyncDispose]()
  await close()
}
