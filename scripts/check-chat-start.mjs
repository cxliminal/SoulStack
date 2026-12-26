import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium, webkit } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { manageNotes } from '../server/notes.mjs'
import { createThread } from '../server/threads.mjs'

const engine = process.env.UI_ENGINE || 'chrome'
const errors = []
const { pool, close } = await fixture()
let server, browser, page
try {
  await tx(pool, (db) =>
    manageNotes(db, {
      op: 'create',
      path: '收件箱/欢迎笔记.md',
      markdown: '可引用的正文',
      agentAllowed: true,
    }),
  )
  const thread = await tx(pool, (db) => createThread(db, { title: '新对话' }))
  await pool.query('UPDATE model_defaults SET model=$1, effort=$2', ['gpt-6.3-astra', 'high'])
  const app = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [
      { id: 'gpt-6.3-astra', label: '测试模型', efforts: ['high'], defaultEffort: 'high' },
    ],
    model: async ({ text }) => ({ summary: '已完成：' + text.slice(0, 16), actions: [] }),
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  browser =
    engine === 'webkit'
      ? await webkit.launch({ executablePath: process.env.UI_EXECUTABLE })
      : await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(10000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url + '/#chat/' + thread.id)
  const input = page.getByLabel('对话输入')
  await input.waitFor()
  await page.locator('.chat-title h1').filter({ hasText: '新对话' }).waitFor()
  assert.equal(await page.locator('.chat-page.welcome').count(), 1)
  assert.equal(await page.locator('.chat-starters button:not(.starter-refresh)').count(), 4)
  const original = await input.getAttribute('placeholder')
  await page.locator('.chat-starters button').first().hover()
  assert.match(await input.getAttribute('placeholder'), /明天上午十点提醒我给植物浇水/)
  assert.equal(await page.locator('.chat-page.welcome').count(), 1)
  await page.locator('.chat-starters button').first().click()
  assert.equal(await input.inputValue(), '明天上午十点提醒我给植物浇水')
  await input.fill('我手写的草稿')
  await page.locator('.chat-starters button').nth(1).click()
  assert.match(await input.inputValue(), /^我手写的草稿\n今天有哪些待办/)
  await page.locator('.start-notes').click()
  await page.getByRole('combobox', { name: '搜索已授权的笔记' }).fill('欢迎')
  await page.getByRole('option').first().click()
  assert.match(await input.inputValue(), /\[\[收件箱\/欢迎笔记\]\]/)
  const before = await page.locator('.chat-page.welcome').count()
  await input.press('Shift+Enter')
  assert.equal(await page.locator('.chat-page.welcome').count(), before)
  const response = page.waitForResponse(
    (r) => r.url() === url + '/api/chat' && r.request().method() === 'POST',
  )
  await input.press('Enter')
  const submitted = await response
  assert.ok(submitted.ok(), await submitted.text())
  await page.locator('.chat-page:not(.welcome) .transcript').waitFor()
  assert.equal(await page.locator('.chat-page.welcome').count(), 0)
  assert.equal(await page.locator('.chat-page .composer textarea').count(), 1)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.reload()
  await page.locator('.chat-page .bubble').filter({ hasText: '我手写的草稿' }).waitFor()
  assert.equal(await page.locator('.chat-page.welcome').count(), 0)
  // The submitted thread is no longer empty. Open a new one for the mobile welcome check.
  await page.getByRole('button', { name: '对话列表', exact: true }).click()
  await page.locator('.thread-pane .thread-new').click()
  await page.locator('.chat-page.welcome .composer').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  assert.equal(await page.locator('.chat-page.welcome').count(), 1)
  assert.equal(original, '说说你的想法，或交给我一件事…')
  assert.deepEqual(errors, [])
  console.log(engine + ' 新对话首屏、建议草稿、笔记引用、Shift+Enter、发送切换和 320px 溢出检查通过')
} catch (error) {
  await page?.screenshot({ path: '.local/chat-start-failed.png' }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  if (server) await server[Symbol.asyncDispose]()
  await close()
}
