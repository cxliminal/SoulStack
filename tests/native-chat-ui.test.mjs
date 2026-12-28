import { checkMessageRecovery } from '../scripts/check-message-recovery.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchUiBrowser } from '../scripts/ui-browser.mjs'
import { appFor } from '../server/app.mjs'
import { createTurn } from '../server/attachments.mjs'
import { tx } from '../server/db.mjs'
import { fixture } from './fixture.mjs'
import { useCachedWeather } from '../scripts/browser-weather.mjs'

test('图形原生对话复用 Codex composer，显示审批和回复，不渲染终端', async (t) => {
  const cleanup = new AsyncDisposableStack()
  t.after(() => cleanup.disposeAsync())
  const root = await mkdtemp(join(tmpdir(), 'soulstack-native-ui-'))
  cleanup.defer(() => rm(root, { recursive: true, force: true }))
  // The isolated suite supplies its freshly checked bundle. A standalone
  // test should neither reuse stale assets nor publish to a live workspace.
  const clientRoot = process.env.SS_TEST_DIST ? resolve(process.env.SS_TEST_DIST) : join(root, 'dist')
  if (!process.env.SS_TEST_DIST) {
    const { build } = await import('vite')
    await build({
      root: fileURLToPath(new URL('../', import.meta.url)),
      build: { outDir: clientRoot, emptyOutDir: true },
      logLevel: 'warn',
    })
  }
  await access(join(clientRoot, 'index.html'))
  const { pool, close } = await fixture()
  cleanup.defer(close)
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
      // Finish the turn only after the review window is open.
      const complete = setInterval(() => {
        if (!require('node:fs').existsSync(__filename + '.finish')) return
        clearInterval(complete)
        out({ method: 'turn/completed', params: { threadId: tid, turn: { id: shellTurn, status: 'completed', items: [] } } })
      }, 10)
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
  cleanup.defer(() => {
    if (previous === undefined) delete process.env.CODEX_BIN
    else process.env.CODEX_BIN = previous
  })
  const api = appFor(pool, {
    clientRoot,
    listModels: async () => [{ id: 'fake', label: 'Fake', efforts: ['low'], defaultEffort: 'low' }],
  })
  const server = cleanup.use(api.listen(0, '127.0.0.1'))
  cleanup.defer(() => api.locals.closeAgents())
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const browser = await launchUiBrowser()
  cleanup.defer(() => browser.close())
  // These requests must pass through the fixture routes. A controlling
  // service worker in WebKit can bypass them, including simulated Git calls.
  const page = await browser.newPage({
    viewport: { width: 1100, height: 760 }, locale: 'zh-CN', serviceWorkers: 'block',
  })
  await useCachedWeather(page)
  const capture = async (state) => {
    const path = process.env.PARITY_PATH
    if (!path) return
    await mkdir(path, { recursive: true })
    await page.screenshot({ path: path + '/' + state + '.png', animations: 'disabled' })
  }
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  // The first workspace snapshot can take several seconds on a cold fixture
  // connection. Keep the UI assertions strict while giving hydration enough
  // time to mount the home composer before the mode switch flow starts.
  page.setDefaultTimeout(30000)
  const gitState = {
    commitRevision: 'a'.repeat(64),
    isGit: true, cwd: root, root: '/workspace/展览筹备', branch: 'main', remote: 'origin', remoteUrl: 'https://github.com/example/project.git',
    ghAvailable: true, canPush: true, canCreatePr: true, hasChanges: true, hasStagedChanges: false,
    additions: 2, removals: 1, stagedAdditions: 0, stagedRemovals: 0, defaultBranch: 'main',
    files: [{ path: 'README.md', status: ' M', index: ' ', worktree: 'M', staged: false, added: 2, removed: 1, stagedAdded: 0, stagedRemoved: 0 }], stagedFiles: [],
  }
  const statusUrl = '**/api/agent/native/git/status'
  let unavailable = true
  await page.route(statusUrl, (route) => unavailable
    ? route.fulfill({ status: 503, json: { error: '暂时无法读取 Git 状态。' } })
    : route.fulfill({ json: gitState }))
  await page.route('**/api/agent/native/git/stage', (route) => route.fulfill({
    json: {
      ...gitState, commitRevision: 'b'.repeat(64), hasStagedChanges: true, stagedFiles: ['README.md'],
      stagedAdditions: 1, stagedRemovals: 0,
      files: [{ ...gitState.files[0], staged: true, status: 'MM', index: 'M', worktree: 'M', stagedAdded: 1 }],
    },
  }))
  await page.route('**/api/agent/native/git/push', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...gitState, output: 'origin/main 已是最新' }) }))
  await page.route('**/api/agent/native/git/pr', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...gitState, url: 'https://github.com/example/project/pull/1', output: 'https://github.com/example/project/pull/1' }) }))
  // Opening Native must work before the initial snapshot arrives. Delay
  // only that response so the refresh after creating the thread can win.
  const initial = await page.request.get(url + '/api/state')
  assert.ok(initial.ok())
  const releaseInitial = Promise.withResolvers()
  await page.route('**/api/state', async (route) => {
    await releaseInitial.promise
    await route.fulfill({ response: initial })
  }, { times: 1 })
  const firstRequest = page.waitForRequest(url + '/api/state')
  await page.goto(url + '/#today')
  const request = await firstRequest
  try {
    await page.getByLabel('对话输入').fill('检查项目')
    await page.locator('.home-compose .agent-mode-button').click()
    await page.getByRole('radio', { name: /原生 Agent/ }).click()
    await page.locator('.native-chat').waitFor()
  } finally {
    releaseInitial.resolve()
  }
  assert.equal(await (await request.response()).finished(), null)
  assert.equal(await page.locator('.native-chat').getByLabel('对话输入').inputValue(), '检查项目')
  assert.equal(await page.locator('.xterm, .native-tty').count(), 0)
  await page.locator('.codex-thread-header .codex-actions-menu > summary').waitFor()
  assert.equal(await page.locator('.codex-thread-header').count(), 1)
  assert.equal(await page.locator('.native-chat .chat-starters, .native-chat .chat-policy, .native-agent-lane').count(), 0)
  assert.equal(await page.locator('.chat-page.welcome .chat-bottom > .composer').count(), 1)
  assert.equal(await page.locator('.native-chat').evaluate(node => getComputedStyle(node).boxShadow), 'none')
  await capture('native-empty')
  const input = page.getByLabel('对话输入')
  // A failed first launch must restore the draft and the empty layout.
  const launch = Promise.withResolvers()
  await page.route('**/api/agent/native/send', async (route) => {
    await launch.promise
    await route.fulfill({ status: 503, json: { error: '本机 Agent 启动失败，请重试。' } })
  }, { times: 1 })
  await input.fill('首次请求')
  const firstLaunch = page.waitForResponse(url + '/api/agent/native/send')
  await input.press('Enter')
  try {
    await page.locator('.native-optimistic-turn .bubble').filter({ hasText: '首次请求' }).waitFor()
    assert.equal(await page.locator('.chat-page.welcome').count(), 0)
    assert.equal(await page.locator('.transcript').count(), 1)
    await capture('native-first-send')
  } finally {
    launch.resolve()
  }
  assert.equal((await firstLaunch).status(), 503)
  await page.getByText('本机 Agent 启动失败，请重试。').waitFor()
  await page.locator('.chat-page.welcome .composer').waitFor()
  assert.equal(await input.inputValue(), '首次请求')
  assert.equal(await page.locator('.page-error, .native-optimistic-turn').count(), 0)
  await capture('native-first-error')
  await checkMessageRecovery(page, '**/api/agent/native/send')
  await input.fill('/')
  await page.getByRole('listbox', { name: 'Codex 命令' }).waitFor()
  assert.ok(await page.locator('.composer-command-menu [role="option"]').count() >= 4)
  assert.equal(await input.evaluate((node) => node === document.activeElement), true)
  await input.dispatchEvent('keydown', { isComposing: true, key: 'Enter' })
  assert.equal(await input.inputValue(), '/')
  await input.press('ArrowUp')
  const selected = page.locator('.composer-command-menu [aria-selected="true"]')
  assert.equal(await input.getAttribute('aria-activedescendant'), await selected.getAttribute('id'))
  assert.equal(await selected.evaluate((node) => {
    const b = node.getBoundingClientRect()
    const menu = node.parentElement.getBoundingClientRect()
    return b.top >= menu.top && b.bottom <= menu.bottom + 1
  }), true)
  await capture('native-slash-menu')
  await input.press('Escape')
  assert.equal(await page.locator('.composer-command-menu').count(), 0)
  await input.fill('请解释 /clear')
  assert.equal(await page.locator('.composer-command-menu').count(), 0)
  await input.fill('/plan')
  await input.press('Enter')
  assert.equal(await input.inputValue(), '')
  await page.locator('.codex-actions-menu > summary').click()
  const plan = page.locator('.codex-actions-popover [aria-pressed]').filter({hasText:'计划'})
  assert.equal(await plan.getAttribute('aria-pressed'), 'true')
  await plan.click()
  await input.fill('/fast')
  await page.locator('.composer .send').click()
  assert.equal(await input.inputValue(), '')
  await page.locator('.codex-actions-menu > summary').click()
  const fast = page.locator('.codex-actions-popover [aria-pressed]').filter({ hasText: '快速' })
  assert.equal(await fast.getAttribute('aria-pressed'), 'true')
  await fast.click()
  await input.fill('$')
  await page.getByRole('option', { name: /\$ command/ }).click()
  assert.equal(await input.inputValue(), '$ ')
  assert.equal(await page.locator('.composer-command-menu').count(), 0)
  assert.equal(await page.locator('.composer .send').isDisabled(), true)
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
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.codex-open-menu[open]').count(), 0)
  await page.locator('.codex-open-menu > summary').click()
  assert.equal(await page.locator('.codex-open-menu[open]').count(), 1)
  assert.equal(await page.locator('.codex-open-popover button').count(), 8)
  await page.locator('.codex-open-popover button').first().click()
  assert.equal(await page.locator('.codex-open-menu[open]').count(), 0)
  const retryStatus = page.getByRole('button', { name: '重试读取 Git 状态' })
  await retryStatus.waitFor()
  unavailable = false
  const recovered = page.waitForResponse(statusUrl)
  await retryStatus.click()
  assert.equal((await recovered).status(), 200)
  await page.getByRole('button', { name: '提交', exact: true, disabled: false }).waitFor()
  assert.equal(await page.locator('.codex-thread-header button').filter({ hasText: '提交' }).count(), 1)
  await page.locator('.codex-thread-header button').filter({ hasText: '提交' }).click()
  const commitDialog = page.getByRole('dialog', { name: '提交变更' })
  await commitDialog.waitFor()
  assert.equal(await page.locator('.codex-commit-files input[type="checkbox"]').count(), 1)
  // The command completed, but its enclosing turn may finish while the
  // user is editing a commit. Delay Git's reply across that transition.
  const message = commitDialog.getByLabel('提交说明')
  const selectedFile = commitDialog.getByLabel('选择 README.md')
  const save = commitDialog.getByRole('button', { name: '暂存并提交' })
  await message.fill('保留这段说明')
  await commitDialog.getByRole('button', { name: '清空选择' }).click()
  assert.equal(await page.locator('.native-chat[data-running]').count(), 1)
  const statusReply = Promise.withResolvers()
  await page.route(statusUrl, async (route) => {
    await statusReply.promise
    await route.fulfill({ json: gitState })
  }, { times: 1 })
  try {
    const checking = page.waitForRequest(statusUrl)
    await writeFile(bin + '.finish', '')
    await checking
    await page.locator('.native-chat[data-running]').waitFor({ state: 'detached' })
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    assert.equal(await page.locator('.page-error').count(), 0)
    assert.equal(await commitDialog.isVisible(), true)
    assert.equal(await message.inputValue(), '保留这段说明')
    assert.equal(await commitDialog.getByRole('button', { name: 'Push', exact: true }).isDisabled(), true)
  } finally {
    statusReply.resolve()
  }
  await commitDialog.getByRole('button', { name: 'Push', exact: true, disabled: false }).waitFor()
  assert.equal(await message.inputValue(), '保留这段说明')
  assert.equal(await selectedFile.isChecked(), false)
  assert.equal(await save.isDisabled(), true)
  // Retain the draft on a failed refresh, but block stale writes until
  // Git can be checked again. Every Git endpoint here is a local fixture.
  await page.route(statusUrl, (route) => route.fulfill({
    status: 503, json: { error: 'Git 状态暂不可用。' },
  }), { times: 1 })
  await commitDialog.getByRole('button', { name: '刷新变更' }).click()
  await commitDialog.getByText(/Git 状态暂不可用/).waitFor()
  assert.equal(await message.inputValue(), '保留这段说明')
  assert.equal(await commitDialog.getByRole('button', { name: 'Push', exact: true }).isDisabled(), true)
  await commitDialog.getByRole('button', { name: '刷新变更' }).click()
  await commitDialog.getByRole('button', { name: 'Push', exact: true, disabled: false }).waitFor()
  assert.equal(await selectedFile.isChecked(), false)
  await commitDialog.getByRole('button', { name: '全选', exact: true }).click()
  assert.equal(await save.isEnabled(), true)
  await page.route(statusUrl, (route) => route.fulfill({ json: { ...gitState, hasStagedOutside: true } }), { times: 1 })
  await commitDialog.getByRole('button', { name: '刷新变更' }).click()
  await commitDialog.getByText(/工作目录外有已暂存的变更/).waitFor()
  assert.equal(await save.isDisabled(), true)
  assert.equal(await message.inputValue(), '保留这段说明')
  await commitDialog.getByRole('button', { name: '刷新变更' }).click()
  await commitDialog.getByRole('button', { name: '暂存并提交', disabled: false }).waitFor()
  const conflict = { ...gitState.files[0], conflicted: true, status: 'UU', index: 'U', worktree: 'U' }
  await page.route(statusUrl, (route) =>
    route.fulfill({ json: { ...gitState, hasConflicts: true, files: [conflict] } }), { times: 1 })
  await commitDialog.getByRole('button', { name: '刷新变更' }).click()
  await commitDialog.getByText('冲突', { exact: true }).waitFor()
  assert.equal(await save.isDisabled(), true)
  assert.equal(await message.inputValue(), '保留这段说明')
  await commitDialog.getByRole('button', { name: '刷新变更' }).click()
  await commitDialog.getByRole('button', { name: '暂存并提交', disabled: false }).waitFor()
  let proposedCommit
  await page.route('**/api/agent/native/git/commit', (route) => {
    proposedCommit = route.request().postDataJSON()
    return route.fulfill({ status: 409, json: { error: '暂存文件已变化，请核对后再提交。' } })
  })
  await save.click()
  await commitDialog.getByText('暂存文件已变化，请核对后再提交。').waitFor()
  assert.equal(proposedCommit.message, '保留这段说明')
  assert.equal(proposedCommit.expectedBranch, 'main')
  assert.equal(proposedCommit.expectedRevision, gitState.commitRevision)
  assert.deepEqual(proposedCommit.expectedStaged, [])
  assert.deepEqual(proposedCommit.paths, ['README.md'])
  assert.equal(await message.inputValue(), proposedCommit.message)
  const staging = page.waitForRequest('**/api/agent/native/git/stage')
  await page.getByRole('button', { name: '暂存所选' }).click()
  assert.equal((await staging).postDataJSON().expectedRevision, gitState.commitRevision)
  await commitDialog.getByText('已暂存 1', { exact: true }).waitFor()
  await commitDialog.getByText('部分暂存', { exact: true }).waitFor()
  assert.equal(await commitDialog.locator('.codex-diff-count').first().textContent(), '+1')
  assert.equal(await commitDialog.locator('.codex-diff-count.removed').textContent(), '-0')
  await commitDialog.getByText(/未暂存的改动会保留/).waitFor()
  await page.getByRole('button', { name: 'Push' }).click()
  await commitDialog.getByText('已 Push main').waitFor()
  await commitDialog.getByText('origin/main 已是最新').waitFor()
  await page.getByRole('button', { name: '创建 PR' }).click()
  await page.getByLabel('PR 标题').fill('UI flow')
  await capture('native-commit')
  await page.setViewportSize({ width: 320, height: 610 })
  assert.equal(await commitDialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
  await capture('native-commit-mobile')
  await page.setViewportSize({ width: 1100, height: 760 })
  await page.getByRole('button', { name: /Push 并创建 PR/ }).click()
  await commitDialog.getByText('PR 已创建').waitFor()
  assert.equal(await commitDialog.getByRole('link', { name: '打开 PR' }).getAttribute('href'), 'https://github.com/example/project/pull/1')
  await page.getByRole('button', { name: '关闭提交窗口' }).click()
  const opener = page.locator('.codex-thread-header').getByRole('button', { name: '提交', exact: true })
  await opener.click()
  await commitDialog.waitFor()
  assert.equal(await message.evaluate((el) => el === document.activeElement), true)
  await page.keyboard.press('Escape')
  await commitDialog.waitFor({ state: 'detached' })
  assert.equal(await opener.evaluate((el) => el === document.activeElement), true)
  await page.setViewportSize({ width: 390, height: 844 })
  const more = page.locator('.codex-actions-menu > summary')
  await page.locator('.codex-actions-popover [aria-label="提交"]').waitFor({ state: 'attached' })
  await more.click()
  await opener.click()
  await commitDialog.waitFor()
  await page.keyboard.press('Escape')
  await commitDialog.waitFor({ state: 'detached' })
  assert.equal(await more.evaluate((el) => el === document.activeElement), true)
  await page.setViewportSize({ width: 1100, height: 760 })
  await opener.waitFor()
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
  const release = Promise.withResolvers()
  await page.route('**/api/agent/native/send', async (route) => {
    await release.promise
    await route.continue()
  }, { times: 1 })
  await input.fill('检查项目')
  await input.press('Enter')
  try {
    // Keep the second request in flight. An existing transcript must still
    // show its new prompt, even before the server assigns the turn an ID.
    await page.locator('.native-optimistic-turn .native-user-bubble').filter({ hasText: '检查项目' }).waitFor({ timeout: 4000 })
    assert.equal(await page.locator('.native-optimistic-turn [role="status"]').count(), 1)
    assert.equal(await page.locator('.native-optimistic-turn .model-history').count(), 1)
    await capture('native-inflight')
  } finally {
    release.resolve()
  }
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
  assert.equal(await page.locator('.native-user-bubble').filter({ hasText: '检查项目' }).count(), 1)
  await capture('native-approval')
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
  await capture('native-reply')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.locator('.native-chat').waitFor()
  const clipped = await page.evaluate(() => [...document.querySelectorAll('.native-chat, .native-chat-toolbar, .native-chat-composer')].some(n => { const b=n.getBoundingClientRect(); return b.right > innerWidth + 1 }))
  assert.equal(clipped, false)
  await input.fill('测试结束会话')
  await input.press('Enter')
  await page.locator('.native-approval').waitFor({timeout: 8000})
  const threadId = new URL(page.url()).hash.split('/')[1]
  const state = async () => (await (await fetch(url + '/api/state')).json())
  const before = (await state()).threads.find((thread) => thread.id === threadId)
  await capture('native-active-mobile')
  await page.locator('.codex-actions-menu > summary').click()
  await capture('native-more-mobile')
  await page.getByRole('button', { name: '结束会话' }).click({timeout: 5000})
  await page.locator('.native-approval').waitFor({state:'detached',timeout: 5000})
  await page.getByText(/已重置 CLI 会话/).waitFor({timeout:5000})
  const finalState = await state()
  const ended = finalState.threads.find((thread) => thread.id === threadId)
  assert.notEqual(ended.agentEpoch, before.agentEpoch)
  assert.equal(ended.nativeActive, false)
  assert.equal(finalState.conversations.some((turn) => turn.threadId === threadId && turn.status === 'generating'), false)
  assert.equal(await page.locator('.native-user-bubble').filter({ hasText: '测试结束会话' }).count(), 1)
  assert.equal(await page.locator('.codex-stop-button').count(), 0)
  await capture('native-ended-mobile')

  // Retrying an older prompt must use its own attachments. A new draft can
  // already have text and an unrelated file selected in the same window.
  const priorId = await tx(pool, async (db) => {
    const { id } = await createTurn(db, {
      threadId,
      text: '根据原来的附件汇总',
      files: [{ path: '上一次.txt', bytes: Buffer.from('旧资料') }],
    })
    await db.query(
      `UPDATE conversations SET status='failed', "agentMode"='native', "agentEpoch"=$2,
       "nativeInfo"='{"operation":"message"}', error='模型暂时不可用' WHERE id=$1`,
      [id, ended.agentEpoch],
    )
    return id
  })
  await page.reload()
  const retry = page.locator('#turn-' + priorId).getByRole('button', { name: '重新生成' })
  await retry.waitFor()
  await input.fill('下一条独立消息')
  const nextFile = page.locator('.attachment-draft').filter({ hasText: '下一条.txt' })
  await page.locator('.native-chat input[aria-label="多选文件"]').setInputFiles({
    name: '下一条.txt', mimeType: 'text/plain', buffer: Buffer.from('还没发送的新资料'),
  })
  await nextFile.waitFor()
  const submitted = page.waitForRequest('**/api/agent/native/send')
  await retry.click()
  const retried = await submitted
  assert.match(retried.headers()['content-type'], /application\/json/)
  assert.equal(retried.postDataJSON().reuseFrom, priorId)
  assert.equal(retried.postDataJSON().text, '根据原来的附件汇总')
  const retriedResponse = await retried.response()
  assert.equal(retriedResponse.status(), 200)
  const retriedId = (await retriedResponse.json()).id
  await page.locator('.native-approval').waitFor({ timeout: 8000 })
  await page.getByRole('button', { name: '允许这一次' }).click()
  await page.locator('#turn-' + retriedId).getByText('图形回复').first().waitFor()
  const afterRetry = (await state()).conversations
  const oldFiles = afterRetry.find((turn) => turn.id === priorId).attachments
  const newFiles = afterRetry.find((turn) => turn.id === retriedId).attachments
  assert.equal(oldFiles.length, 1)
  assert.deepEqual(newFiles.map((file) => file.id), [oldFiles[0].id])
  assert.equal(await input.inputValue(), '下一条独立消息')
  assert.ok(await nextFile.isVisible())

  // A control action must not upload an unrelated draft as part of the request.
  await page.route('**/api/agent/native/send', (route) => route.fulfill({
    status: 503,
    json: { error: '测试时暂停压缩。' },
  }))
  const command = page.waitForRequest('**/api/agent/native/send')
  await input.fill('/compact')
  await page.locator('.composer .send').click()
  const compact = await command
  assert.match(compact.headers()['content-type'], /application\/json/)
  assert.equal(compact.postDataJSON().operation, 'compact')
  assert.equal(compact.postDataJSON().reuseFrom, undefined)
  await page.getByText('测试时暂停压缩。').waitFor()
  assert.ok(await nextFile.isVisible())
  await input.fill('$ printf test')
  await page.locator('.composer .send').click()
  await page.getByText(/本机命令不支持附件/).waitFor()
  assert.equal(await input.inputValue(), '$ printf test')
  assert.ok(await nextFile.isVisible())
  assert.deepEqual(pageErrors, [])
})
