import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { useCachedWeather } from './browser-weather.mjs'
import { appFor } from '../server/app.mjs'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const live = process.env.LIVE_CODEX === '1'
const root = await mkdtemp(join(tmpdir(), 'soulstack-browser-'))
const folder = join(root, '月湾展览')
const { pool, close } = await fixture()
const inputText = '请将附件中明确决定的事项提为一条待办，忽略讨论内容。'
const model = async ({ text, attachments }) => {
  if (text === inputText) {
    assert.ok(
      attachments.some((a) => a.path === '月湾展览/定稿/安排.txt' && a.text?.includes('折一只蓝纸船')),
    )
    assert.ok(attachments.some((a) => a.mode === 'file'))
    return {
      summary: '根据定稿，建议新增一条待办。',
      actions: [
        {
          kind: 'task',
          op: 'create',
          targetId: null,
          dependsOn: null,
          evidence: text,
          changes: { title: '折一只蓝纸船' },
        },
      ],
    }
  }
  return { summary: '收到资料。', actions: [] }
}
const server = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  model: live ? undefined : model,
}).listen(0, '127.0.0.1')
await once(server, 'listening')
let browser, page
try {
  await mkdir('.local', { recursive: true })
  for (const [sub, content] of [
    ['定稿', '已决定：折一只蓝纸船。'],
    ['讨论', '还在讨论是否要挂红灯笼，尚未决定。'],
  ]) {
    await mkdir(join(folder, sub), { recursive: true })
    await writeFile(join(folder, sub, '安排.txt'), content)
  }
  await writeFile(join(folder, '移除我.md'), '无需上传')
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: { width: 1366, height: 870 }, locale: 'zh-CN' })
  await useCachedWeather(page)
  const issues = []
  page.on('pageerror', (e) => issues.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') issues.push(m.text())
  })
  page.setDefaultTimeout(5500)
  const url = 'http://127.0.0.1:' + server.address().port
  const state = () => fetch(url + '/api/state').then((r) => r.json())
  const shot = (name) => page.screenshot({ path: '.local/att-' + name + '.png', animations: 'disabled' })
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const input = page.getByLabel('对话输入', { exact: true })
  const pick = async (name, items) => {
    await click('添加附件')
    const chosen = page.waitForEvent('filechooser')
    await page.getByRole('button', { name }).click()
    const dlg = await chosen
    assert.equal(dlg.isMultiple(), true)
    await dlg.setFiles(items)
  }
  const send = async () => {
    const r = page.waitForResponse((r) => r.url() === url + '/api/chat', { timeout: 150000 })
    await click('发送')
    const turn = await (await r).json()
    assert.equal(turn.status, 'ready', turn.error)
    await page.locator('.attachment-draft').waitFor({ state: 'detached' })
    return turn
  }
  const workspace = page.waitForResponse((r) => r.url() === url + '/api/state' && r.ok())
  await page.goto(url)
  await workspace
  await click('添加附件')
  await shot('menu')
  await page.keyboard.press('Escape')
  const other = [
    { name: '一段说明.md', mimeType: 'text/markdown', buffer: Buffer.from('月湾展览备忘，请以定稿为准。') },
    { name: '参考文件.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 1, 255, 14]) },
  ]
  await pick(/选择文件.*可多选/, other)
  await pick('选择文件夹', folder)
  await page.locator('.attachment-folder summary').click()
  await click('移除 月湾展览/移除我.md')
  await input.fill(inputText)
  await shot('draft')
  const turn = await send()
  console.log(live ? '真实 CLI' : '模拟提案', turn.summary)
  await page.locator('.proposal.pending').waitFor()
  const before = await state()
  assert.equal(before.records.length, 0)
  assert.equal(before.conversations[0].attachments.length, 4)
  assert.equal(before.proposals.length, 1)
  assert.match(before.proposals[0].changes.title, /纸船/)
  await click('批准')
  await page.locator('.proposal.executed').waitFor()
  await page.reload()
  await page.locator('.attachment-folder summary').click()
  await shot('history')
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: '下载 参考文件.bin' }).click()
  const saved = await download
  assert.equal(saved.suggestedFilename(), '参考文件.bin')
  assert.deepEqual(await readFile(await saved.path()), other[1].buffer)
  await page.setViewportSize({ width: 375, height: 826 })
  await pick('选择文件夹', folder)
  await shot('mobile')
  await click('移除文件夹 月湾展览')
  await page.locator('.attachment-draft').waitFor({ state: 'detached' })
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['试验文件'], '拖入文件.txt', { type: 'text/plain' }))
    window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  })
  await page.getByText('拖入文件.txt', { exact: true }).waitFor()
  await input.evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File(['补充'], '粘贴文件.txt', { type: 'text/plain' }))
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
  })
  await page.getByText('粘贴文件.txt', { exact: true }).waitFor()
  // Chrome's native directory drop provides filesystem entries, unlike a synthetic FileList.
  const another = join(root, '舞台策划')
  await mkdir(another)
  await writeFile(join(another, '安排.txt'), '舞台安排')
  const extra = join(root, '内容索引.txt')
  await writeFile(extra, '索引')
  const cdp = await page.context().newCDPSession(page)
  const point = await input.boundingBox()
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await cdp.send('Input.dispatchDragEvent', {
      type,
      x: point.x + 10,
      y: point.y + 10,
      data: { items: [], files: [folder, another, extra], dragOperationsMask: 1 },
    })
  }
  await cdp.detach()
  await page.getByRole('button', { name: '移除文件夹 舞台策划' }).waitFor()
  await page.locator('.attachment-draft summary').filter({ hasText: '月湾展览' }).click()
  await page.getByRole('button', { name: '移除 月湾展览/定稿/安排.txt' }).waitFor()
  await page.getByText('内容索引.txt', { exact: true }).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  if (!live) {
    await send()
    const data = await state()
    const batch = data.conversations.at(-1).attachments
    assert.equal(batch.length, 7)
    assert.ok(batch.some((f) => f.path === '舞台策划/安排.txt'))
    assert.ok(batch.some((f) => f.path === '月湾展览/定稿/安排.txt'))
    assert.equal(data.proposals.length, 1)
  }
  assert.deepEqual(issues, [])
  console.log('Chrome 验证通过：多选、选择目录、移除、发送、审批、刷新、下载、拖放、粘贴与窄屏')
} catch (e) {
  if (page) {
    console.log(
      await page
        .locator('body')
        .innerText()
        .catch(() => ''),
    )
    await shotError()
  }
  async function shotError() {
    await page.screenshot({ path: '.local/att-error.png' }).catch(() => {})
  }
  throw e
} finally {
  await browser?.close()
  server.close()
  await close()
  await rm(root, { recursive: true, force: true })
}
