// Real local HTTP + PostgreSQL + Chrome. Disposable fixture, no notification worker or live AI.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { useCachedWeather } from './browser-weather.mjs'
import { fixture } from '../tests/fixture.mjs'
import { mutate } from '../server/store.mjs'
import { one, tx, zone } from '../server/db.mjs'

process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR = ''
const { pool, close } = await fixture()
const issues = []
const calls = []
const firstMessage = '帮我看看这周的读书计划'
const allowSend = Promise.withResolvers()
const allowReply = Promise.withResolvers()
let server, browser, page
try {
  const a = await one(pool, `INSERT INTO chat_threads(title) VALUES ('甲会话') RETURNING id`)
  const b = await one(pool, `INSERT INTO chat_threads(title) VALUES ('乙会话') RETURNING id`)
  const turn = await one(
    pool,
    `INSERT INTO conversations("threadId",text,summary,status) VALUES ($1,'专用检索词','模型的反馈','ready') RETURNING id`,
    [a.id],
  )
  const task = await one(
    pool,
    `INSERT INTO tasks(title, tags) VALUES ('发票清单',ARRAY['清账']) RETURNING id`,
  )
  const note = await one(
    pool,
    `INSERT INTO task_notes("taskId",content) VALUES ($1,'联系快递公司补打面单') RETURNING id`,
    [task.id],
  )
  await pool.query(`
    INSERT INTO tasks(title) SELECT '全站条目 '||i FROM generate_series(1,145) i;
    INSERT INTO meetings(title,status) VALUES ('交接例会','completed');
    INSERT INTO meeting_speakers("meetingId",label,"displayName") SELECT id,'A','老许' FROM meetings;
    INSERT INTO meeting_segments("meetingId","speakerId","startMs","endMs",text,"originalText")
      SELECT "meetingId",id,0,500,'本周三发货','本周三发货' FROM meeting_speakers;
    UPDATE notification_channels SET enabled=false;
    INSERT INTO installed_modules ("moduleId") VALUES ('mcp');
  `)
  const { receipt } = await tx(pool, (db) =>
    mutate(db, {
      kind: 'task',
      op: 'create',
      changes: { title: '核对回执字段', estimateMinutes: 30, notifyChannelIds: [], tags: ['给财务'] },
    }),
  )
  const segment = await one(pool, 'SELECT id,"meetingId" FROM meeting_segments')
  const fakeAI = async (input) => {
    calls.push(input.text)
    if (input.text === firstMessage) await allowReply.promise
    return { summary: '已收到你的消息', actions: [] }
  }
  server = appFor(pool, {
    model: fakeAI,
    tagger: async () => [],
    listModels: async () => [],
    permissions: async () => ({ status: 'granted' }),
    voiceList: async () => [],
    voicePermissions: async () => ({ status: 'denied' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: { width: 1420, height: 1020 }, locale: 'zh-CN', timezoneId: zone })
  await useCachedWeather(page)
  page.setDefaultTimeout(6000)
  page.on('console', (msg) => {
    if (msg.type() === 'error') issues.push(msg.text())
  })
  page.on('pageerror', (error) => issues.push(error.message))
  page.on('response', (response) => {
    if (response.url().startsWith(url + '/api/') && response.status() >= 400)
      issues.push(response.status() + ' ' + response.url())
  })
  const goto = async (route) => {
    await page.goto(url + '/#' + route)
    await page.waitForURL(url + '/#' + route)
    if (route === 'search') return page.getByRole('dialog', { name: '全局搜索' }).waitFor()
    await page.locator('main.page-' + route.split('/')[0]).waitFor()
  }
  const search = page.getByLabel('全局搜索输入框')
  // The input is usable before the lazy index and initial state have arrived.
  // Verify an early query survives that boundary, including a genuinely cold start.
  const initial = Promise.withResolvers()
  await page.route('**/api/state', async (route) => {
    await initial.promise
    await route.continue()
  }, { times: 1 })
  const workspace = page.waitForResponse(url + '/api/state')
  try {
    await goto('search')
    await search.fill('全站条目')
  } finally {
    initial.resolve()
  }
  const { records } = await (await workspace).json()
  assert.equal(records.filter((r) => r.title?.startsWith('全站条目 ')).length, 145)
  assert.equal(await search.inputValue(), '全站条目')
  await page.getByText('145 条匹配', { exact: true }).waitFor()
  await search.press('ArrowUp')
  const lastMatch = page.locator('.sp-result-item:nth-child(145).selected')
  await lastMatch.waitFor()
  assert.ok(await lastMatch.evaluate((el) => {
    const item = el.getBoundingClientRect()
    const list = el.parentElement.getBoundingClientRect()
    return item.top >= list.top && item.bottom <= list.bottom
  }))
  await search.fill('面单 #清账')
  await page.locator('.sp-result-item').filter({ hasText: '发票清单' }).waitFor()
  await search.press('Enter')
  await page.waitForURL(url + '/#task/' + task.id + '/' + note.id)
  await page.locator('.note-card:focus').waitFor()
  assert.ok(
    await page.locator('.note-card:focus').evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect()
      return bottom > 0 && top < window.innerHeight
    }),
  )
  // Slow the first commit so the following gesture happens while the title request is outstanding.
  await page.route(
    '**/api/records',
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      await route.continue()
    },
    { times: 1 },
  )
  const title = page.getByLabel('待办标题', { exact: true })
  await title.fill('核查发票与面单')
  await page.locator('.task-hero-check').click()
  await page.locator('.task-hero-check.checked').waitFor()
  const savedTask = await one(pool, 'SELECT title,status FROM tasks WHERE id=$1', [task.id])
  assert.deepEqual(savedTask, { title: '核查发票与面单', status: 'completed' })
  await page.locator('.task-hero-check').click()
  await page.locator('.task-hero-check:not(.checked)').waitFor()
  console.log('✓ 标题失焦与完成操作并发时，按顺序保存且能够重新开启')
  const pasteFile = async (selector, name) => {
    const input = page.locator(selector + ' textarea')
    await input.focus()
    await input.evaluate((el, filename) => {
      const data = new DataTransfer()
      data.items.add(new File(['面单进展'], filename, { type: 'text/plain' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, name)
    const remove = page.getByRole('button', { name: '移除 ' + name, exact: true })
    await page
      .locator(selector)
      .getByRole('button', { name: '移除 ' + name, exact: true })
      .waitFor()
    assert.equal(await remove.count(), 1)
  }
  await pasteFile('.note-composer', '进展草稿.txt')
  await page.getByRole('button', { name: '编辑进展记录', exact: true }).click()
  await pasteFile('.note-edit-box', '补充进展.txt')
  await page.locator('.note-edit-box button[type=submit]').click()
  await page.locator('.note-edit-box').waitFor({ state: 'detached' })
  await page
    .locator('.note-composer')
    .getByRole('button', { name: '移除 进展草稿.txt', exact: true })
    .waitFor()
  await page.locator('.note-composer button[type=submit]').click()
  await page.locator('.note-card').nth(1).waitFor()
  assert.equal((await one(pool, 'SELECT count(*)::int AS n FROM task_attachments')).n, 0)
  assert.equal((await one(pool, 'SELECT count(DISTINCT "noteId")::int AS n FROM task_note_attachments')).n, 2)
  console.log('✓ 粘贴文件分别保存到新进展与编辑中的进展，没有误存到待办本身')
  // A second writer changes the same note without changing any list counts.
  // The page must refresh it while keeping a separate in-progress title.
  await title.fill('此窗口还在修改的标题')
  await pool.query('UPDATE task_notes SET content=$2, version=version+1 WHERE id=$1', [
    note.id,
    '另一窗口更新了原有进展',
  ])
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.locator('.note-card').filter({ hasText: '另一窗口更新了原有进展' }).waitFor({ timeout: 7000 })
  const updated = await one(pool, 'UPDATE tasks SET title=$2, version=version+1 WHERE id=$1 RETURNING version', [
    task.id, '另一窗口的标题',
  ])
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  // The note refresh can still have a details request in flight. Wait for
  // the changed task itself to render before blurring the local title.
  await page.locator('.inspector-card .meta').filter({ hasText: '版本 v' + updated.version }).waitFor()
  assert.equal(await title.inputValue(), '此窗口还在修改的标题')
  await title.press('Tab')
  await page.locator('.toast').filter({ hasText: '草稿' }).waitFor()
  assert.equal((await one(pool, 'SELECT title FROM tasks WHERE id=$1', [task.id])).title, '另一窗口的标题')
  await title.focus()
  await title.press('Escape')
  await page.waitForFunction(
    () => document.querySelector('[aria-label="待办标题"]').value === '另一窗口的标题',
  )
  console.log('✓ 另一窗口更新进展后自动同步，冲突未覆盖，Esc 可回到最新标题')
  await goto('receipt/' + receipt.id)
  const diff = (field) =>
    page.locator('.sp-diff-table tbody tr').filter({ hasText: field }).locator('.sp-diff-new').innerText()
  assert.equal(await diff('预计耗时'), '30 分钟')
  assert.equal(await diff('指定推送通道'), '暂停推送')
  await goto('receipt/00000000-0000-0000-0000-000000000000')
  await page.getByText('找不到这条操作回执。', { exact: true }).waitFor({ timeout: 3000 })
  assert.equal(await page.locator('.sp-diff-table').count(), 0)
  await goto('notifications')
  await page.getByRole('button', { name: '复习提醒', exact: true }).click()
  await page.waitForURL(url + '/#review-settings')
  await page.locator('main.page-review-settings .soul-page-back').first().click()
  await page.waitForURL(url + '/#notifications', { timeout: 4000 })
  await page.locator('main.page-notifications .soul-page-back').first().click()
  await page.waitForURL(url + '/#receipt/00000000-0000-0000-0000-000000000000', { timeout: 4000 })
  console.log('✓ 多层设置逐级返回，失效的回执链接不会打开另一条记录')
  await goto('mcp')
  await page.getByRole('button', { name: 'MCP 服务运行中' }).click()
  await page.getByRole('button', { name: 'MCP 服务已关闭' }).waitFor()
  assert.equal((await one(pool, 'SELECT enabled FROM mcp_config')).enabled, false)
  console.log('✓ 操作回执显示具体耗时和暂停推送，MCP 设置按需加载并能更新')
  await goto('search')
  await search.fill('老许 发货')
  await page.locator('.sp-result-item').filter({ hasText: '交接例会' }).waitFor()
  await search.press('Enter')
  await page.waitForURL(url + '/#meetings/' + segment.meetingId + '/' + segment.id)
  await page.getByText('本周三发货', { exact: true }).first().waitFor()
  await page.goBack()
  await page.waitForURL(url + '/#search')
  await page.waitForFunction(
    () => document.querySelector('[aria-label=全局搜索输入框]')?.value === '老许 发货',
  )
  await page.locator('.sp-result-item').filter({ hasText: '交接例会' }).waitFor()
  assert.ok(!JSON.stringify(await page.evaluate(() => history.state)).includes('老许'))
  console.log('✓ 回到搜索保留查询，不把查询内容写入地址栏或历史状态')
  await search.fill('专用检索词')
  await search.press('Enter')
  await page.locator('#turn-' + turn.id).waitFor()
  assert.equal(page.url(), url + '/#chat/' + a.id + '/' + turn.id)
  console.log('✓ 超过 120 条的键盘导航、跨字段搜索、任务笔记、原文和会话定位')
  const draft = page.getByLabel('对话输入', { exact: true })
  await draft.fill('只给甲的草稿')
  await page
    .locator('.composer input[type=file]')
    .first()
    .setInputFiles({ name: '仅供甲.txt', mimeType: 'text/plain', buffer: Buffer.from('甲') })
  await page.locator('.composer').getByText('仅供甲.txt', { exact: true }).first().waitFor()
  await goto('chat/' + b.id)
  await page.waitForFunction(
    (id) => document.querySelector('.composer textarea')?.value === '' && location.hash.endsWith(id),
    b.id,
  )
  assert.equal(await page.locator('.composer').getByText('仅供甲.txt', { exact: true }).count(), 0)
  await draft.fill('只给乙的草稿')
  await goto('chat/' + a.id)
  await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === '只给甲的草稿')
  await page.locator('.composer').getByText('仅供甲.txt', { exact: true }).first().waitFor()
  await goto('chat/' + b.id)
  await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === '只给乙的草稿')
  await draft.press('Enter')
  await page.getByText('已收到你的消息', { exact: true }).first().waitFor()
  assert.deepEqual(calls, ['只给乙的草稿'])
  assert.equal((await one(pool, 'SELECT COUNT(*)::int n FROM conversation_attachments')).n, 0)
  console.log('✓ 两个会话切换后各自保留文字和附件，未串发')

  // Delay the request, then generation independently. Neither wait should
  // show the welcome screen or send the message to the previous thread.
  await goto('today')
  await page.route(
    '**/api/chat',
    async (route) => {
      await allowSend.promise
      await route.continue()
    },
    { times: 1 },
  )
  const submitting = page.waitForRequest(url + '/api/chat')
  await draft.fill(firstMessage)
  await draft.press('Enter')
  const { threadId } = (await submitting).postDataJSON()
  assert.ok(threadId && threadId !== a.id && threadId !== b.id)
  const threadUrl = url + '/#chat/' + threadId
  await page.waitForURL(threadUrl)
  const bubbles = page.locator('.transcript .bubble')
  const busy = page.locator('.transcript .agent [role=status]')
  await busy.waitFor()
  assert.equal(await page.locator('.thread-item.active .thread-title').innerText(), firstMessage)
  assert.equal(await page.locator('.welcome').count(), 0)
  assert.deepEqual(await bubbles.allTextContents(), [firstMessage])
  const firstBubble = await bubbles.elementHandle()
  const generating = page.waitForResponse(async (response) =>
    response.url() === url + '/api/state' &&
    response.status() === 200 &&
    (await response.json()).conversations.some((c) => c.threadId === threadId && c.status === 'generating'),
  )
  allowSend.resolve()
  const { conversations } = await (await generating).json()
  const saved = conversations.find((c) => c.threadId === threadId)
  await page.locator('#turn-' + saved.id + ' [role=status]').waitFor()
  assert.deepEqual(await bubbles.allTextContents(), [firstMessage])
  await draft.fill('下一句草稿')
  allowReply.resolve()
  await page.locator('#turn-' + saved.id + ' .answer').waitFor()
  assert.equal(page.url(), threadUrl)
  assert.deepEqual(await bubbles.allTextContents(), [firstMessage])
  assert.ok(await firstBubble.evaluate((node) => node.isConnected), '消息在同步时被移除并重新播放入场动画')
  await firstBubble.dispose()
  assert.equal(await busy.count(), 0)
  assert.equal(await draft.inputValue(), '下一句草稿')
  assert.deepEqual(calls, ['只给乙的草稿', firstMessage])
  console.log('✓ 今天发送后立即选中新会话，等待和回复期间原文只显示一次，保留下一句草稿')

  // Commit the real HTTP request, then truncate the response as a broken
  // connection would. Recovery must only query the already-issued receipt.
  await goto('today')
  const quick = page.getByRole('textbox', { name: '快速添加待办' }).first()
  const recovery = page.waitForResponse((r) => r.url().includes('/api/record-requests/'))
  await page.route(
    '**/api/records',
    async (route) => {
      const original = await route.fetch()
      assert.equal(original.status(), 200)
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"receipt":' })
    },
    { times: 1 },
  )
  await quick.fill('已保存但回执断开')
  await quick.press('Enter')
  assert.equal((await recovery).status(), 200)
  await page.waitForFunction(() => document.querySelector('[aria-label="快速添加待办"]')?.value === '')
  await page.getByText('已保存但回执断开', { exact: true }).first().waitFor()
  assert.equal((await one(pool, "SELECT COUNT(*)::int n FROM tasks WHERE title='已保存但回执断开'")).n, 1)
  console.log('✓ 截断已提交的保存响应后按编号找回回执，快速录入只保存一次')
  assert.deepEqual(issues, [])
} catch (err) {
  console.error(
    issues,
    page?.url(),
    (
      await page
        ?.locator('main')
        .innerText({ timeout: 500 })
        .catch(() => '')
    )?.slice(-500),
  )
  throw err
} finally {
  allowSend.resolve()
  allowReply.resolve()
  await browser?.close()
  if (server) await server[Symbol.asyncDispose]()
  await close()
}
