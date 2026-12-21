import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { createThread } from '../server/threads.mjs'
import { mutate } from '../server/store.mjs'
import { manageThreadSidebar } from '../server/thread-sidebar.mjs'
const { pool, close } = await fixture()
const engine = process.env.UI_ENGINE || 'chrome'
const errors = []
let server, page, browser, app
try {
  const project = async (title) =>
    (await tx(pool, (db) => mutate(db, { kind: 'project', op: 'create', changes: { title } }))).record
  const organize = (change) => tx(pool, (db) => manageThreadSidebar(db, change))
  const book = await project('新书发布')
  const team = await project('团队运营')
  const lab = await project('选题实验室')
  const section = await organize({ op: 'createSection', title: '本周跟进' })
  const slots = []
  for (const [title, projectId, sectionId, status] of [
    ['样章校对与勘误', book.id, section.id],
    ['发布会场地安排', book.id],
    ['读者见面会流程', book.id],
    ['每周复盘', team.id, section.id],
    ['整理下季度的团队培训材料', team.id, null, 'failed'],
    ['早晨灵感清单', null, null, 'generating'],
    ['旅行计划', null],
  ]) {
    const t = await tx(pool, (db) => createThread(db, { title, projectId, sectionId }))
    const {
      rows: [turn],
    } = await pool.query(
      `INSERT INTO conversations ("threadId",text,summary,status,error) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [
        t.id,
        '请帮我梳理' + title,
        slots.length === 0 ? '校对清单中包含孤帆和天际线。' : '目前的进度已整理。',
        status || 'completed',
        status === 'failed' ? '示例生成失败' : null,
      ],
    )
    slots.push({ ...t, turnId: turn.id })
  }
  const [first, second, third, fourth] = slots
  await organize({ op: 'place', id: first.id, pinned: true })
  app = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    model: async () => {
      throw Error('unexpected model call')
    },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const state = async () => (await fetch(url + '/api/state')).json()
  await mkdir('.local', { recursive: true })
  browser =
    engine === 'webkit'
      ? await webkit.launch({ executablePath: process.env.UI_EXECUTABLE })
      : await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    viewport: { width: 1440, height: 900 },
  })
  page.setDefaultTimeout(5500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push([r.status(), r.url()])
  })
  const pane = page.locator('#thread-panel')
  const popup = page.locator('.ts-options')
  const dialog = page.locator('dialog.ts-dialog')
  const btn = (name, scope = pane) => scope.getByRole('button', { name, exact: true })
  const row = (t) => pane.locator('.thread-item[data-id="' + t.id + '"]')
  const pick = (t) => row(t).locator('.thread-select').click()
  const option = async (t, label) => {
    await row(t).locator('.ts-icon').click()
    await btn(label, popup).click()
  }
  const fill = async (name, title, action) => {
    await dialog.getByLabel(name, { exact: true }).fill(title)
    await btn(action, dialog).click()
    await dialog.waitFor({ state: 'detached' })
  }
  const shot = async (name) => {
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          'html, main, .thread-pane,.ts-find,.ts-group,.ts-tabs,.ts-foot,.thread-list,.ts-dialog,.chat-page',
        ),
      ]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.clientWidth, el.scrollWidth]),
    )
    assert.deepEqual(overflow, [])
    await page.screenshot({ path: '.local/threads-' + engine + '-' + name + '.png', animations: 'disabled' })
  }
  await page.goto(url + '/#chat/' + first.id)
  await row(first).waitFor()
  await shot('list')
  await btn('项目').click()
  await btn(team.title).waitFor()
  await shot('projects')
  await btn('全部折叠').click()
  assert.equal(await pane.locator('.thread-item').count(), 0)
  await btn('全部展开').click()
  await btn('添加已有项目').click()
  await dialog.locator('select').selectOption(lab.id)
  await btn('添加', dialog).click()
  await btn(lab.title).waitFor()
  await btn('新建项目').click()
  await fill('项目名称', '播客第二季', '创建')
  await btn('播客第二季').waitFor()
  const created = (await state()).records.find((r) => r.kind === 'project' && r.title === '播客第二季')
  assert.ok(created?.id)
  await btn('在「播客第二季」新建对话').click()
  await page.locator('.chat-title h1:text-is("新对话")').waitFor()
  const thread = (await state()).threads.find((t) => t.projectId === created.id)
  assert.ok(thread && !thread.workspaceDirIds)
  await option(thread, '重命名对话')
  await fill('对话名称', '第一期提纲', '保存')
  await pane.getByText('第一期提纲', { exact: true }).waitFor()
  await btn('管理 播客第二季').click()
  await btn('打开项目', popup).click()
  await page.locator('.project-threads').getByText('第一期提纲').click()
  await row(thread).waitFor()
  await btn('新建项目或分区').click()
  await btn('新建分区', popup).click()
  await fill('分区名称', '下周计划', '创建')
  await btn('下周计划').waitFor()
  const target = (await state()).threadSidebar.sections.find((s) => s.title === '下周计划')
  await btn('多选').click()
  await pick(first)
  await pick(fourth)
  await btn('移动 2 条').click()
  await dialog.locator('select[name=sectionId]').selectOption(target.id)
  await btn('保存', dialog).click()
  await dialog.waitFor({ state: 'detached' })
  const moved = (await state()).threads
  assert.equal(moved.find((t) => t.id === first.id).projectId, book.id)
  assert.equal(moved.find((t) => t.id === fourth.id).projectId, team.id)
  assert.equal(moved.find((t) => t.id === fourth.id).sectionId, target.id)
  if (engine === 'chrome') {
    const dropTarget = page.locator('[data-group-id="' + section.id + '"] .ts-group-head')
    await row(fourth).dragTo(dropTarget)
    await page.locator('[data-group-id="' + section.id + '"] [data-id="' + fourth.id + '"]').waitFor()
    assert.equal((await state()).threads.find((t) => t.id === fourth.id).projectId, team.id)
  }
  await btn('管理 下周计划').click()
  await btn('下移', popup).click()
  await page.waitForFunction(
    (id) => document.querySelector('[data-group-id]')?.dataset.groupId === id,
    section.id,
  )
  await btn('全部').click()
  await option(first, '取消置顶')
  await pane.locator('.ts-group-head').filter({ hasText: '已置顶' }).waitFor({ state: 'detached' })
  await btn('对话排序 · 最近活动').click()
  await btn('标题顺序', popup).click()
  await option(third, '下移并手动排序')
  await btn('对话排序 · 手动排序').waitFor()
  if (engine === 'chrome') {
    const rows = pane.locator('.thread-item')
    const id = await rows.first().getAttribute('data-id')
    await rows.first().dragTo(rows.nth(2), { targetPosition: { x: 42, y: 40 } })
    await page.waitForFunction((id) => document.querySelectorAll('.thread-item')[2]?.dataset.id === id, id)
  }
  const sorted = await pane.locator('.thread-title').allTextContents()
  await page.reload()
  await btn('对话排序 · 手动排序').waitFor()
  assert.deepEqual(await pane.locator('.thread-title').allTextContents(), sorted)
  await option(first, '标为未读')
  await btn('活动').click()
  await row(first).waitFor()
  await shot('activity')
  await pane.getByLabel('活动筛选').selectOption('unread')
  assert.equal(await pane.locator('.thread-item').count(), 1)
  await btn('全部已读').click()
  await row(first).waitFor({ state: 'detached' })
  await pane.getByLabel('搜索对话').fill('孤帆')
  await pick(first)
  await page.waitForURL('**/#chat/' + first.id + '/' + first.turnId)
  await btn('清空搜索').click()
  await btn('全部').click()
  const composer = page.locator('.chat-page .composer textarea').first()
  await composer.fill('草稿保留验证')
  await pick(second)
  await page.waitForURL('**/#chat/' + second.id)
  await page.locator('.thread-item.active[data-id="' + second.id + '"]').waitFor()
  assert.equal(await composer.inputValue(), '')
  await pick(first)
  await page.waitForURL('**/#chat/' + first.id)
  await page.locator('.thread-item.active[data-id="' + first.id + '"]').waitFor()
  assert.equal(await composer.inputValue(), '草稿保留验证')
  await option(first, '归档对话')
  await row(first).waitFor({ state: 'detached' })
  await pane.locator('.ts-foot button').first().click()
  await btn('恢复 ' + first.title).click()
  await page.waitForURL('**/#chat/' + first.id)
  await page.locator('.thread-item.active[data-id="' + first.id + '"]').waitFor()
  assert.equal(await composer.inputValue(), '草稿保留验证')
  await btn('分区').click()
  await btn('管理 下周计划').click()
  await btn('删除分区', popup).click()
  await btn('确认删除', dialog).click()
  await dialog.waitFor({ state: 'detached' })
  const restored = (await state()).threads.find((t) => t.id === first.id)
  assert.equal(restored.sectionId, null)
  assert.equal(restored.projectId, book.id)
  await btn('全部').click()
  await pool.query(`INSERT INTO chat_threads (title) SELECT '批量测试 '||n FROM generate_series(1,150) n`)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await pane
    .getByText(/显示更多/)
    .last()
    .waitFor()
  assert.ok((await pane.locator('.thread-item').count()) <= 40)
  await pane.getByLabel('搜索对话').fill('批量测试 149')
  await pane.getByText('批量测试 149', { exact: true }).waitFor()
  await btn('清空搜索').click()
  await page.setViewportSize({ width: 320, height: 660 })
  await btn('对话列表', page).click()
  await btn('项目').click()
  await shot('mobile')
  await pick(first)
  await pane.waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
  console.log(engine, 'sidebar passed')
} catch (e) {
  console.error(
    errors,
    await page?.evaluate(() => [
      location.hash,
      document.querySelector('dialog[open],.ts-options')?.innerText,
      document.querySelector('.toast')?.innerText,
      document.querySelector('#thread-panel')?.innerText.slice(0, 230),
    ]),
  )
  await page?.screenshot({ path: '.local/threads-' + engine + '-error.png' })
  throw e
} finally {
  await browser?.close()
  server?.close()
  await app?.locals.closeAgents?.()
  await close()
}
