import { once } from 'node:events'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import express from 'express'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
const root = await realpath(await mkdtemp(join(tmpdir(), 'agent-ui-')))
const cwd = join(root, '测试目录')
await mkdir(join(cwd, '资料', '开发', '命令'), { recursive: true })
const file = join(cwd, '整理.md')
await writeFile(file, '待整理的笔记')
await writeFile(join(cwd, '资料', '开发', '命令', '手册.md'), '检索标记 ABC-335')
process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR = cwd
process.env.CODEX_BIN = join(root, 'test-cli')
await writeFile(
  process.env.CODEX_BIN,
  `#!/usr/bin/env node
const readline = require('readline')
const rl = readline.createInterface({ input: process.stdin })
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
const thread = 'thread-agent-ui', turn = 'turn-agent-ui'
rl.on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.method === 'initialize') return out({ jsonrpc: '2.0', id: message.id, result: { userAgent: 'test', codexHome: '/tmp' } })
  if (message.method === 'initialized') return
  if (message.method === 'thread/start') return out({ jsonrpc: '2.0', id: message.id, result: { thread: { id: thread }, model: 'fake', reasoningEffort: 'low', cwd: process.cwd(), approvalPolicy: 'on-request', sandbox: { type: 'workspace-write' } } })
  if (message.method === 'turn/start') {
    out({ jsonrpc: '2.0', id: message.id, result: { turn: { id: turn, status: 'inProgress' } } })
    return setTimeout(() => out({ jsonrpc: '2.0', id: 7, method: 'item/commandExecution/requestApproval', params: { kind: 'command', threadId: thread, turnId: turn, itemId: 'cmd', startedAtMs: Date.now(), command: 'echo graphical', cwd: process.cwd(), availableDecisions: ['decline', 'accept'] } }), 15)
  }
  if (message.id === 7) {
    out({ method: 'item/started', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: 'msg', text: '', phase: 'final_answer' } } })
    out({ method: 'item/agentMessage/delta', params: { threadId: thread, turnId: turn, itemId: 'msg', delta: '图形回复' } })
    out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: 'msg', text: '图形回复', phase: 'final_answer', status: 'completed' } } })
    out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', items: [] } } })
  }
})
`,
  { mode: 0o700 },
)

const app = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  agentModel: async ({ observations, text }) => {
    if (text.includes('待办')) return { tool: 'records', target: '', input: '', summary: '处理业务记录' }
    return observations.length
      ? { tool: 'answer', summary: '已保存到整理.md', input: '', target: '' }
      : { tool: 'write', summary: '根据你的要求整理笔记。', target: '1/整理.md', input: '整理完成' }
  },
  model: async ({ text }) => ({
    summary: '请确认新待办',
    actions: [
      {
        kind: 'task',
        op: 'create',
        targetId: null,
        evidence: text,
        dependsOn: null,
        changes: { title: '整理周报' },
      },
    ],
  }),
})
const server = (
  process.env.SS_TEST_DIST ? express().use(express.static(process.env.SS_TEST_DIST)).use(app) : app
).listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
let browser, page
const errors = []
const shot = (name) => page.screenshot({ path: '.local/agent-' + name + '.png', animations: 'disabled' })
const state = () => fetch(url + '/api/state').then((response) => response.json())
const pick = async (name) => {
  await page.locator('.agent-mode-button').click()
  await page.getByRole('radio', { name: new RegExp(name) }).click()
  await page.getByRole('button', { name: '选择助手模式，当前为' + name }).waitFor()
}
const send = async (text) => {
  const field = page.getByLabel('对话输入')
  await field.fill(text)
  await field.press('Enter')
}
const checkFit = async () => {
  const clipped = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '.agent-mode-button, .work-approval-actions button, .chat-title-right, .native-actions, .composer .send, .agent-mode-menu:popover-open',
      ),
    ]
      .filter((node) => {
        const box = node.getBoundingClientRect()
        return box.width && (box.left < -1 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1)
      })
      .map((n) => n.className),
  )
  assert.deepEqual(clipped, [])
}
try {
  await mkdir('.local', { recursive: true })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: { width: 1366, height: 850 }, locale: 'zh-CN' })
  page.setDefaultTimeout(7000)
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto(url)
  await page.locator('.home-compose .agent-mode-button').waitFor()
  await shot('today')
  await page.getByLabel('对话输入').fill('请整理笔记')
  await pick('工作助手')
  await page.locator('.agent-lane').waitFor()
  assert.equal(await page.getByLabel('对话输入').inputValue(), '请整理笔记')
  await page.getByLabel('对话输入').press('Enter')
  await page.locator('.work-approval').waitFor()
  assert.equal(await readFile(file, 'utf8'), '待整理的笔记')
  await shot('approve')
  await checkFit()
  await page.getByRole('button', { name: '拒绝', exact: true }).click()
  await page.getByText('已拒绝，未执行该操作。').waitFor()
  await send('请整理笔记')
  await page.locator('.work-approval').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.getByRole('button', { name: '允许这一次' }).waitFor()
  await page.waitForFunction(() => {
    const button = document.querySelector('.work-approval-actions .primary')
    const box = button?.closest('.transcript')?.getBoundingClientRect()
    return box && button.getBoundingClientRect().bottom <= box.bottom
  })
  await shot('approve-mobile')
  await checkFit()
  await page.getByRole('button', { name: '允许这一次' }).click()
  await page.getByText('已保存到整理.md').waitFor()
  assert.equal(await readFile(file, 'utf8'), '整理完成')
  assert.equal((await state()).proposals.length, 0)
  await send('新建待办整理周报')
  await page.getByText('请确认新待办').waitFor()
  assert.equal((await state()).proposals[0]?.status, 'pending')
  await page.locator('.agent-mode-button').click()
  await page.locator('.agent-mode-menu:popover-open').waitFor()
  await shot('modes-mobile')
  await checkFit()
  await page.getByRole('radio', { name: /原生 Agent/ }).click()
  await page.locator('.native-chat').waitFor()
  assert.equal(await page.locator('.xterm, .native-tty').count(), 0)
  await shot('native-mobile')
  await checkFit()
  await page.getByLabel('对话输入').fill('运行图形测试')
  await page.getByLabel('对话输入').press('Enter')
  await page.locator('.native-approval').waitFor()
  await page.getByRole('button', { name: '允许这一次' }).click()
  await page.getByText('图形回复').waitFor()
  await shot('native-graphical')
  await page.setViewportSize({ width: 1366, height: 850 })
  await pick('只读助手')
  await send('/搜索 ABC-335')
  await page.getByText(/1\/资料\/开发\/命令\/手册.md/).waitFor()
  await page.locator('.agent-mode-button').click()
  await page.locator('.agent-mode-menu:popover-open').waitFor()
  await shot('modes')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 320, height: 690 })
  await checkFit()
  await page.goto(url + '/#today')
  await page.locator('.home-compose .agent-mode-button').waitFor()
  await page
    .locator('.home-compose')
    .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await checkFit()
  const checkHomeRow = async (expanded) => {
    // The compact bar deliberately reveals the model picker on focus.
    const selectors = ['.agent-mode-button', '.send', '.composer-voice-btn']
    if (expanded) selectors.push('.model-trigger')
    const controls = page.locator('.home-compose :is(' + selectors.join(', ') + '):visible')
    const tops = await controls.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top))
    assert.equal(tops.length, selectors.length, '首页缺少可见的操作按钮')
    assert.ok(Math.max(...tops) - Math.min(...tops) < 8, '首页按钮没有排在同一行')
  }
  await checkHomeRow(false)
  await shot('today-mobile')
  await page.getByLabel('对话输入').focus()
  await page.locator('.home-compose .model-trigger').waitFor()
  await checkHomeRow(true)
  await shot('today-mobile-expanded')
  assert.deepEqual(errors, [])
  console.log('三种助手模式、草稿迁移、跨刷新审批、业务提案隔离、原生图形对话及移动布局通过')
} catch (error) {
  if (page) await shot('failed').catch(() => {})
  console.error(errors)
  throw error
} finally {
  await browser?.close()
  await app.locals.closeAgents()
  await server[Symbol.asyncDispose]()
  await close()
  await rm(root, { recursive: true, force: true })
}
