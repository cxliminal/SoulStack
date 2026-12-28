import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { appFor } from '../server/app.mjs'
import { generate } from '../server/codex.mjs'
import { fixture } from './fixture.mjs'

async function setupApp(t, { defaultDir = '' } = {}) {
  const prevDefault = process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR
  process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR = defaultDir
  const { pool, close } = await fixture()
  const calls = []
  const app = appFor(pool, {
    listModels: async () => [],
    model: async (input, selection, sessionOptions) => {
      calls.push({ text: input.text, selection, sessionOptions })
      return {
        summary: '已收到',
        actions: [],
        sessionId: sessionOptions?.sessionId || `sess-${calls.length}`,
      }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    if (prevDefault === undefined) delete process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR
    else process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR = prevDefault
    await new Promise((r) => server.close(r))
    await close()
  })
  const request = async (path, body, status = 200) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    assert.equal(response.status, status, path + ' -> ' + text)
    return JSON.parse(text)
  }
  return { pool, request, calls }
}

test('未指定默认资料目录时，即使主目录下有同名文件夹也不自动挂载', async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-ws-home-')))
  const previousHome = process.env.HOME
  t.after(async () => {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })
  await mkdir(join(home, 'XiLin'))
  const { request } = await setupApp(t)
  process.env.HOME = home
  delete process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR
  const state = await request('state')
  assert.deepEqual(state.workspaceDirs, [])
})

test('本地资料目录默认初始化、自定义增删与安全路径校验', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-ws-test-')))
  const dirA = join(root, 'XiLinDemo')
  const dirB = join(root, 'ExtraDocs')
  await mkdir(dirA)
  await mkdir(dirB)
  t.after(() => rm(root, { recursive: true, force: true }))

  const { request } = await setupApp(t, { defaultDir: dirA })

  // 1. First state fetch auto-seeds default workspace directory once
  const state1 = await request('state')
  assert.equal(state1.workspaceDirs.length, 1)
  assert.equal(state1.workspaceDirs[0].path, dirA)
  assert.equal(state1.workspaceDirs[0].label, 'XiLinDemo')
  assert.equal(state1.workspaceDirs[0].isDefault, true)

  // 2. Add another custom directory
  const added = await request('workspaces', {
    op: 'add',
    path: dirB,
    label: '产品资料',
    isDefault: false,
  })
  assert.equal(added.item.path, dirB)
  assert.equal(added.item.label, '产品资料')
  assert.equal(added.item.isDefault, false)
  assert.equal(added.workspaceDirs.length, 2)

  // 3. Reject duplicate, non-existent, and sensitive system/home root paths
  await request('workspaces', { op: 'add', path: dirB }, 409)
  await request('workspaces', { op: 'add', path: join(root, 'does-not-exist') }, 400)
  await request('workspaces', { op: 'add', path: '/' }, 400)
  await request('workspaces', { op: 'add', path: homedir() }, 400)
  await request('workspaces', { op: 'add', path: '~/.ssh' }, 400)

  // 4. Delete default directory and verify it is NOT re-seeded on subsequent state requests
  await request('workspaces', { op: 'delete', id: state1.workspaceDirs[0].id })
  const state2 = await request('state')
  assert.equal(state2.workspaceDirs.length, 1)
  assert.equal(state2.workspaceDirs[0].path, dirB)
})

test('按对话独立挂载、多目录透传给 CLI 模型、变更目录重置会话以及删除目录级联清理', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-ws-thread-')))
  const dir1 = join(root, 'VaultOne')
  const dir2 = join(root, 'VaultTwo')
  await mkdir(dir1)
  await mkdir(dir2)
  t.after(() => rm(root, { recursive: true, force: true }))

  const { request, calls } = await setupApp(t, { defaultDir: dir1 })
  const { workspaceDirs } = await request('workspaces')
  const d1 = workspaceDirs[0]
  const { item: d2 } = await request('workspaces', {
    op: 'add',
    path: dir2,
    label: '项目二',
    isDefault: false,
  })

  // Thread 1 inherits default ([dir1])
  const thread = await request('threads', { title: '资料问答' })
  assert.equal(thread.workspaceDirIds, null)

  await request('chat', { text: '查一下资料', threadId: thread.id })
  assert.equal(calls.length, 1)
  assert.deepEqual(
    calls[0].sessionOptions.workspaceDirs.map((d) => d.path),
    [dir1],
  )

  // Bind both directories to this thread -> resets CLI session so CLI reopens with both roots
  const updated = await request(`threads/${thread.id}`, {
    op: 'setWorkspaces',
    workspaceDirIds: [d1.id, d2.id],
  })
  assert.deepEqual(updated.workspaceDirIds, [d1.id, d2.id])
  assert.equal(updated.cliSessionId, null)

  await request('chat', { text: '对比两个目录', threadId: thread.id })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].sessionOptions.sessionId, null)
  assert.deepEqual(
    calls[1].sessionOptions.workspaceDirs.map((d) => d.path),
    [dir1, dir2],
  )

  // Disable folders for this thread -> workspaceDirs omitted
  await request(`threads/${thread.id}`, { op: 'setWorkspaces', workspaceDirIds: [] })
  await request('chat', { text: '纯内部查询', threadId: thread.id })
  assert.equal(calls.length, 3)
  assert.equal(calls[2].sessionOptions.workspaceDirs, undefined)

  // Re-bind both, then delete d2 globally -> thread custom list drops d2 automatically
  await request(`threads/${thread.id}`, { op: 'setWorkspaces', workspaceDirIds: [d1.id, d2.id] })
  await request('workspaces', { op: 'delete', id: d2.id })
  const state = await request('state')
  const refreshedThread = state.threads.find((th) => th.id === thread.id)
  assert.deepEqual(refreshedThread.workspaceDirIds, [d1.id])
})

test('Antigravity CLI 与 Codex CLI 挂载多目录只读权限、工具路径校验与隔离', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-ws-cli-')))
  const dir1 = join(root, 'Docs1')
  const dir2 = join(root, 'Docs2')
  const outside = join(root, 'OutsideSecret')
  await mkdir(dir1)
  await mkdir(dir2)
  await mkdir(outside)
  const file1 = join(dir1, 'note.md')
  const fileOutside = join(outside, 'secret.txt')
  await writeFile(file1, 'hello from docs1')
  await writeFile(fileOutside, 'do not read')

  const fakeAgy = join(root, 'fake-agy.mjs')
  const captureAgy = join(root, 'agy-capture.json')
  const targetAgy = join(root, 'agy-target.txt')
  await writeFile(targetAgy, file1)
  await writeFile(
    fakeAgy,
    `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const settingsIdx = args.indexOf('--settings')
const settings = settingsIdx >= 0 ? JSON.parse(readFileSync(args[settingsIdx + 1], 'utf8')) : null
writeFileSync(${JSON.stringify(captureAgy)}, JSON.stringify({ args, settings, cwd: process.cwd() }))
const readPath = readFileSync(${JSON.stringify(targetAgy)}, 'utf8').trim()
console.log(JSON.stringify({ event: 'init', conversation_id: 'agy-ws-1' }))
console.log(JSON.stringify({
  event: 'step_update',
  step_update: { step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: readPath } } }
}))
console.log(JSON.stringify({
  event: 'result',
  result: { status: 'SUCCESS', conversation_id: 'agy-ws-1', structured_output: { summary: '已读取 note.md', actions: [] } }
}))
`,
    { mode: 0o755 },
  )
  await chmod(fakeAgy, 0o755)

  const fakeCodex = join(root, 'fake-codex.mjs')
  const captureCodex = join(root, 'codex-capture.json')
  await writeFile(
    fakeCodex,
    `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'login') {
  console.log('Logged in using ChatGPT')
  process.exit(0)
}
writeFileSync(${JSON.stringify(captureCodex)}, JSON.stringify({ args, cwd: process.cwd(), home: process.env.HOME }))
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'codex-ws-1' }))
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'ls', exit_code: 0 } }))
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: JSON.stringify({ summary: 'Codex 已查阅', actions: [] }) } }))
console.log(JSON.stringify({ type: 'turn.completed' }))
`,
    { mode: 0o755 },
  )
  await chmod(fakeCodex, 0o755)

  const prevAgy = process.env.AGY_BIN
  const prevCodex = process.env.CODEX_BIN
  const prevRead = process.env.TEST_AGY_READ_PATH
  process.env.AGY_BIN = fakeAgy
  process.env.CODEX_BIN = fakeCodex
  t.after(async () => {
    if (prevAgy === undefined) delete process.env.AGY_BIN
    else process.env.AGY_BIN = prevAgy
    if (prevCodex === undefined) delete process.env.CODEX_BIN
    else process.env.CODEX_BIN = prevCodex
    if (prevRead === undefined) delete process.env.TEST_AGY_READ_PATH
    else process.env.TEST_AGY_READ_PATH = prevRead
    await rm(root, { recursive: true, force: true })
  })

  const baseInput = { text: '帮我看看 note.md', now: '2026-12-19T10:00', timeZone: 'Asia/Shanghai' }
  const wsDirs = [
    { path: dir1, label: 'Docs1' },
    { path: dir2, label: 'Docs2' },
  ]

  // 1. Antigravity allows reading inside mounted dir1 and passes both --add-dir flags
  const agyRes = await generate(
    baseInput,
    { provider: 'agy', model: null, effort: 'low' },
    { persistSession: true, workspaceDirs: wsDirs },
  )
  assert.equal(agyRes.summary, '已读取 note.md')
  const agyCap = JSON.parse(await readFile(captureAgy, 'utf8'))
  assert.ok(agyCap.args.includes('--add-dir'))
  assert.ok(agyCap.args.includes(dir1))
  assert.ok(agyCap.args.includes(dir2))
  assert.ok(agyCap.settings.permissions.allow.includes(`read_file(${dir1}/*)`))
  assert.ok(agyCap.settings.permissions.allow.includes(`read_file(${dir2}/*)`))
  assert.ok(agyCap.settings.permissions.deny.includes('write_file(*)'))
  assert.ok(agyCap.settings.permissions.deny.includes('command(*)'))

  // 2. Antigravity REJECTS reading a file outside mounted dirs
  await writeFile(targetAgy, fileOutside)
  await assert.rejects(
    generate(
      baseInput,
      { provider: 'agy', model: null, effort: 'low' },
      { persistSession: true, workspaceDirs: wsDirs },
    ),
    (err) => err.code === 'agy_invalid',
  )
  await writeFile(targetAgy, file1)

  // 3. Codex uses primary workspace dir as cwd, keeps HOME isolated, enables read-only sandbox, and allows command_execution
  const codexRes = await generate(
    baseInput,
    { provider: 'codex', model: null, effort: 'low' },
    { persistSession: true, workspaceDirs: wsDirs },
  )
  assert.equal(codexRes.summary, 'Codex 已查阅')
  const codexCap = JSON.parse(await readFile(captureCodex, 'utf8'))
  assert.equal(codexCap.cwd, dir1)
  assert.notEqual(codexCap.home, dir1)
  assert.ok(codexCap.args.includes('sandbox_mode="read-only"'))
  assert.ok(codexCap.args.includes('shell_environment_policy.inherit="core"'))

  // 4. Codex WITHOUT workspaceDirs still rejects command_execution strictly
  await assert.rejects(
    generate(baseInput, { provider: 'codex', model: null, effort: 'low' }, { persistSession: true }),
    (err) => err.code === 'codex_invalid',
  )
})

test('默认挂载和自定义挂载变化只清理受影响的 CLI 会话，生成中不能删除正在使用的目录', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ss-workspace-reset-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { pool, request } = await setupApp(t)
  const dir = (await request('workspaces', { op: 'add', path: root, isDefault: false })).item
  const follows = await request('threads', { title: '默认' })
  const custom = await request('threads', { title: '自定义', workspaceDirIds: [dir.id] })
  const off = await request('threads', { title: '关闭', workspaceDirIds: [] })
  for (const th of [follows, custom, off]) await request('chat', { text: '读取本机资料', threadId: th.id })
  const sessions = async () => new Map((await request('state')).threads.map((t) => [t.id, t.cliSessionId]))
  const old = await sessions()
  await request('workspaces', { op: 'update', id: dir.id, isDefault: true })
  assert.equal((await sessions()).get(follows.id), null)
  assert.equal((await sessions()).get(custom.id), old.get(custom.id))
  await pool.query('INSERT INTO conversations(text, "threadId") VALUES (\'工作中\',$1)', [custom.id])
  await request('workspaces', { op: 'delete', id: dir.id }, 409)
  await pool.query("UPDATE conversations SET status='ready' WHERE status='generating'")
  await request('workspaces', { op: 'delete', id: dir.id })
  assert.equal((await sessions()).get(custom.id), null)
  assert.equal((await sessions()).get(off.id), old.get(off.id))
})

test('目录失联或被重定向时保留消息、停用旧模型会话，恢复后可从新会话重试', async (t) => {
  const { rename, symlink } = await import('node:fs/promises')
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ss-workspace-recover-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const folder = join(root, '资料')
  const moved = join(root, '原目录')
  const other = join(root, '未选目录')
  await mkdir(folder)
  await mkdir(other)
  const { request, calls } = await setupApp(t, { defaultDir: folder })
  const thread = await request('threads', { title: '资料核对' })
  const ask = (text) => request('chat', { text, threadId: thread.id })
  await ask('首次查看资料')
  await rename(folder, moved)
  const failed = await ask('再核对本地资料')
  assert.equal(failed.status, 'failed')
  assert.equal(failed.text, '再核对本地资料')
  assert.match(failed.error, /资料目录.*重新|挂载.*重试/)
  assert.equal(calls.length, 1)
  assert.deepEqual((await request('state')).threads.find((t) => t.id === thread.id).cliSessions, {})
  await symlink(other, folder)
  assert.equal((await ask('再查一次')).status, 'failed')
  assert.equal(calls.length, 1)
  await rm(folder)
  await rename(moved, folder)
  assert.equal((await ask('恢复后重试')).status, 'ready')
  assert.equal(calls[1].sessionOptions.sessionId, null)
  assert.deepEqual(
    calls[1].sessionOptions.workspaceDirs.map((d) => d.path),
    [folder],
  )
})

test('添加并挂载目录为同一次操作，冲突与忙碌时不会留下额外的全局目录', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ss-workspace-bind-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const incoming = join(root, '挂载')
  await mkdir(incoming)
  const { pool, request } = await setupApp(t)
  const thread = await request('threads', { title: '自定义', workspaceDirIds: [] })
  const add = {
    op: 'add',
    path: incoming,
    isDefault: false,
    bindThreadId: thread.id,
    previousWorkspaceDirIds: [],
  }
  await pool.query('INSERT INTO conversations(text,"threadId") VALUES ($1,$2)', ['生成中', thread.id])
  await request('workspaces', add, 409)
  assert.equal((await request('workspaces')).workspaceDirs.length, 0)
  await pool.query("UPDATE conversations SET status='ready'")
  const { item } = await request('workspaces', add)
  assert.deepEqual((await request('state')).threads[0].workspaceDirIds, [item.id])
  await request(
    'threads/' + thread.id,
    { op: 'setWorkspaces', workspaceDirIds: null, previousWorkspaceDirIds: [] },
    409,
  )
  await request('workspaces', { op: 'update', id: item.id, isDefault: 'false' }, 400)
  await request('workspaces', { op: 'update', id: item.id, revision: item.revision, isDefault: true })
  await request('workspaces', { op: 'delete', id: item.id, revision: item.revision }, 409)
  assert.equal((await request('workspaces')).workspaceDirs[0].isDefault, true)
})
