// Disposable PostgreSQL + actual Chrome UI. Only synthetic inputs reach the test model.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'

const title = '海风纸艺展'
const goal = '完成东岸展台布置'
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
const brief = file('布展简报.txt', '使用青色卡纸搭建帆船展台。')
const plan = file('展台清单.txt', '东岸展台需要两块定位板。')
const draft = file('讨论稿.txt', '待定事项，先不关联到项目。')
const cancelled = file('备选位置.txt', '备选位置为北岸。')
const turns = [
  { text: '创建海风纸艺展项目，把这份简报放进项目附件。', files: [brief], index: 0, changes: { title } },
  {
    text: '把海风纸艺展的目标改为完成东岸展台布置，附件只关联展台清单。',
    files: [draft, plan],
    index: 1,
    changes: { goal },
  },
  {
    text: '把海风纸艺展的目标改为布置北岸展台，关联这份备选位置。',
    files: [cancelled],
    index: 0,
    changes: { goal: '布置北岸展台' },
  },
]
async function model({ text, records, attachments }) {
  const turn = turns.find((t) => t.text === text)
  assert.ok(turn)
  assert.deepEqual(
    attachments.map((a) => [a.path, a.text]),
    turn.files.map((f) => [f.name, f.buffer.toString()]),
  )
  const update = turn !== turns[0]
  const target = records.find((r) => r.kind === 'project' && r.title === title)
  if (update) assert.ok(target && !target.attachments)
  return {
    summary: '拟将选中的资料关联到项目。',
    actions: [
      {
        op: update ? 'update' : 'create',
        kind: 'project',
        targetId: update ? target.id : null,
        dependsOn: null,
        evidence: text,
        changes: turn.changes,
        attachmentIndexes: [turn.index],
      },
    ],
  }
}

const { pool, close } = await fixture()
let server, browser, page
const errors = []
try {
  server = appFor(pool, {
    model,
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [{ id: 'fixture', label: '测试模型', efforts: ['low'], defaultEffort: 'low' }],
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const state = async () => (await fetch(url + '/api/state')).json()
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    viewport: { width: 1320, height: 890 },
    locale: 'zh-CN',
    acceptDownloads: true,
  })
  page.setDefaultTimeout(7000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  const section = page.locator('.project-attachments')
  const click = (scope, name) => scope.getByRole('button', { name, exact: true }).click()
  const verifyOriginal = async (scope, item) => {
    await click(scope, '预览 ' + item.name)
    const preview = page.locator('[data-page-surface].attachment-preview')
    assert.equal(await preview.locator('pre').textContent(), item.buffer.toString())
    await page.keyboard.press('Escape')
    await preview.waitFor({ state: 'hidden' })
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      scope.getByRole('link', { name: '下载 ' + item.name, exact: true }).click(),
    ])
    assert.equal(download.suggestedFilename(), item.name)
    assert.deepEqual(await readFile(await download.path()), item.buffer)
  }

  const originalIds = []
  for (const [i, turn] of turns.entries()) {
    await page.goto(url + '/#chat')
    const before = await state()
    await click(page, '添加附件')
    const [picker] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: /选择文件.*可多选/ }).click(),
    ])
    await picker.setFiles(turn.files)
    await page.getByLabel('对话输入', { exact: true }).fill(turn.text)
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === url + '/api/chat'),
      click(page, '发送'),
    ])
    const conversation = await response.json()
    assert.equal(conversation.status, 'ready', conversation.error)
    const pending = await state()
    assert.deepEqual(pending.records, before.records)
    assert.deepEqual(pending.receipts, before.receipts)
    const proposal = pending.proposals.find((p) => p.conversationId === conversation.id)
    assert.equal(proposal.status, 'pending')
    assert.equal(proposal.targetId, before.records[0]?.id ?? null)
    const original = pending.conversations.find((c) => c.id === conversation.id).attachments[turn.index]
    assert.deepEqual(proposal.guards.attachmentIds, [original.id])
    const card = page.locator('.proposal#p-' + proposal.id)
    await card.getByText('关联附件', { exact: true }).waitFor()
    assert.deepEqual(await card.locator('.proposal-files > div').allTextContents(), [original.path])

    if (i === 2) {
      await click(card, '拒绝')
      await page.locator('.proposal.rejected').waitFor()
      assert.deepEqual((await state()).records, before.records)
      console.log('拒绝项目修改后，目标和原有附件均保持不变。')
      break
    }
    await click(card, '批准')
    await click(card, '查看记录')
    await section.waitFor()
    const data = await state()
    assert.equal(data.records.length, 1)
    const [project] = data.records
    assert.equal(page.url(), url + '/#project/' + project.id)
    assert.equal(project.kind, 'project')
    assert.equal(project.title, title)
    if (i) assert.equal(project.goal, goal)
    originalIds.push(original.id)
    assert.deepEqual(
      project.attachments.map((a) => a.id),
      originalIds,
    )
    assert.equal(project.attachments.at(-1).proposalId, proposal.id)
    await verifyOriginal(section, turn.files[turn.index])
    console.log(i ? '修改项目时仅关联选中的新文件，保留原件。' : '批准后跳转到新项目，附件可预览、下载。')
  }

  const approved = await state()
  const [project] = approved.records
  await page.goto(url + '/#project/' + project.id)
  await page.reload()
  await click(section, '移除 ' + brief.name)
  await click(section, '保存附件')
  await section.getByRole('button', { name: '保存附件' }).waitFor({ state: 'hidden' })
  await page.reload()
  await verifyOriginal(section, plan)
  const after = await state()
  assert.deepEqual(
    after.records[0].attachments.map((a) => a.id),
    [originalIds[1]],
  )
  assert.deepEqual(after.conversations, approved.conversations)

  await page.goto(url + '/#history')
  await page.locator('.history-row .record').filter({ hasText: '新建项目' }).click()
  const receipt = page.locator('main.page-receipt')
  await receipt.waitFor()
  assert.equal(await receipt.locator('.proposal-files').textContent(), brief.name)
  await page.keyboard.press('Escape')
  await receipt.waitFor({ state: 'hidden' })
  console.log('原审批回执仍显示当时关联的附件。')

  await page.goto(url + '/#chat')
  await page.reload()
  await verifyOriginal(page.locator('.sent-attachments').first(), brief)
  await verifyOriginal(page.locator('.sent-attachments').nth(1), draft)
  assert.deepEqual(errors, [])
  console.log('项目解除关联不影响原对话预览或下载，刷新后也一样。')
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
    await close()
  }
}
