// Uses a disposable PostgreSQL database, a temporary loopback server and a clean Chrome profile.
// The model, model list and notification permissions are stubbed. Weather is cached locally.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { useCachedWeather } from './browser-weather.mjs'

const title = '核对月湾展览片头'
const request = '请新增一条待办，核对月湾展览片头，参考附件中的视频和说明。'
const note = '蓝色背景，明黄色方块向右移动。\n<b>校对版</b> 仅供内部检查。'
const videoName = '片头校对样片.mp4'
const imageName = '定帧.png'
const noteName = '月湾展览片头剪辑的画面与字幕排版校对说明（第二稿）.txt'

// Native browser encoding avoids any host video tools, external assets or persistent test files.
async function fixtures(page) {
  const { video, image } = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 180
    const context = canvas.getContext('2d')
    const stream = canvas.captureStream(15)
    const recorder = new MediaRecorder(stream, { mimeType: 'video/mp4;codecs=avc1.42E01E' })
    const chunks = []
    const stopped = new Promise((resolve, reject) => {
      recorder.ondataavailable = (e) => chunks.push(e.data)
      recorder.onerror = (e) => reject(e.error)
      recorder.onstop = resolve
    })
    recorder.start()
    for (let i = 0; i < 15; i++) {
      context.fillStyle = '#184cb3'
      context.fillRect(0, 0, 320, 180)
      context.fillStyle = '#ffd940'
      context.fillRect(20 + 16 * i, 60, 60, 60)
      await new Promise((resolve) => setTimeout(resolve, 70))
    }
    recorder.stop()
    await stopped
    stream.getTracks().forEach((track) => track.stop())
    const bytes = async (blob) => Array.from(new Uint8Array(await blob.arrayBuffer()))
    return {
      video: await bytes(new Blob(chunks)),
      image: await bytes(await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))),
    }
  })
  const mp4 = Buffer.from(video)
  assert.equal(mp4.toString('ascii', 4, 8), 'ftyp')
  return [
    { name: videoName, mimeType: 'video/mp4', buffer: mp4 },
    { name: imageName, mimeType: 'image/png', buffer: Buffer.from(image) },
    { name: noteName, mimeType: 'text/plain', buffer: Buffer.from(note) },
  ]
}

const model = async ({ text, attachments }) => {
  assert.equal(text, request)
  assert.equal(attachments.length, 3)
  assert.equal(attachments.find((f) => f.path === noteName)?.text, note)
  return {
    summary: '拟将片头校对列为待办。',
    actions: [
      { kind: 'task', op: 'create', targetId: null, dependsOn: null, evidence: text, changes: { title } },
    ],
  }
}

const { pool, close } = await fixture()
let browser, server, page, root
const issues = []
try {
  server = appFor(pool, {
    model,
    listModels: async () => [{ id: 'test-model', label: '测试模型', efforts: ['low'], defaultEffort: 'low' }],
    permissions: async () => ({ status: 'granted' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const state = async () => (await fetch(url + '/api/state')).json()
  const attachmentCount = async () =>
    (await pool.query('SELECT count(*)::int AS n FROM attachments')).rows[0].n
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    viewport: { width: 1366, height: 870 },
    locale: 'zh-CN',
    acceptDownloads: true,
  })
  await useCachedWeather(page)
  page.setDefaultTimeout(6500)
  page.on('pageerror', (err) => issues.push(err.message))
  page.on('console', (message) => {
    if (message.type() === 'error') issues.push(message.text())
  })
  const files = await fixtures(page)
  root = await mkdtemp(join(tmpdir(), 'soulstack-manual-'))
  const folderName = '月湾校对'
  const folder = join(root, folderName)
  const subPath = folderName + '/定稿/清单.txt'
  const otherPath = folderName + '/初稿/清单.txt'
  const omit = folderName + '/不保存.txt'
  for (const path of [subPath, otherPath, omit]) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), '校对资料 ' + path)
  }
  const shot = async (name) => {
    if (process.env.TASK_ATTACHMENT_SHOTS !== '1') return
    await mkdir('.local', { recursive: true })
    const mobile = page.viewportSize().width < 500 ? '-mobile' : ''
    await page.screenshot({ path: '.local/task-' + name + mobile + '.png', animations: 'disabled' })
  }
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const details = page.locator('.task-attachments:visible')
  const draftFiles = page.locator('.attachment-draft')
  const sentFiles = page.locator('.sent-attachments')
  const preview = page.locator('[data-page-surface].attachment-preview')
  const pick = async (container, items) => {
    await container.getByRole('button', { name: '添加附件', exact: true }).click()
    const name = Array.isArray(items) ? /选择文件.*可多选/ : /选择文件夹/
    const [dialog] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name }).click(),
    ])
    assert.equal(dialog.isMultiple(), true)
    await dialog.setFiles(items)
  }
  const openPreview = async (name, container = details) => {
    await container.getByRole('button', { name: '预览 ' + name, exact: true }).click()
    await preview.waitFor()
  }
  const exitPreview = async (container = details) => {
    await page.keyboard.press('Escape')
    await preview.waitFor({ state: 'hidden' })
    await container.waitFor()
    if (container === details) assert.ok(await page.getByLabel(/^(待办)?标题$/).first().inputValue())
  }
  const fits = async (locator) => {
    await locator.scrollIntoViewIfNeeded()
    assert.ok(
      await locator.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return (
          box.left >= -1 &&
          box.right <= innerWidth + 1 &&
          el.scrollWidth <= el.clientWidth + 1 &&
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          [...document.querySelectorAll('[data-page-surface]')].every((d) => d.scrollWidth <= d.clientWidth + 1)
        )
      }),
      '附件区域或弹窗出现横向溢出',
    )
  }
  const play = async (container = details, name = videoName) => {
    await openPreview(name, container)
    const player = preview.locator('video[controls]')
    await player.waitFor()
    await player.evaluate(async (video) => {
      video.muted = true
      await video.play()
    })
    await page.waitForFunction(() => {
      const video = document.querySelector('.attachment-preview video')
      return (
        video &&
        !video.error &&
        video.videoWidth === 320 &&
        video.videoHeight === 180 &&
        video.currentTime > 0.05
      )
    })
    await player.evaluate((video) => video.pause())
    await fits(player)
    const draft = await preview.getByRole('button', { name: '返回编辑' }).isVisible()
    await shot(
      container === sentFiles
        ? 'chat-preview'
        : container === draftFiles
          ? 'chat-draft-preview'
          : draft
            ? 'unsaved-preview'
            : 'preview',
    )
    await exitPreview(container)
  }
  const readNote = async (container = details, name = noteName, body = note) => {
    await openPreview(name, container)
    const pre = preview.locator('pre')
    assert.equal(await pre.textContent(), body)
    assert.equal(await pre.locator('b').count(), 0)
    await fits(preview)
    await exitPreview(container)
  }
  const download = async (file, container = details) => {
    const [saved] = await Promise.all([
      page.waitForEvent('download'),
      container.getByRole('link', { name: '下载 ' + file.name, exact: true }).click(),
    ])
    assert.equal(saved.suggestedFilename(), file.name)
    assert.deepEqual(await readFile(await saved.path()), file.buffer)
  }

  await page.goto(url)
  await pick(page, files)
  await page.getByLabel('对话输入', { exact: true }).fill(request)
  await shot('chat-draft')
  await play(draftFiles)
  await readNote(draftFiles)
  assert.equal(await page.getByLabel('对话输入', { exact: true }).inputValue(), request)
  assert.equal((await state()).conversations.length, 0)
  assert.equal(await attachmentCount(), 0)
  console.log('发送前已核实视频播放和纯文本预览，关闭后保留对话草稿，数据库仍无文件或对话。')
  const response = page.waitForResponse((r) => r.url() === url + '/api/chat')
  await click('发送')
  const turn = await (await response).json()
  assert.equal(turn.status, 'ready', turn.error)
  await page.locator('.proposal.pending').waitFor()
  await shot('chat')
  await play(sentFiles)
  await readNote(sentFiles)
  await download(files[0], sentFiles)
  assert.equal((await state()).records.length, 0)
  await click('批准')
  await page.locator('.proposal.executed').waitFor()
  const approved = await state()
  assert.equal(approved.records.length, 1)
  assert.equal(approved.records[0].title, title)
  const sent = approved.conversations[0].attachments
  const linked = approved.records[0].attachments
  assert.equal(sent.length, 3)
  assert.deepEqual(
    linked.map((f) => f.id),
    sent.map((f) => f.id),
  )
  assert.ok(linked.every((f) => f.proposalId === approved.proposals[0].id))
  const videoId = linked.find((f) => f.path === videoName).id
  const partial = await fetch(url + '/api/attachments/' + videoId + '/preview', {
    headers: { Range: 'bytes=8-71' },
  })
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('content-range'), 'bytes 8-71/' + files[0].buffer.length)
  assert.equal(partial.headers.get('content-type'), 'video/mp4')
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), files[0].buffer.subarray(8, 72))
  console.log('已上传合成视频、图片和说明，待办在批准后创建。MP4 字节数', files[0].buffer.length)

  await click('查看记录')
  await fits(details)
  await shot('demo')
  await play()
  await readNote()
  await openPreview(imageName)
  await page.waitForFunction(() => document.querySelector('.attachment-preview img')?.naturalWidth === 320)
  await exitPreview()
  for (const file of files) await download(file)
  console.log('详情中的视频已播放，图片和文字可预览，三份下载原件均与上传内容一致。')

  // While the editor overlays chat, a drop or paste must have exactly one destination.
  for (const event of ['drop', 'paste']) {
    const name = event + '.txt'
    await details.evaluate(
      (el, { event, name }) => {
        const files = new DataTransfer()
        files.items.add(new File(['月湾校对'], name, { type: 'text/plain' }))
        const options = { bubbles: true, cancelable: true }
        el.dispatchEvent(
          event === 'drop'
            ? new DragEvent(event, { ...options, dataTransfer: files })
            : new ClipboardEvent(event, { ...options, clipboardData: files }),
        )
      },
      { event, name },
    )
    await details.getByRole('button', { name: '移除 ' + name, exact: true }).waitFor()
    assert.equal(await draftFiles.count(), 0)
  }
  await details.getByRole('button', {name:'取消',exact:true}).click()
  await details.getByRole('button', {name:'保存附件'}).waitFor({state:'hidden'})
  assert.equal(await attachmentCount(), 3)
  assert.equal(await draftFiles.count(), 0)
  await page.getByRole('link', { name: '待办', exact: true }).click()
  await click('无计划')
  const row = page.locator('.task-link').filter({ hasText: title })
  await row.waitFor()
  await page.reload()
  await page.setViewportSize({ width: 375, height: 812 })
  await click('无计划')
  await row.click()
  await fits(details)
  await shot('demo')
  await play()
  await readNote()
  await download(files[0])
  await page.goto(url + '/#tasks/' + approved.records[0].id)
  await page.reload()
  await openPreview(videoName)
  await download(files[0], preview)
  await exitPreview()
  console.log('刷新后可从待办列表或待办直达链接再次打开附件。375 像素窄屏、预览返回和视频下载均通过。')

  const manualTitle = '复核展览手册'
  const manualFiles = [
    { ...files[0], name: '补充样片.mp4' },
    { ...files[2], name: '补充标注.txt' },
  ]
  const editor = page.locator('form.editor')
  const button = (name) => details.getByRole('button', { name, exact: true })
  const remove = (path) => button('移除 ' + path).click()
  const removeFolder = () => button('移除文件夹 ' + folderName).click()
  const expandFolder = async () => {
    const summary = details.locator('summary').filter({ hasText: folderName })
    await summary.waitFor()
    if (!(await summary.evaluate((el) => el.closest('details').open))) await summary.click()
  }
  const closeEditor = async (name) => {
    await editor.getByRole('button', { name, exact: true }).click()
    await editor.waitFor({ state: 'detached' })
  }
  const paths = async (taskName) => {
    const row = (await state()).records.find((r) => r.title === taskName)
    assert.ok(row)
    return (row.attachments || []).map((f) => f.path).sort()
  }
  const addFilesAndFolder = async (batch) => {
    await pick(details, batch)
    for (const file of batch) await button('移除 ' + file.name).waitFor()
    await pick(details, folder)
    await expandFolder()
    await remove(omit)
    await button('移除 ' + omit).waitFor({ state: 'detached' })
    await button('移除 ' + subPath).waitFor()
    await button('移除 ' + otherPath).waitFor()
  }

  // An abandoned edit cannot commit a new file or remove a previous link.
  await page.setViewportSize({ width: 1366, height: 870 })
  await remove(videoName)
  await button('撤销移除').click()
  await button('预览 ' + videoName).waitFor()
  await remove(videoName)
  await addFilesAndFolder(manualFiles)
  await play(details, manualFiles[0].name)
  await readNote(details, manualFiles[1].name)
  assert.equal(await attachmentCount(), 3)
  await removeFolder()
  await button('移除文件夹 ' + folderName).waitFor({ state: 'detached' })
  await button('取消').click()
  await button('保存附件').waitFor({state:'hidden'})
  assert.deepEqual((await state()).records, approved.records)
  assert.equal(await attachmentCount(), 3)
  await remove(videoName)
  await remove(noteName)
  await addFilesAndFolder(manualFiles)
  await shot('edit-files')
  await button('保存附件').click()
  await button('保存附件').waitFor({state:'hidden'})
  assert.deepEqual(
    await paths(title),
    [imageName, subPath, otherPath, ...manualFiles.map((f) => f.name)].sort(),
  )
  await page.reload()
  await expandFolder()
  await readNote(details, subPath, '校对资料 ' + subPath)
  await play(details, manualFiles[0].name)
  await download(manualFiles[0])
  console.log('已有待办新增多份附件和文件夹、移除单个文件或整个文件夹、取消回滚和刷新回读均通过。')

  // New tasks should also be atomic with their attachments, including nested duplicate basenames.
  await page.goto(url + '/#tasks')
  const begin = async () => {
    await click('新建待办')
    await editor.getByLabel('标题', { exact: true }).fill(manualTitle)
  }
  const countBefore = await attachmentCount()
  await begin()
  await button('添加附件').click()
  await editor.locator('.attach-popover').waitFor()
  await page.keyboard.press('Escape')
  await editor.locator('.attach-popover').waitFor({ state: 'hidden' })
  await editor.waitFor()
  await pick(details, files)
  await button('移除 ' + videoName).waitFor()
  await closeEditor('取消')
  assert.equal((await state()).records.length, 1)
  assert.equal(await attachmentCount(), countBefore)
  await begin()
  await addFilesAndFolder(files)
  await play()
  await readNote()
  await readNote(details, subPath, '校对资料 ' + subPath)
  assert.equal(await attachmentCount(), countBefore)
  assert.equal(await editor.getByLabel('标题', { exact: true }).inputValue(), manualTitle)
  await fits(details)
  await shot('create-files')
  await closeEditor('保存')
  assert.deepEqual(await paths(manualTitle), [...files.map((f) => f.name), subPath, otherPath].sort())
  await page.reload()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.locator('.task-link').filter({ hasText: manualTitle }).click()
  await fits(details)
  const materials = page.locator('.task-materials:visible')
  const linkTitle = '月湾展览手册设计稿'
  const linkUrl = 'https://example.org/design/' + 'v'.repeat(80)
  const linkNote = '用于对照定稿和初稿的页码'
  const link = materials.locator('.attachment-list').getByRole('link').filter({ hasText: linkTitle })
  const expectMaterials = async (count) => {
    await materials.getByRole('heading', { name: /附件与链接/ }).waitFor()
    assert.equal(await materials.count(), 1)
    assert.equal(await page.getByRole('heading', { name: /待办附件|参考链接与资料/ }).count(), 0)
    await materials.locator('.count').filter({ hasText: new RegExp('^' + count + '$') }).waitFor()
    await materials.getByRole('button', { name: '添加附件', exact: true }).waitFor()
    await fits(materials)
  }
  await expectMaterials(5)
  await materials.getByRole('button', { name: '添加链接', exact: true }).click()
  await materials.getByLabel('链接名称', { exact: true }).fill(linkTitle)
  await materials.getByLabel('链接地址', { exact: true }).fill(linkUrl)
  await materials.getByLabel('链接备注', { exact: true }).fill(linkNote)
  await fits(materials)
  await materials.getByRole('button', { name: '保存链接', exact: true }).click()
  await link.waitFor()
  await expectMaterials(6)
  await page.reload()
  await expectMaterials(6)
  assert.equal(await link.getAttribute('href'), linkUrl)
  assert.ok((await link.innerText()).includes(linkNote))
  await shot('saved-files')
  await play()
  await expandFolder()
  await readNote(details, otherPath, '校对资料 ' + otherPath)
  await removeFolder()
  await button('保存附件').click()
  await button('保存附件').waitFor({state:'hidden'})
  await expectMaterials(4)
  assert.equal(await link.getAttribute('href'), linkUrl)
  await materials.getByRole('button', { name: '删除链接 ' + linkTitle, exact: true }).click()
  await link.waitFor({ state: 'detached' })
  await expectMaterials(3)
  assert.equal((await pool.query('SELECT id FROM task_links WHERE url=$1', [linkUrl])).rowCount, 0)
  assert.deepEqual(await paths(manualTitle), files.map((f) => f.name).sort())
  assert.ok((await paths(title)).includes(subPath))
  console.log('新建待办取消未写入，重新保存后可预览同名的不同子目录文件，移除目录不会影响其他待办。')
  console.log('375 像素下附件与链接共用一张卡片，合计数量、添加、刷新、移除互不影响。')

  await page.goto(url + '/#chat')
  await page.reload()
  await fits(sentFiles)
  await play(sentFiles)
  await readNote(sentFiles)
  await download(files[0], sentFiles)
  await download(files[2], sentFiles)
  const final = await state()
  assert.equal(final.conversations.length, 1)
  assert.deepEqual(final.conversations[0].attachments, sent)
  assert.deepEqual(issues, [])
  console.log('解除待办关联后，原对话中的视频和文本仍可预览和下载，未多出对话。')
} catch (error) {
  console.error(
    issues,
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
