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
  await create('城市观察/清晨的渡口', '第一班船六点四十分离岸。')
  await create('城市观察/菜场的声音', '八点以前，最响的是摊主抖开纸袋的声音。')
  await create('阅读/街道的美学', '走过一条巷子，记下三处让人停下来的地方。')
  await create('灵感清单', '为这座城市画一张声音地图。')
  const text = `周六下午下了一场短雨。屋檐下挤了六个人，谁都没想到会在这里听完一首歌。

## 从桥上到街角

沿河的石板路比平时亮。自行车驶过时，轮子在水面上划出两道细线，过了红绿灯就看不见了。

> 修伞的师傅说，雨一停，街上就有了第二片天空。

书店把旧木凳搬到了门外。等车的人坐下来翻书，车来了，又把书放回原处。

## 下次再来

- [x] 记下修伞铺的位置
- [ ] 带上录音笔，录一段雨水从屋檐落进铁桶的声音`
  const { note } = await create('城市观察/雨后的老街', text)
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
    viewport: { width: 1680, height: 950 },
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(9000)
  page.on('pageerror', (e) => errors.push(e.message))
  const notes = page.locator('.nt-shell')
  const bar = page.locator('.workbar')
  const dock = bar.locator('.dock')
  const editor = notes.locator('.nt-document .cm-content')
  const tree = notes.getByRole('tree', { name: '笔记文件树' })
  const btn = (label, scope = notes) => scope.getByRole('button', { name: label, exact: true })
  const enter = btn('应用内全屏')
  const leave = btn('退出应用内全屏')
  const windowEnter = btn('窗口全屏')
  const windowLeave = btn('退出窗口全屏')
  const focus = btn('专注写作')
  const unfocus = btn('退出专注写作')
  const shot = async (name) => {
    await page.mouse.move(2, 2)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: '.local/notes-' + name + '-' + engine + '.png', animations: 'disabled' })
  }
  const fullscreen = async () => {
    await page.waitForFunction(() => document.fullscreenElement === document.documentElement)
    if (engine === 'chrome')
      assert.ok(await page.evaluate(() => document.documentElement.matches(':fullscreen')))
  }
  const fillsWindow = async () => {
    await bar.waitFor({ state: 'hidden' })
    assert.equal(await dock.isVisible(), false)
    await page.waitForFunction(() => {
      const box = document.querySelector('.nt-shell')?.getBoundingClientRect()
      return (
        box &&
        Math.abs(box.left) <= 1 &&
        Math.abs(box.top) <= 1 &&
        Math.abs(box.right - innerWidth) <= 1 &&
        Math.abs(box.bottom - innerHeight) <= 1 &&
        document.documentElement.scrollWidth <= innerWidth + 1 &&
        document.documentElement.scrollHeight <= innerHeight + 1
      )
    })
  }
  const restored = async () => {
    await enter.waitFor()
    await windowEnter.waitFor()
    await dock.waitFor()
    await page.waitForFunction(() => !document.fullscreenElement)
    assert.ok((await notes.boundingBox()).y > 0, '退出全屏后需为导航栏留出空间')
  }

  const route = '#notes/' + note.id
  await page.goto('http://127.0.0.1:' + server.address().port + '/' + route)
  await editor.waitFor()
  await tree.waitFor()
  const noSystemScreen = async () => assert.equal(await page.evaluate(() => document.fullscreenElement), null)
  const justWriting = async () => {
    await unfocus.waitFor()
    await fillsWindow()
    await editor.waitFor()
    assert.equal(
      await notes
        .locator(
          '.nt-library:visible,.nt-tabs:visible,.nt-docbar:visible,.nt-undo:visible,.nt-title:visible,.nt-format:visible,.nt-reference:visible,.nt-inspector:visible,.nt-preview:visible,.nt-footer:visible,.cm-gutters:visible',
        )
        .count(),
      0,
    )
    await page.waitForFunction(() => document.activeElement.matches('.nt-document .cm-content'))
  }
  await shot('modes')
  await enter.click()
  await leave.waitFor()
  await noSystemScreen()
  await fillsWindow()
  await tree.waitFor()
  await btn('笔记库操作').click()
  await btn('用法与快捷键').click()
  await page.locator('dialog').getByText('全屏与专注写作').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('dialog[open]').waitFor({state:'hidden'})
  await leave.waitFor()
  await btn('预览').click()
  await notes.locator('.nt-preview').getByText('下次再来').waitFor()
  await shot('fullscreen')
  await focus.click()
  await justWriting()
  await noSystemScreen()
  await page.keyboard.press('Escape')
  await leave.waitFor()
  await fillsWindow()
  await notes.locator('.nt-preview').waitFor()
  await btn('编辑').click()
  await editor.waitFor()
  await page.keyboard.press('Escape')
  await restored()

  // The window can be expanded while the workspace navigation remains visible.
  await windowEnter.click()
  await fullscreen()
  await windowLeave.waitFor()
  await dock.waitFor()
  await tree.waitFor()
  await shot('window')
  await enter.click()
  await fillsWindow()
  await focus.click()
  await justWriting()
  await unfocus.click()
  await fullscreen()
  await tree.waitFor()
  await fillsWindow()
  await windowLeave.click()
  await windowEnter.waitFor()
  await noSystemScreen()
  await fillsWindow()
  await leave.click()
  await restored()

  // A system exit (green button / OS command) should leave the writing choice intact.
  await btn('进入全屏', bar).click()
  await fullscreen()
  await windowLeave.waitFor()
  await focus.click()
  await justWriting()
  await page.evaluate(() => document.exitFullscreen())
  await noSystemScreen()
  await justWriting()
  await page.keyboard.press('Escape')
  await restored()

  await windowEnter.click()
  await fullscreen()
  await enter.click()
  await fillsWindow()
  await leave.click()
  await dock.waitFor()
  await fullscreen()
  await page.evaluate(() => {
    location.hash = '#today'
  })
  await page.locator('main.page-today').waitFor()
  await dock.waitFor()
  await fullscreen()
  await page.evaluate((hash) => {
    location.hash = hash
  }, route)
  await windowLeave.waitFor()
  await dock.waitFor()
  await windowLeave.click()
  await restored()
  await editor.waitFor()

  await focus.click()
  await justWriting()
  await noSystemScreen()
  await shot('zen')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText(text + '。')
  await unfocus.click()
  await restored()
  await tree.waitFor()
  await page.waitForFunction(
    () => document.querySelector('.nt-footer [role=status]')?.textContent === '已保存',
  )
  assert.equal(
    (await one(pool, 'SELECT markdown FROM note_pages WHERE id=$1', [note.id])).markdown,
    text + '。',
  )

  // Preserve the second editor and its undo stack, including unsaved changes.
  await btn('并排打开笔记').click()
  await page.locator('dialog .nt-picker button').first().click()
  const right = notes.locator('.nt-reference .cm-content')
  await right.click()
  const original = await right.innerText()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('第二栏的修改')
  await focus.click()
  await justWriting()
  await page.keyboard.press('Escape')
  await right.waitFor()
  assert.equal(await right.innerText(), '第二栏的修改')
  await right.click()
  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await right.innerText(), original)
  await btn('关闭右栏').click()

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await enter.click()
    await fillsWindow()
    await btn('返回笔记目录').click()
    await tree.waitFor()
    await fillsWindow()
    await shot('mobile-library-' + width)
    assert.ok(await leave.evaluate((el) => el.getBoundingClientRect().right <= innerWidth))
    await leave.click()
    await restored()
    await tree.locator('[aria-current="page"]').click()
    await editor.waitFor()
    await shot('mobile-modes-' + width)
    assert.ok(await focus.evaluate((el) => el.getBoundingClientRect().right <= innerWidth))
    await focus.click()
    await justWriting()
    await unfocus.click()
    await restored()
  }

  await page.evaluate(() => {
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: () => Promise.reject(new DOMException('denied', 'NotAllowedError')),
    })
  })
  await enter.click()
  await windowEnter.click()
  await page.getByText('未能进入窗口全屏。', { exact: false }).first().waitFor()
  await fillsWindow()
  await focus.click()
  await justWriting()
  await noSystemScreen()
  await page.keyboard.press('Escape')
  await leave.click()
  await restored()
  await editor.waitFor()
  assert.deepEqual(errors, [])
  console.log(
    engine === 'webkit' ? 'WebKit 真实全屏' : 'Chrome 真实全屏',
    '应用内全屏、窗口全屏、专注写作独立切换、组合退出、跨模块、并排撤销、正文保存、手机和拒绝全屏时的降级均通过',
  )
} catch (error) {
  console.error(errors)
  await page?.screenshot({ path: '.local/notes-fullscreen-' + engine + '-error.png' }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  server?.close()
  await app?.locals.closeAgents?.()
  await close()
}
