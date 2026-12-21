// Run against an ephemeral database and a deterministic model. No real tools or worker.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'
import { mutate } from '../server/store.mjs'
import { tx } from '../server/db.mjs'
import { approvalIds } from '../shared/approval-policy.mjs'

const { pool, close } = await fixture()
let browser, app, server
try {
  const { record } = await tx(pool, (db) =>
    mutate(db, {
      op: 'create',
      kind: 'task',
      changes: { title: '核对图纸' },
    }),
  )
  app = appFor(pool, {
    listModels: async () => [],
    model: async ({ text }) => ({
      summary: '更新核对图纸的优先级并新建项目。',
      actions: [
        { kind: 'task', op: 'update', targetId: record.id, changes: { priority: 'high' }, evidence: text },
        { kind: 'project', op: 'create', changes: { title: '春季展览' }, evidence: text },
      ],
    }),
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const state = () => fetch(url + '/api/state').then((res) => res.json())
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, locale: 'zh-CN' })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: '审批设置' })
  const open = () => button('审批设置').click()
  const closeDialog = () => dialog.waitFor({ state: 'hidden' })
  const checkbox = (name) => dialog.getByRole('checkbox', { name, exact: true })
  await page.goto(url + '/#chat')
  await open()
  assert.equal(await button('全部手动').getAttribute('aria-pressed'), 'true')
  await checkbox('待办 · 更新').check()
  assert.equal(await checkbox('待办').evaluate((el) => el.indeterminate), true)
  await button('保存设置').click()
  assert.deepEqual((await state()).approvalSettings.enabled, [])
  await button('确认开启').click()
  await closeDialog()
  assert.deepEqual((await state()).approvalSettings.enabled, ['task.update'])
  await page.goto(url + '/#today')
  await page.reload()
  const input = page.getByLabel('对话输入')
  await input.fill('把核对图纸的优先级提高，并新建项目春季展览')
  await input.press('Enter')
  await page.getByText('已自动执行 1 项 · 另有 1 项待审批').waitFor()
  await page.getByText('自动批准 · 已执行').waitFor()
  const mixed = await state()
  assert.equal(mixed.records.find((r) => r.id === record.id).priority, 'high')
  assert.equal(mixed.proposals.find((p) => p.kind === 'project').status, 'pending')
  assert.equal(mixed.receipts.find((r) => r.proposalId)?.automatic, true)
  await page.goto(url + '/#chat/pending')
  await page.setViewportSize({ width: 320, height: 700 })
  await open()
  await button('全部自动').click()
  await button('保存设置').click()
  assert.ok(await dialog.getByText(/删除文件/).isVisible())
  await button('确认开启').click()
  await closeDialog()
  const all = await state()
  assert.deepEqual(all.approvalSettings.enabled, approvalIds)
  assert.equal(all.proposals.find((p) => p.kind === 'project').status, 'pending')
  await open()
  await button('全部手动').click()
  await button('保存设置').click()
  await closeDialog()
  assert.deepEqual((await state()).approvalSettings.enabled, [])
  assert.deepEqual(errors, [])
  console.log('审批设置联调通过，首页自动执行、跨模块手动审批、历史提案、全选与撤权均符合预期。')
} finally {
  await browser?.close()
  await app?.locals.closeAgents()
  await server?.[Symbol.asyncDispose]()
  await close()
}
