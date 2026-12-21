// Browser regression for project files. No real model, desktop notifications or personal database.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'

const projectTitle = '月湾纸船展'
const taskTitle = '复核码头导览说明'
const brief = '布展说明.txt'
const projectNote = '纸船展使用蓝色展架。'
const taskNote = '只需对照东码头的箭头方向。'
const folder = '展场资料'
const files = {
  [folder + '/东码头/导览.txt']: '东码头从一号门进入。',
  [folder + '/西码头/导览.txt']: '西码头从三号门进入。',
}
const omit = folder + '/草稿.txt'
const txt = (name, body) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) })
const { pool, close } = await fixture()
let root, server, browser, page
const errors = []
try {
  root = await mkdtemp(join(tmpdir(), 'soulstack-project-files-'))
  for (const [path, body] of Object.entries({ ...files, [omit]: '不上传这份草稿。' })) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), body)
  }
  server = appFor(pool, {
    model: async () => {
      throw new Error('手动附件不应请求模型')
    },
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [{ id: 'fixture', label: '测试模型', efforts: ['low'], defaultEffort: 'low' }],
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const state = async () => (await fetch(url + '/api/state')).json()
  const record = async (kind) => (await state()).records.find((r) => r.kind === kind)
  const count = async () => (await pool.query('SELECT count(*)::int AS n FROM attachments')).rows[0].n
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 1366, height: 900 },
    acceptDownloads: true,
  })
  page.setDefaultTimeout(7000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  const editor = page.locator('form.editor')
  const formFiles = editor.locator('.project-attachments')
  const taskFiles = editor.locator('.task-attachments')
  const section = page.locator('.project-attachments.inline-files')
  const preview = page.locator('[data-page-surface].attachment-preview')
  const btn = (scope, name) => scope.getByRole('button', { name, exact: true })
  const click = (scope, name) => btn(scope, name).click()
  const finish = async (name) => {
    await click(editor, name)
    await editor.waitFor({ state: 'detached' })
  }
  const choose = async (scope, items) => {
    await click(scope, '添加附件')
    const name = Array.isArray(items) ? /选择文件.*可多选/ : /选择文件夹/
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name }).click(),
    ])
    assert.ok(chooser.isMultiple())
    await chooser.setFiles(items)
  }
  const transfer = async (scope, type, path, body) => {
    await scope.evaluate(
      (el, { type, path, body }) => {
        const data = new DataTransfer()
        data.items.add(new File([body], path, { type: 'text/plain' }))
        const opts = { bubbles: true, cancelable: true }
        if (type === 'drop') {
          el.dispatchEvent(new DragEvent('dragover', { ...opts, dataTransfer: data }))
          el.dispatchEvent(new DragEvent('drop', { ...opts, dataTransfer: data }))
        } else {
          el.dispatchEvent(new ClipboardEvent('paste', { ...opts, clipboardData: data }))
        }
      },
      { type, path, body },
    )
    await btn(scope, '预览 ' + path).waitFor()
  }
  const expand = async (scope) => {
    const summary = scope.locator('summary').filter({ hasText: folder })
    await summary.waitFor()
    if (!(await summary.evaluate((el) => el.closest('details').open))) await summary.click()
  }
  const inspect = async (scope, path, body) => {
    await click(scope, '预览 ' + path)
    if (body === undefined)
      await page.waitForFunction(
        () => document.querySelector('.attachment-preview img')?.naturalWidth === 240,
      )
    else assert.equal(await preview.locator('pre').textContent(), body)
    await page.keyboard.press('Escape')
    await preview.waitFor({ state: 'hidden' })
    await scope.waitFor()
  }
  const download = async (scope, path, bytes) => {
    const link = scope.getByRole('link', { name: '下载 ' + path, exact: true })
    const [file] = await Promise.all([page.waitForEvent('download'), link.click()])
    assert.equal(file.suggestedFilename(), path.split('/').at(-1))
    assert.deepEqual(await readFile(await file.path()), bytes)
  }
  const capture = async (name) => {
    await section.scrollIntoViewIfNeeded()
    assert.ok(
      await section.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return (
          box.left >= -1 &&
          box.right <= innerWidth + 1 &&
          el.scrollWidth <= el.clientWidth + 1 &&
          document.documentElement.scrollWidth <= innerWidth + 1
        )
      }),
      '项目附件区域横向溢出',
    )
    await mkdir('.local', { recursive: true })
    await page.screenshot({ path: '.local/project-' + name + '.png', animations: 'disabled' })
  }

  const cover = {
    name: '展架色样.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 240
        canvas.height = 90
        const ctx = canvas.getContext('2d')
        ;['#1062be', '#71cfef', '#ffdc74'].forEach((color, i) => {
          ctx.fillStyle = color
          ctx.fillRect(i * 80, 0, 80, 90)
        })
        return canvas.toDataURL().split(',')[1]
      }),
      'base64',
    ),
  }
  await page.goto(url + '/#projects')
  const start = async () => {
    await click(page.locator('.page-heading'), '新建项目')
    await editor.getByLabel('项目名称').fill(projectTitle)
    await editor.getByLabel('目标').fill('核对两处码头的纸船展导览与展架色样')
    await choose(formFiles, [txt(brief, projectNote), cover])
    await btn(formFiles, '预览 ' + brief).waitFor()
  }
  await start()
  await inspect(formFiles, brief, projectNote)
  await inspect(formFiles, cover.name)
  await finish('取消')
  assert.equal((await state()).records.length, 0)
  assert.equal(await count(), 0)
  await start()
  await finish('保存')
  const project = await record('project')
  assert.equal(project.attachments.length, 2)
  await page.goto(url + '/#project/' + project.id)
  await page.reload()
  await inspect(section, brief, projectNote)
  await download(section, cover.name, cover.buffer)
  console.log('新建项目支持多选、预览和取消，保存后可回读和下载原件。')

  for (const event of ['drop', 'paste']) {
    const name = event + '.txt'
    await transfer(section, event, name, '项目临时校对')
    await inspect(section, name, '项目临时校对')
  }
  await click(section, '取消')
  assert.equal(await count(), 2)
  await click(section, '移除 ' + brief)
  await click(section, '撤销移除')
  await btn(section, '预览 ' + brief).waitFor()
  await choose(section, [txt('布展流程.txt', '先设置入口。'), txt('时间表.txt', '午后核对说明。')])
  await inspect(section, '时间表.txt', '午后核对说明。')
  await choose(section, join(root, folder))
  await expand(section)
  await click(section, '移除 ' + omit)
  await click(section, '取消')
  assert.deepEqual(await record('project'), project)
  assert.equal(await count(), 2)

  await choose(section, join(root, folder))
  await expand(section)
  await click(section, '移除 ' + omit)
  const [east, west] = Object.keys(files)
  await inspect(section, east, files[east])
  await click(section, '保存附件')
  await btn(section, '保存附件').waitFor({ state: 'hidden' })
  await page.reload()
  await expand(section)
  await inspect(section, west, files[west])
  await download(section, east, Buffer.from(files[east]))
  assert.deepEqual(
    (await record('project')).attachments.map((a) => a.path).sort(),
    [brief, cover.name, east, west].sort(),
  )
  console.log('项目页添加目录、移除单个草稿、撤销移除和取消通过，同名子目录文件内容可区分。')

  const input = page.getByLabel('快速添加待办', { exact: true })
  await input.fill(taskTitle)
  await input.press('Enter')
  const taskRow = page.locator('.task-link').filter({ hasText: taskTitle })
  await taskRow.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '编辑待办' }).click()
  await choose(taskFiles, [txt(brief, taskNote)])
  await btn(taskFiles, '预览 ' + brief).waitFor()
  const taskOnly = '待办独有备注.txt'
  await transfer(taskFiles, 'paste', taskOnly, '只给关联待办。')
  await inspect(taskFiles, taskOnly, '只给关联待办。')
  // Check the actual DOM of the inert project area, which is hidden from accessibility queries.
  assert.equal(await section.locator('[aria-label="预览 ' + taskOnly + '"]').count(), 0)
  await finish('保存')
  assert.equal(await btn(section, '保存附件').count(), 0)
  assert.equal(await btn(section, '预览 ' + taskOnly).count(), 0)
  const task = await record('task')
  assert.equal(task.projectId, project.id)
  assert.equal(task.attachments.length, 2)
  assert.notEqual(
    task.attachments.find((a) => a.path === brief).id,
    project.attachments.find((a) => a.path === brief).id,
  )
  console.log('项目支持拖入和粘贴。打开关联待办后，粘贴文件仅进入待办草稿。')
  await page.reload()
  await taskRow.waitFor()
  await inspect(section, brief, projectNote)
  await click(page, '编辑项目')
  const added = txt('展厅补充说明.txt', '保留两条备用路线。')
  await choose(formFiles, [added])
  await inspect(formFiles, added.name, added.buffer.toString())
  await finish('保存')
  await page.reload()
  await download(section, added.name, added.buffer)
  await capture('files')
  await page.setViewportSize({ width: 375, height: 812 })
  await capture('mobile')
  await expand(section)
  await inspect(section, east, files[east])
  await click(section, '移除文件夹 ' + folder)
  await click(section, '移除 ' + brief)
  await click(section, '保存附件')
  await btn(section, '保存附件').waitFor({ state: 'hidden' })
  await page.reload()
  await taskRow.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '编辑待办' }).click()
  await inspect(taskFiles, brief, taskNote)
  await inspect(taskFiles, taskOnly, '只给关联待办。')
  await download(taskFiles, brief, Buffer.from(taskNote))
  await finish('取消')
  assert.deepEqual(await record('task'), task)
  assert.deepEqual(
    (await record('project')).attachments.map((a) => a.path).sort(),
    [cover.name, added.name].sort(),
  )
  assert.equal((await state()).conversations.length, 0)
  assert.deepEqual(errors, [])
  console.log('项目编辑弹窗和 375px 窄屏通过。项目移除同名附件和整个目录，关联待办仍可预览下载自己的原件。')
} catch (error) {
  console.error(
    errors,
    await page
      ?.locator('body')
      .innerText({ timeout: 1000 })
      .catch(() => ''),
  )
  throw error
} finally {
  try {
    await browser?.close()
  } finally {
    server?.close()
    await Promise.all([close(), root && rm(root, { recursive: true, force: true })])
  }
}
