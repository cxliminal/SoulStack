import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate'
import { appFor } from '../server/app.mjs'
import { useCachedWeather } from './browser-weather.mjs'
import { fixture } from '../tests/fixture.mjs'
import { one } from '../server/db.mjs'
const { pool, close } = await fixture()
const requests = []
const app = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  model: async (input, selection, options) => {
    requests.push({ input, options })
    return {
      summary: '周四定稿，周五发布。[1]',
      actions: [{ kind: 'task', op: 'create', changes: { title: '不能执行这项操作' } }],
    }
  },
  agentModel: async () => {
    throw new Error('不应调用工作区工具')
  },
})
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const errors = []
let browser, page
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const click = (name, scope) => button(name, scope).click()
const dialog = () => page.getByRole('dialog')
const field = () => page.getByLabel('笔记名称或路径')
const editor = () => page.locator('.nt-editor .cm-content')
const title = (name) => page.locator('.nt-title h2').getByText(name, { exact: true }).waitFor()
const menu = async (name) => {
  await click('笔记操作')
  await click(name, page.locator('.nt-popup'))
}
const library = async (name) => {
  await click('笔记库操作')
  await click(name, page.locator('.nt-popup'))
}
const byPath = (path) => one(pool, 'SELECT * FROM note_pages WHERE path=$1 AND "deletedAt" IS NULL', [path])
const shot = (name) => page.screenshot({ path: '.local/notes-' + name + '.png', animations: 'disabled' })
const saved = () =>
  page
    .locator('.nt-footer [role=status]')
    .getByText('已保存', { exact: true })
    .or(page.locator('.nt-footer [role=status]').filter({ hasText: /^已保存$/ }))
    .first()
    .waitFor()
async function enter(text) {
  await editor().click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText(text)
  await page.keyboard.press('ControlOrMeta+s')
  await saved()
}
async function create(name) {
  await click('从模板新建', page.locator('.nt-library'))
  await field().fill(name)
  await click('创建笔记')
  await title(name.split('/').at(-1))
  await editor().waitFor()
}
async function fits() {
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    '笔记页面横向溢出',
  )
  const hidden = await page
    .locator('.nt-docbar:visible,.nt-library-top:visible,.nt-title:visible,.nt-footer:visible')
    .evaluateAll((nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className))
  assert.deepEqual(hidden, [])
}
try {
  await mkdir('.local', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: { width: 1366, height: 850 }, locale: 'zh-CN' })
  page.setDefaultTimeout(6200)
  page.on('pageerror', (e) => errors.push(e.stack?.slice(0, 350) || e.message))
  const network = []
  page.on('request', (r) => {
    if (!r.url().startsWith(url) && /^https?:/.test(r.url())) network.push(r.url().slice(0, 90))
  })
  await useCachedWeather(page)
  await page.goto(url)
  await click('更多功能')
  await page.locator('a[href="#notes"]').click()
  await page.getByText('写下第一篇笔记').waitFor()
  await shot('welcome')
  await click('列表', page.locator('.nt-library'))
  await create('研发/周报')
  const content =
    '---\naliases: [发布安排]\ntags: [重点]\n---\n# 计划\n周四定稿，周五发布。 #项目/发布\n\n## 行动\n- [ ] 核对排期\n- [x] 整理纪要\n\n[[研发/资料|更多资料]]\n\n> [!note] 提醒\n> 检查反馈。\n\n> [!tip]\n> 核对资料和日程。\n\n%%内部批注%%\n\n![远程](https://example.invalid/pixel.png)\n<script>window.unsafe=1</script>'
  let catalogReloads = 0
  const countCatalog = (r) => {
    if (r.url() === url + '/api/notes' && r.request().method() === 'GET' && r.status() === 200)
      catalogReloads++
  }
  page.on('response', countCatalog)
  await enter(content)
  await page.locator('.nt-item').getByText('周四定稿', { exact: false }).first().waitFor()
  page.off('response', countCatalog)
  assert.equal(catalogReloads, 0, '正文保存时不应重新下载整份目录')
  const first = await byPath('研发/周报')
  assert.equal(first.markdown, content)
  await page.reload()
  await editor().getByText('周四定稿', { exact: false }).first().waitFor()
  await click('预览')
  const preview = page.locator('.nt-preview')
  await preview.getByText('检查反馈。').waitFor()
  await preview.getByText('TIP', { exact: true }).waitFor()
  await preview.getByText('核对资料和日程。', { exact: true }).waitFor()
  assert.equal(await preview.locator('script,img').count(), 0)
  assert.ok(!(await preview.innerText()).includes('内部批注'))
  await preview.getByRole('checkbox', { name: '整理纪要' }).uncheck()
  await saved()
  assert.match((await byPath('研发/周报')).markdown, /- \[ \] 整理纪要/)
  await click('转为待办 核对排期', preview)
  await click('创建待办', dialog())
  await preview.getByText('打开待办').waitFor()
  const task = await one(pool, 'SELECT id,title,description FROM tasks WHERE title=$1', ['核对排期'])
  assert.ok(task.description.includes(first.id))
  await preview.getByText('打开待办').click()
  await page.getByText('打开来源笔记').click()
  await title('周报')
  await click('预览')
  await click('更多资料', preview)
  assert.equal(await field().inputValue(), '研发/资料')
  await click('创建笔记')
  await title('资料')
  await enter('## 附录\n月度核对码 HZ_9015 #资料\n\n[[研发/周报#计划]]')
  await click('查看双链')
  await page.getByText('反向链接 · 1').waitFor()
  await fits()
  await shot('links')
  await click('查找未链接的提及')
  await page.getByText('未链接的提及 · 1').waitFor()
  await page.locator('.nt-inspector .nt-mention').filter({ hasText: '核对资料和日程。' }).click()
  await page.waitForURL('**/#notes/' + first.id + '/L18')
  await title('周报')
  await menu('重命名或移动')
  await field().fill('产品/发布安排')
  await click('保存位置')
  await title('发布安排')
  assert.match((await byPath('研发/资料')).markdown, /\[\[产品\/发布安排#计划\]\]/)
  await click('问这篇笔记')
  await page.getByLabel('向 Agent 提问', { exact: true }).fill('何时发布？')
  await click('向 Agent 提问')
  await page.locator('.nt-agent article').waitFor()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].input.notes.length, 1)
  assert.ok(requests[0].input.notes[0].text.includes('周四定稿'))
  assert.doesNotMatch(JSON.stringify(requests[0]), /HZ_9015|内部批注|核对码/)
  assert.equal((await one(pool, 'SELECT count(*)::int n FROM tasks')).n, 1)
  await shot('agent')
  await page.getByText('打开对话 · 笔记', { exact: false }).click()
  await page.locator('[aria-label="笔记来源"] a').first().waitFor()
  await click('存为笔记')
  await click('新建私密笔记', dialog())
  await click('打开笔记', dialog())
  await page.locator('.nt-docmeta .nt-private').waitFor()
  assert.ok((await editor().innerText()).includes('周四定稿'))
  const clip = await one(pool, "SELECT * FROM note_pages WHERE path LIKE '对话/%'")
  assert.equal(clip.agentAllowed, false)
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByLabel('全局搜索输入框')
  await search.fill('HZ_9015')
  await page.locator('#search-results').getByText('研发/资料', { exact: true }).first().waitFor()
  await search.press('Enter')
  await title('资料')
  assert.ok(page.url().endsWith('/L2'))
  const local = page.getByLabel('搜索笔记', { exact: true })
  await local.fill('#项目')
  await page.locator('.nt-list .nt-item').filter({ hasText: '发布安排' }).waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.nt-item').length === 1)
  await local.press('Enter')
  await title('发布安排')
  await local.fill('')
  await menu('设为私密')
  await page.getByText('私密', { exact: true }).waitFor()
  await click('问这篇笔记')
  await page.getByText('当前不可读取').waitFor()
  await click('收起信息栏')
  console.log('✓ Markdown 编辑与持久化、反向链接、任务往返、重命名、私密问答、对话留存、全局定位')
  assert.equal(requests.length, 1)
  await menu('历史版本')
  await dialog().getByText('恢复此版本', { exact: true }).waitFor()
  await dialog().getByLabel('选择历史版本').selectOption('1')
  await dialog().getByText('（空白笔记）', { exact: true }).waitFor()
  await click('恢复此版本', dialog())
  await dialog().waitFor({ state: 'hidden' })
  assert.equal((await byPath('产品/发布安排')).markdown, '')
  await menu('历史版本')
  await dialog().getByText('恢复此版本', { exact: true }).waitFor()
  await click('恢复此版本', dialog())
  await dialog().waitFor({ state: 'hidden' })
  assert.match((await byPath('产品/发布安排')).markdown, /周四定稿/)
  await menu('移入回收站')
  await click('移入回收站', dialog())
  await page.waitForURL('**/#notes')
  await click('筛选笔记')
  await page.locator('.nt-directory button').filter({ hasText: '回收站' }).click()
  await local.fill('核对资料和日程')
  await page.locator('.nt-item').filter({ hasText: '发布安排' }).click()
  await page.waitForURL('**/#notes/' + first.id + '/L18')
  await local.fill('')
  await click('恢复')
  await click('恢复笔记', dialog())
  await editor().waitFor()
  await click('今日笔记')
  await page.getByText('日记', { exact: true }).first().waitFor()
  await enter('日记专属标记')
  await click('今日笔记')
  await saved()
  assert.equal((await one(pool, "SELECT count(*)::int n FROM note_pages WHERE path LIKE '日记/%'")).n, 1)
  await library('新建文件夹')
  await page.getByLabel('文件夹路径', { exact: true }).fill('搭建/模型')
  await click('创建文件夹')
  await dialog().waitFor({ state: 'hidden' })
  await create('搭建/模型/欢迎')
  await enter('模型草稿 123')
  await click('文件夹')
  await click('管理文件夹 搭建/模型')
  await page.getByLabel('文件夹路径', { exact: true }).fill('搭建/演示')
  await click('保存位置')
  await page
    .locator('.nt-breadcrumb')
    .getByText('搭建/演示', { exact: true })
    .or(page.locator('.nt-breadcrumb').filter({ hasText: '搭建/演示' }))
    .first()
    .waitFor()
  assert.ok(await byPath('搭建/演示/欢迎'))
  await library('导入笔记库')
  await page.getByLabel('选择笔记文件', { exact: true }).setInputFiles({
    name: '读书.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('旅途回忆 [[产品/发布安排]]'),
  })
  await click('开始导入')
  await page.getByText('导入 1 篇笔记', { exact: false }).waitFor()
  await click('完成', dialog())
  await title('读书')
  assert.equal((await byPath('读书')).agentAllowed, false)
  await editor().click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Enter')
  await page.getByLabel('上传笔记附件').setInputFiles({
    name: '地图.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  })
  await page.waitForFunction(() => document.querySelector('.nt-editor')?.innerText.includes('地图.png'))
  await saved()
  await click('预览')
  await page.waitForFunction(() => document.querySelector('.nt-preview img')?.naturalWidth === 1)
  const downloaded = page.waitForEvent('download')
  await library('导出笔记库 ZIP')
  await click('下载 ZIP')
  const zip = unzipSync(await readFile(await (await downloaded).path()))
  assert.match(strFromU8(zip['读书.md']), /!\[\[附件\/地图.png\]\]/)
  assert.ok(zip['附件/地图.png'])
  assert.ok(zip['搭建/演示/欢迎.md'])
  console.log('✓ 历史恢复、回收站、今日笔记、移动文件夹、私密导入、插入图片和 ZIP 原文导出')

  await click('编辑')
  const remote = await byPath('读书')
  await editor().click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('本地草稿未提交')
  const response = await page.request.post(url + '/api/notes', {
    headers: { 'X-Soul-Stack': 'local' },
    data: { op: 'update', id: remote.id, version: remote.version, markdown: '另一窗口的新版本' },
  })
  assert.equal(response.status(), 200)
  await page.locator('.nt-status').waitFor()
  assert.equal((await byPath('读书')).markdown, '另一窗口的新版本')
  assert.ok((await editor().innerText()).includes('本地草稿未提交'))
  await click('另存副本', page.locator('.nt-status'))
  await click('保存副本')
  await title('读书 副本')
  assert.equal((await byPath('读书 副本')).markdown, '本地草稿未提交')
  const duplicate = await byPath('读书 副本')
  await editor().click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('本窗口已写')
  const concurrent = await page.request.post(url + '/api/notes', {
    headers: { 'X-Soul-Stack': 'local' },
    data: { op: 'update', id: duplicate.id, version: duplicate.version, markdown: '别处保存了补充' },
  })
  assert.equal(concurrent.status(), 200)
  await click('对照合并', page.locator('.nt-status'))
  await button('保存合并结果').and(page.locator(':enabled')).waitFor()
  assert.equal(await page.getByLabel('已保存的版本').inputValue(), '别处保存了补充')
  assert.equal(await page.getByLabel('合并后的正文').inputValue(), '本窗口已写')
  await page.getByLabel('合并后的正文').fill('本窗口已写，别处保存了补充')
  await click('保存合并结果')
  await dialog().waitFor({ state: 'hidden' })
  assert.equal((await byPath('读书 副本')).markdown, '本窗口已写，别处保存了补充')
  assert.equal((await byPath('读书 副本')).agentAllowed, false)

  await page.goto(url + '/#chat/compose')
  const box = page.getByLabel('对话输入', { exact: true })
  await box.fill('请总结 [[')
  await page.getByRole('listbox', { name: '引用已授权笔记' }).waitFor()
  assert.equal(await page.locator('.note-choices').getByText('读书 副本').count(), 0)
  assert.equal(await page.locator('.note-choices').getByText('产品/发布安排').count(), 0)
  await box.fill('请总结 [[欢迎')
  await page.waitForFunction(() => document.querySelectorAll('.note-choices button').length === 1)
  await box.press('Enter')
  assert.equal(await box.inputValue(), '请总结 [[搭建/演示/欢迎]]')
  await box.press('Enter')
  await page.locator('[aria-label="笔记来源"] a').filter({ hasText: '搭建/演示/欢迎' }).click()
  await title('欢迎')
  assert.equal(requests.length, 2)
  await enter('第一段不外发\n第二段可以发送\n第三段不需要发送')
  await editor().click()
  await page.keyboard.press('ControlOrMeta+Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Shift+End')
  await click('问这篇笔记')
  await page.getByText('问选中段落').waitFor()
  await page.getByLabel('向 Agent 提问', { exact: true }).fill('归纳重点')
  await click('向 Agent 提问')
  await page.locator('.nt-agent article').waitFor()
  assert.equal(requests.length, 3)
  assert.equal(requests[2].input.notes[0].text.trim(), '第二段可以发送')
  assert.doesNotMatch(JSON.stringify(requests[2]), /第一段|第三段/)
  await click('把回答追加到文末')
  await click('确认采纳')
  await button('撤销上次采纳').waitFor()
  await saved()
  assert.match((await byPath('搭建/演示/欢迎')).markdown, /第三段不需要发送[\s\S]*周四定稿，周五发布/)
  await click('收起信息栏')
  await enter('双链补全测试')
  await editor().click()
  await page.keyboard.press('ControlOrMeta+End')
  for (let i = 0; i < 3; i++) {
    await page.keyboard.type(' [[')
    await page.locator('.cm-tooltip-autocomplete').waitFor()
    await page.keyboard.insertText('读书')
    await page.locator('.cm-completionLabel').filter({ hasText: '读书' }).first().waitFor()
    await page.keyboard.press('Tab')
  }
  await page.keyboard.press('ControlOrMeta+s')
  await saved()
  assert.equal((await byPath('搭建/演示/欢迎')).markdown.match(/\[\[读书[^\]]*\]\]/g)?.length, 3)
  console.log('✓ 通过双链选取已授权笔记、按选区问答、将回答写回原文和编辑器链接补全')
  await library('管理 Agent 权限')
  await page.getByLabel('按标题筛选权限').fill('读书')
  await page.getByLabel('选择 读书 副本', { exact: true }).check()
  await click('允许 Agent 查阅')
  await click('确认允许读取 1 篇')
  await dialog().waitFor({ state: 'hidden' })
  assert.equal((await byPath('读书')).agentAllowed, false)
  assert.equal((await byPath('读书 副本')).agentAllowed, true)
  await library('导入笔记库')
  await page
    .getByLabel('选择笔记文件', { exact: true })
    .setInputFiles({ name: '膳食.md', mimeType: 'text/markdown', buffer: Buffer.from('食谱') })
  await click('开始导入')
  await click('管理本次导入的权限')
  assert.equal(await dialog().locator('.nt-access-list label').count(), 1)
  await page.getByLabel('选择 膳食', { exact: true }).check()
  await click('允许 Agent 查阅')
  await click('确认允许读取 1 篇')
  await title('膳食')
  assert.equal((await byPath('膳食')).agentAllowed, true)
  console.log('✓ 指定单篇和本次导入范围授权，不影响其他私密笔记')
  // Hold a private attachment's response across hash navigation.
  const originalPage = await byPath('读书')
  const anotherPage = await byPath('膳食')
  await page.goto(url + '/#notes/' + originalPage.id)
  await title('读书')
  const pendingUpload = page.waitForRequest(
    (r) => r.url() === url + '/api/notes/assets' && r.method() === 'POST',
  )
  const resume = Promise.withResolvers()
  await page.route(
    '**/api/notes/assets',
    async (route) => {
      const response = await route.fetch()
      await resume.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await page.getByLabel('上传笔记附件').setInputFiles({
    name: '私密摘录.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('仅用于隔离测试'),
  })
  await pendingUpload
  try {
    await page.goto(url + '/#notes/' + anotherPage.id)
    await title('膳食')
  } finally {
    resume.resolve()
  }
  await page.getByText('文件已存入附件库。当前笔记已切换，未插入链接。').first().waitFor()
  await editor().waitFor()
  assert.doesNotMatch(await editor().innerText(), /私密摘录/)
  assert.equal((await byPath('膳食')).markdown, anotherPage.markdown)
  console.log('✓ 跨笔记切换时不向其他笔记插入迟到的附件链接')
  await create('模板/私人复盘')
  await menu('设为私密')
  await page.locator('.nt-docmeta .nt-private').waitFor()
  await enter('# {{title}}\n\n{{date}} {{time}}\n\n当天想法')
  await click('从模板新建', page.locator('.nt-library'))
  await field().fill('回顾/明年怎么做？')
  await page.getByLabel('使用模板').selectOption({ label: '模板/私人复盘' })
  assert.equal(await page.getByLabel('允许 Agent 在明确请求时查阅').isChecked(), false)
  const template = await byPath('模板/私人复盘')
  const editedTemplate = await page.request.post(url + '/api/notes', {
    headers: { 'X-Soul-Stack': 'local' },
    data: {
      op: 'update',
      id: template.id,
      version: template.version,
      markdown: template.markdown + '（第二版）',
    },
  })
  assert.equal(editedTemplate.status(), 200)
  await click('创建笔记')
  await dialog().getByText('模板已变动，请重新选择模板并核对访问设置。').waitFor()
  assert.ok(!(await byPath('回顾/明年怎么做？')))
  await page.getByLabel('使用模板').selectOption({ label: '空白笔记' })
  await page.getByLabel('使用模板').selectOption({ label: '模板/私人复盘' })
  await click('创建笔记')
  await title('明年怎么做？')
  const fromTemplate = await byPath('回顾/明年怎么做？')
  assert.equal(fromTemplate.agentAllowed, false)
  assert.match(
    fromTemplate.markdown,
    /^# 明年怎么做？\n\n\d{4}-\d{2}-\d{2} \d{2}:\d{2}\n\n当天想法（第二版）$/,
  )
  console.log('✓ 私密模板自动填入标题和日期，复制后默认维持私密')
  await page.setViewportSize({ width: 375, height: 730 })
  await fits()
  await click('返回笔记目录')
  await fits()
  await shot('mobile-list')
  await create('移动记录')
  await enter('路上随记\n\n- [ ] 读第二章')
  await fits()
  await shot('mobile-edit')
  await click('预览')
  await fits()
  await click('大纲与双链')
  await button('收起信息栏').waitFor()
  await click('收起信息栏')
  await menu('设为私密')
  await page.locator('.nt-docmeta .nt-private').waitFor()
  await page.setViewportSize({ width: 320, height: 680 })
  await fits()
  await click('返回笔记目录')
  await fits()
  await click('笔记库设置')
  await dialog().getByRole('checkbox').first().uncheck()
  await click('保存设置')
  await dialog().waitFor({ state: 'hidden' })
  assert.equal((await one(pool, 'SELECT "agentEnabled" FROM note_library')).agentEnabled, false)
  console.log('✓ 写入冲突保留两份、移动端编辑和全库访问开关')
  const archive = Object.fromEntries(
    Array.from({ length: 203 }, (_, i) => ['样例专题/' + i + '.md', strToU8('样例专题')]),
  )
  archive['旧文档/跨页查找.md'] = strToU8('第一行\n这里也有样例专题')
  const uploaded = await page.request.post(url + '/api/notes/import', {
    headers: { 'X-Soul-Stack': 'local' },
    multipart: {
      payload: JSON.stringify({ paths: ['批量.zip'] }),
      files: { name: '批量.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync(archive)) },
    },
  })
  assert.equal((await uploaded.json()).imported, 204)
  await page.setViewportSize({ width: 1366, height: 850 })
  await page.reload()
  await local.fill('样例专题')
  await page
    .locator('.nt-total')
    .getByText('204', { exact: true })
    .or(page.locator('.nt-total').filter({ hasText: /^204$/ }))
    .first()
    .waitFor()
  await click('显示更多', page.locator('.nt-library'))
  await page.waitForFunction(() => document.querySelectorAll('.nt-item').length === 200)
  assert.equal(
    new Set(await page.locator('.nt-item').evaluateAll((rows) => rows.map((p) => p.title))).size,
    200,
  )
  await click('文件夹')
  await page.locator('.nt-dir[title="旧文档"]').click()
  await page.waitForFunction(() => document.querySelector('.nt-total')?.textContent === '1')
  assert.equal(await local.inputValue(), '样例专题')
  await local.press('Enter')
  await title('跨页查找')
  assert.ok(page.url().endsWith('/L2'))
  console.log('✓ 204 篇同时命中时可以翻页，切换目录可定位低排名的正文')
  assert.deepEqual(errors, [])
  assert.deepEqual(network, [])
  console.log('✓ 笔记库功能检查完成')
} catch (e) {
  if (page) {
    console.error('页面状态', page.url(), errors, (await page.locator('body').innerText()).slice(-380))
    await shot('failed').catch(() => {})
  }
  throw e
} finally {
  await browser?.close()
  await app.locals.closeAgents()
  server.closeAllConnections()
  await server[Symbol.asyncDispose]()
  await close()
}
