import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir } from 'node:fs/promises'
import { launchChrome } from './ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'
const { pool, close } = await fixture()
const errors = []
const app = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  model: () => {
    errors.push('unexpected model')
  },
})
const editorRequest = /\/assets\/editor-core-[\w-]+\.js$/
let editorGate
const server = createServer(async (req, res) => {
  // Intercept before Express so this also works with an active service worker.
  if (editorGate && editorRequest.test(req.url)) await editorGate
  app(req, res)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
let browser, page
try {
  await mkdir('.local', { recursive: true })
  browser = await launchChrome({ args: ['--disable-gpu'] })
  page = await browser.newPage({ viewport: { width: 1370, height: 850 }, locale: 'zh-CN' })
  page.setDefaultTimeout(12000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/notes')) errors.push([r.status(), r.url()])
  })
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const click = (name, scope) => btn(name, scope).click()
  const library = page.locator('.nt-library')
  const dialog = page.locator('dialog[open]')
  const editor = page.locator('.nt-document .cm-content')
  const heading = page.locator('.nt-title h2')
  const pending = () => page.locator('.nt-document .cm-content:focus').waitFor()
  const saved = () =>
    page.locator('.nt-document .nt-footer [role=status]').getByText('已保存', { exact: true }).waitFor()
  const count = async () => Number((await pool.query('SELECT COUNT(*) FROM note_pages')).rows[0].count)
  const openMenu = async (name) => {
    await click('笔记操作')
    await click(name, page.locator('.nt-popup'))
  }
  const fresh = async (text) => {
    await click('新建笔记', library)
    await pending()
    await page.keyboard.insertText(text)
    await heading.getByText(text.split('\n')[0], { exact: true }).waitFor()
    await saved()
  }
  await page.goto(url + '/#notes')
  await page.getByText('写下第一篇笔记').waitFor()
  assert.equal(
    await page.evaluate(
      (pattern) =>
        performance.getEntriesByType('resource').some((entry) => new RegExp(pattern).test(entry.name)),
      editorRequest.source,
    ),
    false,
    '空笔记库无需下载编辑器',
  )
  let resumeEditor
  editorGate = new Promise((resolve) => {
    resumeEditor = resolve
  })
  try {
    await click('新建笔记', library)
    await page.getByText('正在加载编辑器…').waitFor()
    assert.ok(await library.isVisible(), '编辑器加载时笔记目录仍可用')
  } finally {
    resumeEditor()
    editorGate = null
  }
  await pending()
  await page.goBack()
  await page.getByText('写下第一篇笔记').waitFor()
  assert.equal(await count(), 0)
  await fresh('项目周报\n\n第一段\n\n第二段')
  await fresh('实验记录\n\n- [ ] 回顾这次实验 #实验')
  assert.equal(await count(), 2)
  const phone = await browser.newPage({ viewport: { width: 375, height: 812 }, locale: 'zh-CN' })
  const requests = []
  phone.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (editorRequest.test(path) || /^\/api\/notes\/[a-f0-9-]{36}$/.test(path)) requests.push(path)
  })
  phone.on('pageerror', (e) => errors.push(e.message))
  await phone.goto(url + '/#notes')
  const item = phone.locator('.nt-library [role="treeitem"][title="实验记录"]')
  await item.waitFor()
  assert.deepEqual(requests, [], '手机只浏览目录时不应取回正文或下载编辑器')
  await item.click()
  await phone.locator('.nt-document .cm-content').waitFor()
  assert.ok(
    requests.some((path) => editorRequest.test(path)),
    '选择笔记后按需加载编辑器',
  )
  await phone.close()
  await page.keyboard.press('Meta+o')
  await page.getByLabel('快速查找笔记').fill('xmzb')
  await page.keyboard.press('Enter')
  await heading.getByText('项目周报', { exact: true }).waitFor()
  await click('固定标签 项目周报')
  await click('并排打开笔记')
  await dialog.locator('.nt-picker button').first().click()
  const right = page.locator('.nt-reference .cm-content')
  await right.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText(' 右栏追加')
  await page.waitForFunction(() =>
    document.querySelector('.nt-reference .nt-footer')?.textContent.includes('已保存'),
  )
  assert.match(
    (await pool.query("SELECT markdown FROM note_pages WHERE path='实验记录'")).rows[0].markdown,
    /右栏追加/,
  )
  await page.screenshot({ path: '.local/workspace-pair.png' })
  await click('关闭右栏')
  await click('关闭标签 实验记录')
  await click('重新打开关闭的笔记')
  await heading.getByText('实验记录', { exact: true }).waitFor()
  await page.reload()
  await editor.waitFor()
  await btn('取消固定 项目周报').waitFor()
  await click('组合筛选')
  await dialog.getByLabel('最近修改').selectOption('7')
  await dialog.getByLabel('含未完成清单').check()
  await dialog.getByLabel('筛选名称').fill('最近七天未完成')
  await click('保存筛选', dialog)
  await click('应用筛选', dialog)
  assert.equal(await page.locator('.nt-item').count(), 1)
  await click('清除筛选')
  await library.locator('[role="treeitem"][title="实验记录"]').click({ button: 'right' })
  await dialog.getByPlaceholder('例如 研究/待读').fill('资料/研究')
  await click('确认', dialog)
  await click('撤销整理')
  await btn('撤销整理').waitFor({ state: 'hidden' })
  await click('专注写作')
  assert.equal(await library.isVisible(), false)
  await page.keyboard.press('Escape')
  await library.waitFor()
  await openMenu('保存为模板')
  await dialog.getByLabel('模板名称').fill('实验')
  await click('确认', dialog)
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await count(), 3)
  await openMenu('合并到另一篇')
  const opts = await dialog.locator('option').allTextContents()
  assert.ok(opts.includes('项目周报'))
  await dialog.getByLabel('目标笔记').selectOption({ label: '项目周报' })
  await dialog.locator('pre').waitFor()
  await dialog.getByRole('checkbox').check()
  await click('确认合并', dialog)
  await heading.getByText('项目周报', { exact: true }).waitFor()
  assert.match(await editor.innerText(), /右栏追加/)
  console.log('✓ 空白退出、首行命名、拼音、双栏写作、重开标签、组合筛选、整理撤销、模板和合并')
  await page.evaluate(() => {
    const id = crypto.randomUUID(),
      root = 'soulstack.notes.recover.'
    const epoch = Object.keys(localStorage)
      .find((k) => k.startsWith('soulstack.notes.tabs.'))
      .split('.')
      .at(-1)
    localStorage.setItem(
      root + epoch + '.example.' + id,
      JSON.stringify({ epoch, version: 1, path: '断线笔记', token: id, markdown: '跨窗口草稿' }),
    )
  })
  await page.reload()
  await click('笔记库操作')
  await click('恢复本地草稿')
  await dialog.locator('summary').filter({ hasText: '断线笔记' }).click()
  await click('恢复为私密副本')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(
    (await pool.query('SELECT "agentAllowed" FROM note_pages WHERE path=\'跨窗口草稿\'')).rows[0]
      .agentAllowed,
    false,
  )
  for (const [width, height] of [
    [880, 550],
    [360, 740],
    [1370, 850],
  ]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(200)
    const overflow = await page
      .locator(
        '.nt-docbar:visible,.nt-tabs:visible,.nt-title:visible,.nt-library-top:visible,.nt-footer:visible',
      )
      .evaluateAll((nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className))
    assert.deepEqual(overflow, [])
    await page.screenshot({ path: '.local/workspace-' + width + '.png' })
  }
  assert.deepEqual(errors, [])
  console.log('✓ 草稿私密恢复、三种窗口尺寸，无外部模型请求')
} catch (e) {
  console.error(errors, (await page?.locator('body').innerText())?.slice(-400))
  await page?.screenshot({ path: '.local/workspace-error.png' }).catch(() => {})
  throw e
} finally {
  await browser?.close()
  await app.locals.closeAgents()
  server.closeAllConnections()
  await server[Symbol.asyncDispose]()
  await close()
}
