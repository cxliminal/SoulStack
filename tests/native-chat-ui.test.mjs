import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'

test('图形原生对话复用 Codex composer，显示审批和回复，不渲染终端', async (t) => {
  const { pool, close } = await fixture()
  const root = await mkdtemp(join(tmpdir(), 'soulstack-native-ui-'))
  const bin = join(root, 'codex-fake')
  await writeFile(bin, `#!/usr/bin/env node
const readline = require('readline')
const rl = readline.createInterface({ input: process.stdin })
const out = (x) => process.stdout.write(JSON.stringify(x) + '\\n')
let tid = 'thr_ui', turn = 'turn_ui'
rl.on('line', (s) => {
  let m
  try { m = JSON.parse(s) } catch { return }
  if (m.method === 'initialize') return out({ jsonrpc: '2.0', id: m.id, result: {} })
  if (m.method === 'initialized') return
  if (m.method === 'thread/start' || m.method === 'thread/resume') {
    return out({ jsonrpc: '2.0', id: m.id, result: { thread: { id: tid }, model: 'fake', reasoningEffort: 'low', cwd: process.cwd(), approvalPolicy: 'on-request', sandbox: { type: 'workspace-write' } } })
  }
  if (m.method === 'thread/shellCommand') {
    const shellTurn = 'shell_turn'
    out({ jsonrpc: '2.0', id: m.id, result: {} })
    setTimeout(() => {
      out({ method: 'turn/started', params: { threadId: tid, turn: { id: shellTurn, status: 'inProgress' } } })
      out({ method: 'item/started', params: { threadId: tid, turnId: shellTurn, item: { type: 'commandExecution', id: 'shell_cmd', command: 'printf shell-ui', cwd: process.cwd(), status: 'inProgress' } } })
      out({ method: 'item/commandExecution/outputDelta', params: { threadId: tid, turnId: shellTurn, itemId: 'shell_cmd', delta: 'shell-ui' } })
      out({ method: 'item/completed', params: { threadId: tid, turnId: shellTurn, item: { type: 'commandExecution', id: 'shell_cmd', command: 'printf shell-ui', cwd: process.cwd(), status: 'completed', exitCode: 0, aggregatedOutput: 'shell-ui' } } })
      out({ method: 'turn/completed', params: { threadId: tid, turn: { id: shellTurn, status: 'completed', items: [] } } })
    }, 10)
    return
  }
  if (m.method === 'turn/start') {
    out({ jsonrpc: '2.0', id: m.id, result: { turn: { id: turn, status: 'inProgress' } } })
    setTimeout(() => out({ jsonrpc: '2.0', id: 7, method: 'item/commandExecution/requestApproval', params: { kind: 'command', threadId: tid, turnId: turn, itemId: 'cmd', startedAtMs: Date.now(), command: 'echo ui', cwd: process.cwd(), availableDecisions: ['decline', 'accept'] } }), 10)
    return
  }
  if (m.id === 7) {
    out({ method: 'item/started', params: { threadId: tid, turnId: turn, item: { type: 'agentMessage', id: 'msg', text: '', phase: 'final_answer' } } })
    out({ method: 'item/agentMessage/delta', params: { threadId: tid, turnId: turn, itemId: 'msg', delta: '图形回复' } })
    out({ method: 'item/completed', params: { threadId: tid, turnId: turn, item: { type: 'agentMessage', id: 'msg', text: '图形回复', phase: 'final_answer', status: 'completed' } } })
    out({ method: 'turn/completed', params: { threadId: tid, turn: { id: turn, status: 'completed', items: [] } } })
  }
})
`, { mode: 0o700 })
  const previous = process.env.CODEX_BIN
  process.env.CODEX_BIN = bin
  const api = appFor(pool, { listModels: async () => [{ id: 'fake', label: 'Fake', efforts: ['low'], defaultEffort: 'low' }] })
  const server = express().use(express.static(process.env.SS_TEST_DIST || 'dist')).use(api).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, locale: 'zh-CN' })
  // The first workspace snapshot can take several seconds on a cold fixture
  // connection. Keep the UI assertions strict while giving hydration enough
  // time to mount the home composer before the mode switch flow starts.
  page.setDefaultTimeout(30000)
  t.after(async () => { await browser.close(); await api.locals.closeAgents(); await server[Symbol.asyncDispose](); await close(); await rm(root,{recursive:true,force:true}); if(previous===undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN=previous })
  const gitState = {
    isGit: true, cwd: root, root, branch: 'main', remote: 'origin', remoteUrl: 'https://github.com/example/project.git',
    ghAvailable: true, canPush: true, canCreatePr: true, hasChanges: true, hasStagedChanges: false,
    additions: 2, removals: 1, stagedAdditions: 0, stagedRemovals: 0, defaultBranch: 'main',
    files: [{ path: 'README.md', status: ' M', index: ' ', worktree: 'M', staged: false, added: 2, removed: 1, stagedAdded: 0, stagedRemoved: 0 }], stagedFiles: [],
  }
  await page.route('**/api/agent/native/git/status', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(gitState) }))
  await page.route('**/api/agent/native/git/stage', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...gitState, hasStagedChanges: true, stagedFiles: ['README.md'], files: [{ ...gitState.files[0], staged: true, status: 'M ', index: 'M', worktree: ' ', stagedAdded: 2, stagedRemoved: 1 }] }) }))
  await page.route('**/api/agent/native/git/push', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...gitState, output: 'origin/main 已是最新' }) }))
  await page.route('**/api/agent/native/git/pr', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...gitState, url: 'https://github.com/example/project/pull/1', output: 'https://github.com/example/project/pull/1' }) }))
  await page.goto(url + '/#today')
  // Workspace data loads asynchronously before the Today composer mounts.
  // Wait for the visible field so this end-to-end flow does not race the
  // initial state request on slower CI or a cold browser profile.
  await page.getByLabel('对话输入').waitFor({ state: 'visible' })
  await page.getByLabel('对话输入').fill('检查项目')
  await page.locator('.home-compose .agent-mode-button').click()
  await page.getByRole('radio', { name: /原生 Agent/ }).click()
  await page.locator('.native-chat').waitFor()
  assert.equal(await page.locator('.xterm, .native-tty').count(), 0)
  assert.equal(await page.locator('.codex-thread-header').count(), 1)
  assert.equal(await page.locator('.native-empty-composer .chat-starters').count(), 0)
  assert.equal(await page.locator('.codex-native-policy').count(), 0)
  assert.equal(await page.locator('.native-agent-lane').count(), 0)
  assert.deepEqual(await page.locator('.native-empty-composer').evaluate((node) => [...node.children].map((child) => child.className)), [
    'native-chat-composer',
  ])
  const input = page.getByLabel('对话输入')
  await input.fill('/')
  await page.getByRole('listbox', { name: 'Codex 命令' }).waitFor()
  assert.ok(await page.locator('.composer-command-menu [role="option"]').count() >= 4)
  await input.fill('$')
  await page.getByRole('option', { name: /\$ command/ }).click()
  assert.equal(await input.inputValue(), '$ ')
  await input.fill('$ printf shell-ui')
  await input.press('Enter')
  await page.locator('.native-activity').filter({ hasText: '执行命令' }).waitFor()
  await page.locator('.native-activity pre').filter({ hasText: 'shell-ui' }).last().waitFor({ state: 'attached' })
  await page.locator('.native-activity').filter({ hasText: '执行命令' }).getByText('已完成').waitFor()
  await input.fill('')
  await page.route('**/api/agent/native/open', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ok: true, target: 'finder', cwd: root }),
  }))
  await page.locator('.codex-open-menu > summary').click()
  assert.equal(await page.locator('.codex-open-menu[open]').count(), 1)
  assert.equal(await page.locator('.codex-open-popover button').count(), 8)
  await page.locator('.codex-open-popover button').first().click()
  assert.equal(await page.locator('.codex-open-menu[open]').count(), 0)
  assert.equal(await page.locator('.codex-thread-header button').filter({ hasText: '提交' }).count(), 1)
  await page.locator('.codex-thread-header button').filter({ hasText: '提交' }).click()
  await page.getByRole('dialog', { name: '提交变更' }).waitFor()
  assert.equal(await page.locator('.codex-commit-files input[type="checkbox"]').count(), 1)
  await page.getByRole('button', { name: '暂存所选' }).click()
  await page.getByRole('button', { name: 'Push' }).click()
  const commitDialog = page.getByRole('dialog', { name: '提交变更' })
  await commitDialog.getByText('已 Push main').waitFor()
  await commitDialog.getByText('origin/main 已是最新').waitFor()
  await page.getByRole('button', { name: '创建 PR' }).click()
  await page.getByLabel('PR 标题').fill('UI flow')
  await page.getByRole('button', { name: /Push 并创建 PR/ }).click()
  await commitDialog.getByText('PR 已创建').waitFor()
  assert.equal(await commitDialog.getByRole('link', { name: '打开 PR' }).getAttribute('href'), 'https://github.com/example/project/pull/1')
  await page.getByRole('button', { name: '关闭提交窗口' }).click()
  await page.locator('.codex-actions-menu > summary').click()
  assert.equal(await page.locator('.codex-actions-menu[open]').count(), 1)
  const actions = page.locator('.codex-actions-popover')
  assert.equal(await actions.getByRole('button', { name: /计划/ }).count(), 1)
  assert.equal(await actions.getByRole('button', { name: /快速|加速/ }).count(), 1)
  assert.equal(await actions.getByRole('button', { name: /审查/ }).count(), 1)
  assert.equal(await actions.getByRole('button', { name: /压缩/ }).count(), 1)
  assert.equal(await actions.getByRole('button', { name: /历史/ }).count(), 1)
  await actions.getByRole('button', { name: /计划/ }).click()
  await page.locator('.codex-actions-menu > summary').click()
  await actions.getByRole('button', { name: /快速|加速/ }).click()
  await page.locator('.codex-actions-menu > summary').click()
  assert.equal(await actions.locator('button[aria-pressed="true"]').count(), 2)
  await page.locator('.codex-actions-menu > summary').click()
  await page.getByLabel('对话输入').fill('检查项目')
  await page.getByLabel('对话输入').press('Enter')
  // The user bubble must switch out of the empty layout immediately, even if
  // the first status refresh has already replaced the optimistic turn.
  await page.locator('.native-user-bubble').filter({ hasText: '检查项目' }).waitFor()
  assert.equal(await page.locator('.codex-thread.codex-empty').count(), 0)
  try { await page.locator('.native-approval').waitFor({ timeout: 8000 }) } catch (error) {
    await page.screenshot({ path: '.local/native-ui-failure.png', fullPage: true })
    console.error('NATIVE UI', await page.locator('body').innerText())
    throw error
  }
  // An active native turn must expose an enabled stop control while waiting
  // for approval. The Composer send button remains busy, but cancellation is
  // available throughout the generating state.
  assert.equal(await page.locator('.codex-stop-button').isEnabled(), true)
  await page.getByRole('button', { name: '允许这一次' }).click()
  await page.getByText('图形回复').waitFor()
  assert.equal(await page.locator('.native-markdown').count() > 0, true)
  assert.equal(await page.locator('.xterm, .native-tty').count(), 0)
  const replyLayout = await page.locator('.codex-turn').filter({ hasText: '图形回复' }).last().evaluate((turn) => {
    const agent = turn.querySelector('.codex-agent-row')
    const spark = turn.querySelector('.native-agent-spark')
    const answer = turn.querySelector('.native-agent-answer')
    const composer = document.querySelector('.native-chat-composer .composer')
    const transcript = document.querySelector('.codex-thread-transcript')
    return {
      agentDisplay: getComputedStyle(agent).display,
      sparkVisible: getComputedStyle(spark).display !== 'none',
      sparkLeft: spark.getBoundingClientRect().left,
      sparkWidth: spark.getBoundingClientRect().width,
      answerLeft: answer.getBoundingClientRect().left,
      answerWidth: answer.getBoundingClientRect().width,
      composerWidth: composer.getBoundingClientRect().width,
      transcriptTop: transcript.getBoundingClientRect().top,
      composerTop: composer.getBoundingClientRect().top,
    }
  })
  assert.equal(replyLayout.agentDisplay, 'flex')
  assert.equal(replyLayout.sparkVisible, true)
  assert.ok(replyLayout.sparkLeft < replyLayout.answerLeft)
  assert.ok(replyLayout.composerWidth <= 800)
  assert.ok(replyLayout.composerTop > replyLayout.transcriptTop)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.locator('.native-chat').waitFor()
  const clipped = await page.evaluate(() => [...document.querySelectorAll('.native-chat, .native-chat-toolbar, .native-chat-composer')].some(n => { const b=n.getBoundingClientRect(); return b.right > innerWidth + 1 }))
  assert.equal(clipped, false)
})
