import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { DateTime } from 'luxon'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { tx, zone } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const errors = []
let browser, server

try {
  const now = DateTime.fromISO('2026-12-19T16:00', { zone })

  // Seed Core Persona memory, Semantic-recall memory, and a conflicting pair + focus sessions
  await tx(pool, async (db) => {
    await mutate(db, {
      kind: 'memory',
      op: 'create',
      changes: {
        title: '我是全栈研发负责人，回答请先给结论和代码路径，再展开原理',
        category: 'persona',
        pinned: true,
        tags: ['身份', '沟通风格'],
      },
    })
    await mutate(db, {
      kind: 'memory',
      op: 'create',
      changes: {
        title: '平时喝咖啡只喝冰美式，不加糖不加奶',
        category: 'preference',
        pinned: false,
        tags: ['咖啡', '饮品'],
      },
    })
    await mutate(db, {
      kind: 'memory',
      op: 'create',
      changes: {
        title: '工作日早上七点学习英语',
        scope: '工作日',
        category: 'habit',
        tags: ['英语', '学习'],
      },
    })
    await mutate(db, {
      kind: 'memory',
      op: 'create',
      changes: {
        title: '工作日晚上九点学习英语',
        scope: '工作日',
        category: 'habit',
        tags: ['英语', '学习'],
      },
    })
  })

  for (let i = 1; i <= 4; i++) {
    const start = now.minus({ days: i }).set({ hour: 10, minute: 0 })
    await pool.query(
      `INSERT INTO focus_sessions (mode, phase, status, label, "focusMinutes", "elapsedSeconds", "startedAt", "endedAt")
       VALUES ('pomodoro', 'focus', 'completed', $1, 30, 1800, $2, $3)`,
      [`深度编码 #${i}`, start.toJSDate(), start.plus({ minutes: 30 }).toJSDate()],
    )
  }

  server = appFor(pool, {
    clock: () => now,
    permissions: async () => ({ status: 'granted', detail: '已授权' }),
    listModels: async () => [],
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`

  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-first-run'] })
  const context = await browser.newContext({ viewport: { width: 1380, height: 920 } })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text())
  })

  await mkdir('tmp', { recursive: true })

  // 1. Open #memory and verify all 4 pillars render cleanly
  await page.goto(`${url}/#memory`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-testid="memory-hub-page"]')
  await page.waitForSelector('[data-testid="memory-conflict-panel"]')
  await page.waitForSelector('[data-testid="core-persona-section"]')
  await page.waitForSelector('.observation')

  // 2. Run Hybrid Semantic Recall Lab with 0-character-overlap query!
  await page.getByLabel('混合语义检索输入框').fill('下午点一杯提神饮料喝啥好？')
  await page.getByRole('button', { name: '测试召回' }).click()
  await page.waitForSelector('.mem-lab-hit')
  assert.ok((await page.locator('.mem-lab-hit').first().textContent()).includes('冰美式'))
  await page.screenshot({ path: 'tmp/memory-v2.png' })

  // 3. Resolve conflict via 1-click button -> conflict panel disappears cleanly
  await page.locator('.mem-conflict-card').first().getByRole('button', { name: /保留此条/ }).first().click()
  await page.waitForSelector('[data-testid="memory-conflict-panel"]', { state: 'detached' })

  // 4. Verify zero <dialog> and zero horizontal overflow
  assert.equal(await page.locator('dialog').count(), 0)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)
  assert.equal(overflow, false, '#memory must not cause horizontal overflow')

  assert.deepEqual(errors, [], 'Unexpected browser errors: ' + errors.join('\n'))
  console.log('ALL MEMORY 2.0 E2E CHECKS PASSED')
} finally {
  await browser?.close().catch(() => {})
  server?.closeAllConnections?.()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()))
  await close()
}
