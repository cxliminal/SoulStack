import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium, webkit } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { one, tx } from '../server/db.mjs'
import { manageNotes } from '../server/notes.mjs'
import { fixture } from '../tests/fixture.mjs'

const engine = process.env.UI_ENGINE || 'chrome'
const { pool, close } = await fixture()
const root = await realpath(await mkdtemp(join(tmpdir(), 'ss-note-chat-')))
const previousDir = process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR
const source = '学习/AI/开发工具/Codex 开号教程.md'
const file = join(root, source)
const markdown = `# Codex 开号教程

## 准备

- [ ] 阅读说明
- [ ] 核对邮箱

最后打开 **工作台**，参考 [[学习计划]]。
`
const request = '把本地的开号教程复制到我们的笔记里'
const errors = []
const calls = []
let app, server, browser, page
try {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, markdown)
  process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR = root
  const existing = '学习/复盘'
  const original = '上周的进展。'
  await tx(pool, (db) =>
    manageNotes(db, { op: 'create', path: existing, markdown: original, agentAllowed: true }),
  )
  app = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    model: async ({ text }) => {
      calls.push(text)
      throw Error('原文复制不应调用模型')
    },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  await mkdir('.local', { recursive: true })
  browser =
    engine === 'webkit'
      ? await webkit.launch({ executablePath: process.env.UI_EXECUTABLE })
      : await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 1440, height: 960 },
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(9000)
  page.on('pageerror', (e) => errors.push(e.message))
  const shot = (name) =>
    page.screenshot({ path: `.local/note-chat-${name}-${engine}.png`, animations: 'disabled' })
  const button = (scope, name) => scope.getByRole('button', { name, exact: true })
  const note = (path) => one(pool, 'SELECT * FROM note_pages WHERE path=$1', [path])
  const review = page.getByRole('region', { name: '核对笔记' })
  const path = review.getByLabel('笔记路径')
  const body = review.getByLabel('笔记正文')
  async function send(text, op) {
    await button(page, '选择助手模式，当前为只读助手').waitFor()
    const field = page.getByLabel('对话输入')
    await field.fill(text)
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === url + '/api/chat' && r.request().method() === 'POST'),
      field.press('Enter'),
    ])
    const turn = await response.json()
    assert.deepEqual(calls, [])
    assert.equal(turn.status, 'ready', turn.error || turn.message)
    assert.equal(turn.agentMode, 'readonly')
    const proposal = await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
    assert.equal(proposal?.kind, 'note', turn.summary)
    assert.equal(proposal.op, op)
    assert.equal(proposal.status, 'pending')
    assert.equal(proposal.changes.markdown, markdown)
    const card = page.locator('#p-' + proposal.id)
    const preview = card.getByTestId('note-proposal-preview')
    assert.equal(await preview.locator('h3').textContent(), proposal.changes.path)
    assert.ok((await preview.textContent()).includes(source))
    await button(preview, '展开全文').click()
    assert.equal(await preview.locator('pre').textContent(), markdown)
    return { card, threadId: turn.threadId, id: proposal.id }
  }

  await page.goto(url + '/#chat')
  const create = await send(request, 'create')
  const suggested = source.slice(0, -3)
  assert.ok(!(await note(suggested)))
  await shot('preview')
  await button(create.card, '编辑后批准').click()
  assert.equal(await path.inputValue(), suggested)
  assert.equal(await body.inputValue(), markdown)
  const edited = '自学/上手实践'
  const content = markdown + '\n补充一次练习。'
  await path.fill(edited)
  await body.fill(content)
  await shot('review')
  await button(review, '批准写入').click()
  const open = button(create.card, '打开笔记')
  await open.waitFor()
  const saved = await note(edited)
  assert.equal(saved.agentAllowed, false)
  assert.equal(saved.markdown, content)
  await open.click()
  await page.waitForURL(url + '/#notes/' + saved.id)
  const editor = page.locator('.nt-shell .nt-document .cm-content')
  await editor.getByText('补充一次练习。').waitFor()
  await shot('opened')

  await page.goto(url + '/#chat/' + create.threadId)
  const reject = await send(request, 'create')
  await button(reject.card, '拒绝').click()
  await page.locator('#p-' + reject.id + '.rejected').waitFor()
  assert.ok(!(await note(suggested)))
  assert.equal((await note(edited)).markdown, content)

  const append = await send(`把本地的「${source}」追加到笔记 [[${existing}]]`, 'append')
  await button(append.card, '编辑后批准').click()
  assert.equal(await path.inputValue(), existing)
  assert.equal(await path.isEditable(), false)
  assert.equal(await body.inputValue(), markdown)
  await button(review, '取消').click()
  assert.equal((await note(existing)).markdown, original)
  await button(append.card, '批准').click()
  await button(append.card, '打开笔记').waitFor()
  assert.equal((await note(existing)).markdown, original + '\n\n' + markdown)
  assert.equal(await readFile(file, 'utf8'), markdown)

  // Use a separate, explicitly mounted thread. The default mount also has a 学习 folder.
  const vault = join(root, '测试资料')
  const documents = new Map([
    ['学习/周计划.md', '# 周计划\n\n周一复习。\n'],
    ['学习/外语/阅读.markdown', '# 阅读\n\n- 读完第一章\n'],
    ['学习/外语/听力.txt', '先跟读，再复述。\n'],
  ])
  await mkdir(join(vault, '学习/外语'), { recursive: true })
  for (const [name, text] of documents) await writeFile(join(vault, name), text)
  await writeFile(join(vault, '学习/词表.csv'), '不支持的文件类型')
  await writeFile(join(vault, '其他.md'), '不在学习目录中')
  const post = async (endpoint, data) => {
    const response = await page.request.post(url + '/api/' + endpoint, {
      headers: { 'X-Soul-Stack': 'local' },
      data,
    })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  const { item: mount } = await post('workspaces', {
    op: 'add',
    path: await realpath(vault),
    label: 'XiLin',
    isDefault: false,
  })
  const thread = await post('threads', { title: '整理学习目录', workspaceDirIds: [mount.id] })
  await page.goto('about:blank')
  await page.goto(url + '/#chat/' + thread.id)
  await page
    .locator('.chat-bottom')
    .getByText(/只读挂载：XiLin/)
    .waitFor()
  const field = page.getByLabel('对话输入')
  await field.fill('把XiLin下的学习目录全都整理并复制到笔记里。文件结构你重构一下。')
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === url + '/api/chat' && r.request().method() === 'POST'),
    field.press('Enter'),
  ])
  const turn = await response.json()
  assert.deepEqual(calls, [])
  assert.equal(turn.status, 'ready', turn.error || turn.message)
  assert.equal(turn.threadId, thread.id)
  assert.equal(turn.agentMode, 'readonly')
  const { rows: pending } = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
  assert.deepEqual(
    pending.map((p) => p.guards.noteSource?.path).sort(),
    [...documents.keys()].sort(),
    turn.summary,
  )
  const card = (p) => page.locator('#p-' + p.id)
  for (const p of pending) {
    const name = p.guards.noteSource.path
    assert.equal(p.kind, 'note')
    assert.equal(p.op, 'create')
    assert.equal(p.status, 'pending')
    assert.equal(p.changes.markdown, documents.get(name))
    assert.ok(!(await note(p.changes.path)))
    const preview = card(p).getByTestId('note-proposal-preview')
    assert.equal(await preview.locator('h3').textContent(), p.changes.path)
    assert.ok((await preview.textContent()).includes(name))
  }
  await page
    .locator('#turn-' + turn.id)
    .getByLabel('全选本轮', { exact: true })
    .check()
  await button(page, '批量批准').click()
  const batch = page.getByRole('region', { name: '批量批准', exact: true })
  await batch.waitFor()
  assert.deepEqual(
    (await batch.locator('.batch-entry strong').allTextContents()).sort(),
    pending.map((p) => p.changes.path).sort(),
  )
  await shot('directory-review')
  await button(batch, '确认批准').click()
  await batch.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.batch-result [role=status]').innerText(), '已执行 3 项')
  for (const p of pending) {
    await button(card(p), '打开笔记').waitFor()
    const savedNote = await note(p.changes.path)
    assert.equal(savedNote.agentAllowed, false)
    assert.equal(savedNote.markdown, p.changes.markdown)
    assert.equal(await readFile(join(vault, p.guards.noteSource.path), 'utf8'), savedNote.markdown)
    assert.deepEqual(
      await one(pool, 'SELECT decision,automatic FROM approvals WHERE "proposalId"=$1', [p.id]),
      {
        decision: 'approve',
        automatic: false,
      },
    )
  }
  const listening = pending.find((p) => p.guards.noteSource.path === '学习/外语/听力.txt')
  await button(card(listening), '打开笔记').click()
  await page.waitForURL(url + '/#notes/' + (await note(listening.changes.path)).id)
  await editor.getByText('先跟读，再复述。').waitFor()
  // More than one transport request, with the very last note off-screen.
  // All files must be in the same turn before any approval takes place.
  const series = join(vault, '课程')
  await mkdir(series)
  const full = '# 阅读笔记\n\n' + '每天读一章，记录自己的想法。\n'.repeat(30) + '绝不能截掉最后一行。'
  await writeFile(join(series, '1.md'), full)
  for (let i = 2; i <= 207; i++) await writeFile(join(series, i + '.md'), '第 ' + i + ' 篇课程笔记')
  await page.goto(url + '/#chat/' + thread.id)
  await field.fill('把XiLin下的课程目录复制到笔记里')
  const [wholeResponse] = await Promise.all([
    page.waitForResponse((r) => r.url() === url + '/api/chat' && r.request().method() === 'POST'),
    field.press('Enter'),
  ])
  const whole = await wholeResponse.json()
  assert.equal(whole.status, 'ready', whole.error)
  assert.equal(whole.noteBatch, null)
  assert.match(whole.summary, /207 篇/)
  const section = page.locator('#turn-' + whole.id)
  const all = button(section, '全部导入')
  await all.waitFor()
  await page.reload()
  await all.waitFor()
  const state = await (await page.request.get(url + '/api/state')).json()
  const group = state.proposals.filter((p) => p.conversationId === whole.id)
  assert.equal(group.length, 207)
  assert.equal(group[0].changes.truncated, true)
  assert.equal(group[0].changes.markdown, full.slice(0, 280))
  assert.equal(await page.getByText(/继续整理下一批|整理全部剩余文件/).count(), 0)
  assert.ok(!(await note('课程/207')))
  const first = card(group[0])
  await button(first, '展开全文').click()
  await first.locator('pre').filter({ hasText: '绝不能截掉最后一行。' }).waitFor()
  assert.equal(await first.locator('pre').textContent(), full)
  await button(first, '收起正文').click()
  await button(first, '编辑后批准').click()
  assert.equal(await body.inputValue(), full)
  await button(review, '取消').click()
  await all.click()
  await batch.waitFor()
  assert.match(await batch.locator('.batch-lead').innerText(), /将批准 207 项/)
  await shot('directory-all')
  await button(batch, '确认批准').click()
  await batch.waitFor({ state: 'hidden', timeout: 45000 })
  assert.equal(await page.locator('.batch-result [role=status]').innerText(), '已执行 207 项')
  assert.equal((await note('课程/1')).markdown, full)
  assert.equal((await note('课程/207')).markdown, '第 207 篇课程笔记')
  assert.equal(
    (
      await one(
        pool,
        `SELECT count(*)::int AS n FROM proposals p JOIN approvals a ON p.id=a."proposalId"
    WHERE p."conversationId"=$1 AND p.status='executed' AND NOT a.automatic`,
        [whole.id],
      )
    ).n,
    207,
  )
  const stale = await page.request.post(url + '/api/note-proposal', {
    headers: { 'X-Soul-Stack': 'local' },
    data: { id: group[0].id },
  })
  assert.equal(stale.status(), 404)
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
  console.log(engine, '只读助手本地原文、编辑后批准、打开私密笔记、拒绝、追加、目录复制与批量批准通过')
} catch (error) {
  console.error(errors)
  await page?.screenshot({ path: '.local/note-chat-error-' + engine + '.png' }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  server?.close()
  await app?.locals.closeAgents?.()
  if (previousDir === undefined) delete process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR
  else process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR = previousDir
  await rm(root, { recursive: true, force: true })
  await close()
}
