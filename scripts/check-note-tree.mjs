import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { one, tx } from '../server/db.mjs'
import { libraryConfig, manageNotes } from '../server/notes.mjs'

const { pool, close } = await fixture()
const engine = process.env.UI_ENGINE || 'chrome'
const output = '.local/note-tree-' + engine
const errors = []
let browser, page, server, app
try {
  const folder = '产品设计/用户研究'
  const current = folder + '/通勤中的阅读'
  const root = '灵感清单'
  const article = `周三傍晚，我和三位读者坐了同一班地铁。一路上，他们打开书的次数比我想象的多，每次读得却很短。

## 读到哪里了？

> “我记得上次读到一棵开花的树，想先找到那一段。”

有人靠页码，有人记住了一幅画。两位读者重新打开书时，都先往上翻了半页。

## 下次试一试

- [x] 在书签旁保留上一段的末句
- [ ] 请读者在换乘后接着读，记录停顿的时间

下周访谈前，再看一遍 [[访谈提纲]]。`
  const create = (path, markdown) =>
    tx(pool, (db) => manageNotes(db, { op: 'create', path, markdown, agentAllowed: true }))
  await create('产品设计/用户研究/访谈提纲', '上一次读完一本书是在什么时候？')
  await create('产品设计/原型草图', '给书签留一点空间。')
  await create('读书/山茶文具店', '手写的信也有自己的语气。')
  await create('读书/看不见的城市', '从一座桥开始读。')
  await create('生活/周末散步', '沿河走到老书店，等第一炉面包出炉。')
  await create('生活/阳台花历', '迷迭香开出了淡紫色的小花。')
  await create(root, '把一年的车票做成一本小册子。')
  const { note } = await create(current, article)
  const { revision } = await libraryConfig(pool)
  await tx(pool, (db) => manageNotes(db, { op: 'addFolder', path: '旅行', revision }))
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
  const desktop = { width: 1440, height: 900 }
  page = await browser.newPage({ viewport: desktop, locale: 'zh-CN', reducedMotion: 'reduce' })
  page.setDefaultTimeout(7500)
  page.on('pageerror', (e) => errors.push(e.message))
  const library = page.locator('.nt-library')
  const tree = library.getByRole('tree', { name: '笔记文件树' })
  const button = (name, scope = library) => scope.getByRole('button', { name, exact: true })
  const item = (path, attrs = '') => tree.locator(`[role="treeitem"][title="${path}"]${attrs}`)
  const active = (path) => item(path, '[aria-current="page"]').waitFor()
  const shot = async (suffix = '') => {
    await page.mouse.move(2, 2)
    await page.evaluate(() => document.fonts.ready)
    for (const el of [library, tree, page.locator('.nt-library-top')])
      assert.ok(await el.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), '目录横向溢出')
    await page.screenshot({ path: output + suffix + '.png', animations: 'disabled' })
  }
  await page.goto('http://127.0.0.1:' + server.address().port + '/#notes/' + note.id)
  await active(current)
  await item(folder, '[aria-expanded="true"]').waitFor()
  await item('读书', '[aria-expanded="false"]').waitFor()
  await item('旅行').waitFor()
  await item('读书').click()
  await item('生活').click()
  await item('生活/阳台花历').waitFor()
  await button('预览', page).click()
  await page.locator('.nt-preview').getByText('下次试一试').waitFor()
  await shot()
  await page.setViewportSize({ width: 390, height: 844 })
  await button('返回笔记目录', page).click()
  await active(current)
  await shot('-mobile')
  await page.setViewportSize({ width: 320, height: 680 })
  assert.ok(await tree.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), '小屏文件树横向溢出')
  await item(root).click()
  await page.locator('.nt-title h2').getByText(root).waitFor()
  await button('返回笔记目录', page).click()
  await active(root)
  await item(current).click()
  await page.setViewportSize(desktop)
  await active(current)
  await button('全部折叠').click()
  await item(folder).waitFor({ state: 'hidden' })
  await item('产品设计').press('ArrowRight')
  await item(folder).waitFor()
  await item(folder).press('ArrowRight')
  await active(current)
  await item(current).press('ArrowLeft')
  await item(folder, ':focus').waitFor()
  await page.keyboard.press('ArrowLeft')
  await item(current).waitFor({ state: 'hidden' })
  await button('定位当前笔记').click()
  await active(current)
  await button('全部折叠').click()
  await button('全部展开').click()
  await item('读书/山茶文具店').waitFor()
  const search = library.getByLabel('搜索笔记', { exact: true })
  await search.fill('手写的信')
  await library.locator('.nt-item[title="读书/山茶文具店"]').waitFor()
  await tree.waitFor({ state: 'hidden' })
  await search.press('Escape')
  await active(current)
  await button('列表').click()
  const row = library.locator('.nt-list .nt-item[title="灵感清单"]')
  await row.waitFor()
  await page.reload()
  await row.waitFor()
  assert.equal(await tree.isVisible(), false)
  await button('文件树').click()
  await item(root).click()
  const editor = page.locator('.nt-document .cm-content')
  await editor.getByText('把一年的车票', { exact: false }).first().click()
  await page.keyboard.insertText('装订样册')
  await item(current).click()
  await active(current)
  assert.match(
    (await one(pool, 'SELECT markdown FROM note_pages WHERE path=$1', [root])).markdown,
    /装订样册/,
  )
  await item('旅行').click()
  await button('在 旅行 中新建笔记').click()
  await page.locator('.nt-document .cm-content:focus').waitFor()
  await page.keyboard.insertText('大理春日散步')
  await active('旅行/大理春日散步')
  const dialog = page.getByRole('dialog')
  await item('旅行').hover()
  await button('新建子目录 旅行').click()
  const field = dialog.getByLabel('文件夹路径')
  await field.pressSequentially('2027')
  assert.equal(await field.inputValue(), '旅行/2027')
  await button('创建文件夹', dialog).click()
  await item('旅行/2027', '[aria-expanded="true"]').waitFor()

  await item('旅行/大理春日散步').dragTo(item('旅行/2027'))
  await dialog.waitFor()
  assert.equal(await dialog.getByLabel('移动到').inputValue(), '旅行/2027')
  await button('确认', dialog).click()
  await active('旅行/2027/大理春日散步')
  await button('撤销整理', page).click()
  await active('旅行/大理春日散步')
  await item('旅行/2027').hover()
  await button('管理文件夹 旅行/2027').click()
  await field.fill('旅行/明年')
  await button('保存位置', dialog).click()
  await item('旅行/明年').waitFor()
  await item('旅行/2027').waitFor({ state: 'hidden' })
  await pool.query(`INSERT INTO note_pages(path,"pathKey",markdown)
       SELECT '归档资料/记录'||i,'归档资料/记录'||i,'记录' FROM generate_series(1,10000) i`)
  await pool.query(`INSERT INTO note_assets(path,"pathKey",content)
    VALUES ('旅行/地图.txt','旅行/地图.txt',convert_to('洱海','UTF8'))`)
  await page.reload()
  await active('旅行/大理春日散步')
  await item('旅行/地图.txt').click()
  await dialog.getByText('旅行/地图.txt · 0 篇引用').waitFor()
  await button('关闭', dialog).click()
  await item('归档资料').click()
  await item('归档资料/记录1').waitFor()
  await item('归档资料/记录1').press('End')
  await item(root, ':focus').waitFor()
  assert.ok((await tree.getByRole('treeitem').count()) < 100, '大目录只渲染可见行及缓冲区')
  await item(root).press('Home')
  await item('产品设计', ':focus').waitFor()
  await tree.evaluate((e) => {
    e.scrollTop = Math.floor(e.scrollHeight / 2)
  })
  await item('归档资料/记录5001').waitFor()
  await search.fill('手写的信')
  await tree.waitFor({ state: 'hidden' })
  await search.press('Escape')
  await item('归档资料/记录5001').waitFor()
  await button('定位当前笔记').click()
  await active('旅行/大理春日散步')
  await button('全部折叠').click()
  await item('旅行').waitFor()
  assert.deepEqual(errors, [])
  console.log(engine, '笔记树、键盘、定位、视图记忆、切换保存、目录操作、附件、一万篇笔记和手机浏览通过')
} catch (e) {
  console.error(errors)
  await page?.screenshot({ path: output + '-error.png' }).catch(() => {})
  throw e
} finally {
  await browser?.close()
  server?.close()
  await app?.locals.closeAgents?.()
  await close()
}
