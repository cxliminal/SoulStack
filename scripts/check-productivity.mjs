import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { fixture } from '../tests/fixture.mjs'

const isolatedBackup = await mkdtemp(join(tmpdir(), 'soulstack-e2e-backup-'))
const isolatedAudio = await mkdtemp(join(tmpdir(), 'soulstack-e2e-audio-'))
process.env.SOULSTACK_BACKUP_DIR = isolatedBackup
process.env.SOULSTACK_MEETING_AUDIO_DIR = isolatedAudio

const { pool, close } = await fixture()
const errors = []
let browser, page, server

try {
  // Seed sample data across tasks, projects, people birthdays
  const project = (
    await tx(pool, (db) =>
      mutate(db, { kind: 'project', op: 'create', changes: { title: '年度产品升级', dueDate: '2026-12-25' } }),
    )
  ).record
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'task',
      op: 'create',
      changes: { title: '核对日历排期', planDate: '2026-12-18', projectId: project.id },
    }),
  )
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'person',
      op: 'create',
      changes: { title: '林舟', customFields: [{ name: '生日', value: '1996-12-20' }] },
    }),
  )

  server = appFor(pool, {
    permissions: async () => ({ status: 'granted', detail: '测试授权' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`

  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--no-first-run'],
  })
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } })
  page = await context.newPage()
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text())
  })

  // 1) Open Calendar page & verify events + month/week/agenda + quick add
  await page.goto(url + '/#calendar')
  await page.waitForSelector('.cal-grid')
  await page.getByText('核对日历排期').first().waitFor()
  await page.getByText('林舟 · 生日').first().waitFor()

  // Quick-add a task on selected day
  await page.fill('input[aria-label="添加当日待办"]', '日历快捷录入验证')
  await page.click('.cal-quick-add button[type="submit"]')
  await page.locator('.cal-detail-list').getByText('日历快捷录入验证').waitFor()

  // Switch to Week and Agenda views
  await page.getByRole('tab', { name: '周视图' }).click()
  await page.waitForSelector('.cal-grid.week')
  await page.getByRole('tab', { name: '日程流' }).click()
  await page.waitForSelector('.cal-agenda')
  await page.getByRole('tab', { name: '月视图' }).click()

  await mkdir('.local', { recursive: true })
  await page.screenshot({ path: '.local/productivity-calendar-desktop.png', fullPage: false })

  // 2) Open Data & Tools modal: Holidays -> add custom override, Backups -> run manual backup, Menubar tab
  await page.getByRole('button', { name: '节假日设置' }).click()
  await page.waitForSelector('.tools-dialog')
  await page.fill('input[aria-label="覆盖日期"]', '2026-12-24')
  await page.fill('.tools-override-form input[type="text"]', '测试年假')
  await page.click('.tools-override-form button[type="submit"]')
  await page.locator('.tools-holiday-list').getByText('测试年假').waitFor()

  await page.getByRole('tab', { name: '自动备份与恢复' }).click()
  await page.getByRole('button', { name: '立即备份' }).click()
  await page.waitForSelector('.tools-run-row')

  await page.getByRole('tab', { name: '多格式导出与日历' }).click()
  await page.getByText('JSON 结构化全量导出').waitFor()
  await page.getByRole('tab', { name: '菜单栏快录助手' }).click()
  await page.getByText('⌥⇧ Space').first().waitFor()
  await page.screenshot({ path: '.local/productivity-tools-desktop.png', fullPage: false })

  // Close modal
  await page.keyboard.press('Escape')

  // 3) History page -> Receipt Undo flow
  await page.goto(url + '/#history')
  await page.waitForSelector('.history-row')
  await page.locator('.history-row', { hasText: '日历快捷录入验证' }).getByRole('button', { name: '撤回' }).click()
  await page.getByRole('heading',{name:'安全撤回检查'}).waitFor()
  await page.getByRole('button', { name: '撤回此操作' }).click()
  await page.getByRole('button', { name: '确认撤回' }).click()
  await page.locator('.history-row', { hasText: '已撤回' }).first().waitFor()

  // 4) Mobile 375px layout check (no horizontal overflow)
  const mobileCtx = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const mobilePage = await mobileCtx.newPage()
  mobilePage.on('pageerror', (e) => errors.push('mobile pageerror: ' + e.message))
  await mobilePage.goto(url + '/#calendar')
  await mobilePage.waitForSelector('.cal-grid')
  const overflow = await mobilePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  assert.equal(overflow, false, '375px 窄屏日历页出现横向溢出')
  await mobilePage.screenshot({ path: '.local/productivity-calendar-mobile.png', fullPage: false })
  await mobileCtx.close()

  assert.deepEqual(errors, [])
  console.log('Chrome 验收通过：日历（月/周/日程流）、节假日覆盖、备份导出、菜单栏状态、操作记录一键撤回与 375px 窄屏适配均正常。')
} finally {
  if (browser) await browser.close()
  if (server) {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
  await close()
  await rm(isolatedBackup, { recursive: true, force: true })
  await rm(isolatedAudio, { recursive: true, force: true })
}
