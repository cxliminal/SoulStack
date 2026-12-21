// Exercise the chat and approvals with an ephemeral database and deterministic model replies.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
let browser, app, server
try {
  const text = '新建健身项目，归类到生活/健康，安排 24 项待办和 4 个里程碑。'
  const reason = '无法核对训练日期，请补充日期。'
  const invalid = '再加一条跑步提醒。'
  const valid = '新建两个项目，跑步和阅读。'
  const partial = '新建项目游泳，添加一条训练提醒。'
  const newPlan = '新建一个项目归类到生活/健康并安排待办，从今天算第一天'
  const planLines = Array.from({ length: 13 }, (_, i) => 'Day ' + (i + 1) + ' 校对第 ' + (i + 1) + ' 页')
  let categoryId
  app = appFor(pool, {
    listModels: async () => [],
    permissions: async () => ({ status: 'granted' }),
    model: async (input) => {
      const action = (kind, changes) => ({
        kind,
        op: 'create',
        changes,
        evidence: input.text,
        targetId: null,
        dependsOn: kind === 'project' ? null : 0,
      })
      if (input.text.startsWith(newPlan)) {
        const lines = input.text.split('\n').slice(1)
        const first = lines[0] === planLines[0]
        return {
          summary: '整理校对计划',
          actions: [
            ...(first ? [{ ...action('project', { title: '校对计划' }), evidence: newPlan }] : []),
            ...lines.map((line) => ({
              ...action('task', { title: line }),
              evidence: line,
              dependsOn: first ? 0 : null,
            })),
          ],
        }
      }
      if (input.text === invalid)
        return { summary: '', actions: [], proposalIssues: [{ index: 1, reason }], proposalBatchCount: 1 }
      if (input.text === valid)
        return {
          summary: '请核对新项目。',
          actions: ['跑步', '阅读'].map((title) => action('project', { title })),
          proposalBatchCount: 2,
          proposalIssues: [],
        }
      if (input.text === partial)
        return {
          summary: '请查看游泳安排。',
          actions: [action('project', { title: '游泳' })],
          proposalIssues: [{ index: 2, reason }],
        }
      assert.equal(input.text, text)
      return {
        summary: '请核对健身安排。',
        actions: [
          action('project', { title: '健身', categoryId }),
          ...Array.from({ length: 24 }, (_, i) => action('task', { title: '训练 ' + (i + 1) })),
          ...Array.from({ length: 4 }, (_, i) => action('milestone', { title: '复盘 ' + (i + 1) })),
        ],
        proposalBatchCount: 2,
        proposalIssues: [
          { index: 10, batch: 2, reason },
          { index: null, batch: 2, reason: '部分操作没有返回完整的内容。' },
        ],
      }
    },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  async function category(name, parentId) {
    const response = await fetch(url + '/api/project-categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify({ op: 'create', name, parentId }),
    })
    assert.equal(response.status, 200)
    return (await response.json()).record.id
  }
  categoryId = await category('健康', await category('生活'))
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, locale: 'zh-CN' })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url + '/#chat')
  const field = page.getByLabel('对话输入')
  async function send(message) {
    await field.fill(message)
    await field.press('Enter')
  }
  await send(text)
  await page.locator('.proposal.pending').first().waitFor()
  assert.equal(await page.locator('.proposal.pending').count(), 29)
  const feedback = page.getByRole('region', { name: '提案生成结果' }).first()
  assert.match(await feedback.innerText(), /已保留 29 项有效提案/)
  assert.match(await feedback.innerText(), /共 2 批/)
  assert.match(await feedback.innerText(), /未执行/)
  assert.equal(await page.getByText('重新生成提案', { exact: true }).count(), 0)
  await page.waitForFunction(() => {
    const result = document.querySelector('.proposal-feedback').getBoundingClientRect()
    const transcript = document.querySelector('.transcript').getBoundingClientRect()
    return result.top >= transcript.top && result.bottom <= transcript.bottom
  })
  assert.match(await page.locator('.proposal').first().textContent(), /生活\s*\/\s*健康/)
  await page.setViewportSize({ width: 340, height: 732 })
  await page.reload()
  await feedback.waitFor()
  assert.equal(await feedback.getByText(reason).isVisible(), false)
  await feedback.locator('summary').click()
  assert.equal(await feedback.getByText(reason).isVisible(), true)
  const issues = feedback.locator('li')
  assert.equal(await issues.count(), 2)
  assert.equal(await issues.filter({ hasText: reason }).locator('strong').innerText(), '第 2 批 · 第 10 项')
  assert.equal(await issues.filter({ hasNotText: reason }).locator('strong').innerText(), '第 2 批')
  const overflow = await page
    .locator('.proposal-feedback, .proposal-feedback *')
    .evaluateAll((nodes) =>
      nodes
        .filter(
          (node) =>
            node.scrollWidth > node.clientWidth + 1 || node.getBoundingClientRect().right > innerWidth + 1,
        )
        .map((node) => node.tagName),
    )
  assert.deepEqual(overflow, [])
  await page.setViewportSize({ width: 1366, height: 850 })
  await page.getByLabel('全选本轮', { exact: true }).check()
  await page.getByRole('button', { name: '批量批准', exact: true }).click()
  const dialog = page.getByRole('region', { name: '批量批准', exact: true })
  await dialog.waitFor()
  assert.equal(await dialog.locator('.batch-entry').count(), 29)
  await dialog.getByRole('button', { name: '确认批准', exact: true }).click()
  await page.locator('.batch-result').waitFor()
  const { records } = await (await fetch(url + '/api/state')).json()
  const project = records.find((r) => r.kind === 'project' && r.title === '健身')
  assert.equal(project.categoryId, categoryId)
  const children = records.filter((r) => r.projectId === project.id)
  assert.equal(children.filter((r) => r.kind === 'task').length, 24)
  assert.equal(children.filter((r) => r.kind === 'milestone').length, 4)
  assert.match(await feedback.innerText(), /已保留 29 项有效提案/)
  await send(valid)
  await page.getByText('已分 2 批生成 2 项提案', { exact: true }).waitFor()
  await send(partial)
  const last = page.locator('.turn').last()
  await last.getByRole('region', { name: '提案生成结果' }).waitFor()
  assert.equal((await last.innerText()).split('已保留 1 项有效提案').length, 2)
  assert.equal(await last.getByText('重新生成提案', { exact: true }).count(), 0)
  await send(invalid)
  await last.getByText('未生成有效提案', { exact: true }).waitFor()
  assert.equal(await last.getByText(reason).isVisible(), true)
  assert.equal((await last.innerText()).split(reason).length, 2)
  assert.equal(await last.getByText('重新生成提案', { exact: true }).isVisible(), true)
  // Change a category in another window after a real split. The stale
  // proposal cannot write, and an entirely failed group can be regenerated.
  await send([newPlan, ...planLines].join('\n'))
  await last.getByText('已分 2 批生成 14 项提案', { exact: true }).waitFor()
  const state = await (await fetch(url + '/api/state')).json()
  const cat = state.projectCategories.find((c) => c.id === categoryId)
  const stale = state.proposals.find((p) => p.changes.title === '校对计划')
  async function post(route, body) {
    const response = await fetch(url + '/api/' + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  await post('project-categories', { op: 'update', id: categoryId, version: cat.version, name: '其他' })
  await page.reload()
  const card = page.locator('#p-' + stale.id)
  await card.getByText(/原分类.*健康.*已变化/).waitFor()
  assert.ok(await card.locator('button.primary').isDisabled())
  // A stale window can still attempt a single approval. The server rechecks it.
  assert.equal((await post('decide', { id: stale.id, decision: 'approve' })).status, 'failed')
  await page.reload()
  await last.getByText('重新生成提案', { exact: true }).waitFor()
  assert.equal(await last.locator('.proposal.failed').count(), 14)
  assert.deepEqual(errors, [])
  console.log('Proposal feedback, mobile layout, batch approval and retry passed')
} finally {
  await browser?.close()
  await app?.locals.closeAgents()
  await server?.[Symbol.asyncDispose]()
  await close()
}
