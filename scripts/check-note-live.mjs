import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { one, tx } from '../server/db.mjs'
import { manageNotes } from '../server/notes.mjs'
import { fixture } from '../tests/fixture.mjs'

const engine = process.env.UI_ENGINE || 'chrome'
const { pool, close } = await fixture()
const errors = []
let app, server, browser, page
try {
  const create = (path, markdown) =>
    tx(pool, (db) => manageNotes(db, { op: 'create', path, markdown, agentAllowed: true }))
  await create('阅读/春日书单', '每人带一本读过两遍的书。')
  await create('阅读/摘录', '记下读到这里时的想法。')
  await create('读书会/场地笔记', '靠窗的长桌能坐八个人。')
  await create('读书会/上期回顾', '大家都喜欢最后的自由交换环节。')
  const text = `## 这次读什么

我们围坐在**窗边的长桌**旁，从 [[阅读/春日书单|春日书单]] 里各挑一篇，读给彼此听。 #读书会

> [!tip] 带一本旧书
> 在最喜欢的那一页夹一张便签，写下==想问作者的一句话==。

## 周六下午

| 时间 | 环节 | 主持人 |
| --- | --- | --- |
| 14:00 | 交换书签 | 林夏 |
| 14:30 | 轮流朗读 | 小川 |

- [x] 订好靠窗的座位
- [ ] 准备八张空白书签

把 *当天的录音* 和 [现场照片](https://example.com/album "照片") 放进同一个文件夹。

---

\`\`\`md
**示例** #原样保留 ==正文==
\`\`\`

最后一行`
  const { note } = await create('读书会/周末共读计划', text)
  app = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    model: async () => {
      throw Error('不应调用模型')
    },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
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
  const notes = page.locator('.nt-shell')
  const bar = page.locator('.workbar')
  const editor = notes.locator('.nt-document .cm-content')
  const mode = (name) => notes.locator('.nt-modes').getByRole('button', { name, exact: true })
  const format = (name) => notes.locator('.nt-format').getByRole('button', { name, exact: true })
  const shot = async (name) => {
    await page.mouse.move(2, 2)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: '.local/notes-' + name + '-' + engine + '.png', animations: 'disabled' })
  }
  const saved = async (expected) => {
    await page.waitForFunction(
      () => document.querySelector('.nt-footer [role=status]')?.textContent === '已保存',
    )
    assert.equal(
      (await one(pool, 'SELECT markdown FROM note_pages WHERE id=$1', [note.id])).markdown,
      expected,
    )
  }
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.goto('http://127.0.0.1:' + server.address().port + '/#notes/' + note.id)
  await editor.waitFor()
  await notes.getByRole('button', { name: '应用内全屏', exact: true }).click()
  await bar.waitFor({ state: 'hidden' })
  await editor.locator('.nt-live-row input').first().waitFor()
  await shot('live')
  assert.equal(await mode('编辑').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await editor.locator('.nt-live-heading').allTextContents(), ['这次读什么', '周六下午'])
  assert.equal(await editor.locator('.nt-live-callout-badge').textContent(), 'TIP')
  assert.equal(await editor.locator('.nt-live-divider').count(), 1)
  assert.equal(await editor.locator('.nt-live-language').textContent(), 'md')
  const bold = editor.locator('.nt-live-bold')
  assert.equal(await bold.textContent(), '窗边的长桌')
  assert.deepEqual(await editor.locator('.nt-live-link').allTextContents(), ['春日书单', '现场照片'])
  assert.equal(await editor.locator('.nt-live-highlight').textContent(), '想问作者的一句话')
  assert.deepEqual(await editor.locator('.nt-live-tag').allTextContents(), ['#读书会'])
  assert.ok((await editor.innerText()).includes('**示例** #原样保留 ==正文=='))
  await bold.click()
  assert.equal(await format('加粗').getAttribute('aria-pressed'), 'true')
  assert.equal(await bold.textContent(), '窗边的长桌')
  await page.keyboard.insertText('木')
  const inserted = await bold.textContent()
  assert.equal(inserted.replace('木', ''), '窗边的长桌')
  await mode('源码').click()
  await editor.locator('.nt-live-row').first().waitFor({ state: 'detached' })
  assert.ok((await editor.innerText()).includes('**' + inserted + '**'))
  await mode('编辑').click()
  await bold.waitFor()
  await page.keyboard.press(mod + '+z')
  assert.equal(await bold.textContent(), '窗边的长桌')
  await format('加粗').click()
  assert.equal(await bold.count(), 0)
  await format('加粗').click()
  await page.keyboard.press(mod + '+z')
  await page.keyboard.press(mod + '+z')
  assert.equal(await bold.textContent(), '窗边的长桌')
  const cell = (row, col) =>
    editor.locator('.nt-live-row[data-row="' + row + '"] input[data-col="' + col + '"]')
  await cell(1, 1).click()
  await page.keyboard.press(mod + '+a')
  if (engine === 'chrome') {
    const ime = await page.context().newCDPSession(page)
    await ime.send('Input.imeSetComposition', { text: 'fenxiang', selectionStart: 8, selectionEnd: 8 })
    assert.equal(await cell(1, 1).inputValue(), 'fenxiang')
    await ime.send('Input.insertText', { text: '分享' })
    await ime.detach()
  } else await page.keyboard.insertText('分享')
  await page.keyboard.type('ABC', { delay: 55 })
  assert.equal(await cell(1, 1).inputValue(), '分享ABC')
  await page.keyboard.press('Tab')
  assert.ok(await cell(1, 2).evaluate((el) => el.matches(':focus')))
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.insertText('分享书签')
  await page.keyboard.press('Enter')
  assert.ok(await cell(2, 1).evaluate((el) => el.matches(':focus')))
  await page.keyboard.press('Escape')
  await cell(1, 1).click()
  await page.keyboard.press(mod + '+a')
  await mode('源码').click()
  await notes.locator('.nt-editor[data-live="false"]').waitFor()
  await mode('编辑').click()
  await cell(1, 1).waitFor()
  await page.waitForFunction(() => document.activeElement?.matches('.nt-live-row input'))
  assert.deepEqual(
    await cell(1, 1).evaluate((el) => [el.matches(':focus'), el.selectionStart, el.selectionEnd]),
    [true, 0, 4],
  )
  assert.ok(await format('二级标题').isDisabled())
  await format('加粗').click()
  assert.equal(await cell(1, 1).inputValue(), '**分享书签**')
  await page.keyboard.press(mod + '+b')
  assert.equal(await cell(1, 1).inputValue(), '分享书签')
  await page.keyboard.press('Escape')
  assert.ok(await format('二级标题').isEnabled())
  await editor.getByRole('checkbox', { name: '勾选 准备八张空白书签' }).click()
  const updated = text.replace('交换书签', '分享书签').replace('[ ]', '[x]')
  await saved(updated)
  await page.keyboard.press(mod + '+Shift+e')
  await notes.locator('.nt-editor[data-live="false"]').waitFor()
  await shot('live-source')
  await page.keyboard.press(mod + '+Shift+e')
  await bold.waitFor()
  // Exercise plain text selection and writing with a pending style from an empty line.
  await editor.getByText('最后一行', { exact: true }).click()
  const end = mod === 'Meta' ? 'Meta+ArrowRight' : 'End'
  await page.keyboard.press(end)
  await page.keyboard.press(mod === 'Meta' ? 'Meta+Shift+ArrowLeft' : 'Shift+Home')
  await format('高亮').click()
  await editor.locator('.nt-live-highlight').filter({ hasText: '最后一行' }).waitFor()
  await page.keyboard.press(mod + '+Shift+h')
  assert.equal(await editor.locator('.nt-live-highlight').count(), 1)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press(end)
  await page.keyboard.press('Enter')
  await page.keyboard.press(mod + '+b')
  await page.keyboard.insertText('下期选书')
  await editor.locator('.nt-live-bold').filter({ hasText: '下期选书' }).waitFor()
  await saved(updated + '\n**下期选书**')
  await page.reload()
  await cell(1, 1).waitFor()
  assert.equal(await cell(1, 1).inputValue(), '分享书签')
  await editor.locator('.nt-live-tag').click({ modifiers: [mod] })
  await notes.locator('.nt-library').getByText('#读书会', { exact: true }).first().waitFor()
  await page.setViewportSize({ width: 320, height: 720 })
  await notes.locator('.nt-library').getByText('周末共读计划', { exact: true }).click()
  await editor.waitFor()
  await shot('live-phone')
  const overflow = await notes.locator('.nt-docbar').evaluate((el) => el.scrollWidth - el.clientWidth)
  assert.ok(overflow <= 1, '窄屏模式按钮溢出 ' + overflow)
  assert.deepEqual(errors, [])
  console.log(engine, '即时排版、源码、撤销、表格键盘操作、清单、标签和保存通过')
} catch (error) {
  console.error(errors)
  await page?.screenshot({ path: '.local/notes-live-' + engine + '-error.png' }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  server?.close()
  await app?.locals.closeAgents?.()
  await close()
}
