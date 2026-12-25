import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  const root = await mkdtemp(join(tmpdir(), 'soulstack-native-chat-'))
  const bin = join(root, 'codex-fake')
  await writeFile(bin, `#!/usr/bin/env node
const readline = require('readline')
const rl = readline.createInterface({ input: process.stdin })
let thread = 'thr_fake', turn = 'turn_fake', approval = false
const out = (x) => process.stdout.write(JSON.stringify(x) + '\\n')
rl.on('line', (line) => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.method === 'initialize') return out({ jsonrpc: '2.0', id: m.id, result: { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'macos', platformOs: 'macos' } })
  if (m.method === 'initialized') return
  if (m.method === 'thread/start') return out({ jsonrpc: '2.0', id: m.id, result: { thread: { id: thread }, model: 'fake-model', reasoningEffort: 'low', cwd: process.cwd(), approvalPolicy: 'on-request', sandbox: { type: 'workspace-write' } } })
  if (m.method === 'thread/resume') return out({ jsonrpc: '2.0', id: m.id, result: { thread: { id: m.params.threadId }, model: 'fake-model', reasoningEffort: 'low', cwd: process.cwd(), approvalPolicy: 'on-request', sandbox: { type: 'workspace-write' } } })
  if (m.method === 'thread/shellCommand') {
    const shell = 'shell_' + Date.now()
    const command = m.params.command
    out({ jsonrpc: '2.0', id: m.id, result: {} })
    setTimeout(() => {
      out({ method: 'turn/started', params: { threadId: thread, turn: { id: shell, status: 'inProgress' } } })
      out({ method: 'item/started', params: { threadId: thread, turnId: shell, item: { type: 'commandExecution', id: 'shell-cmd', command, cwd: process.cwd(), status: 'inProgress' } } })
      out({ method: 'item/commandExecution/outputDelta', params: { threadId: thread, turnId: shell, itemId: 'shell-cmd', delta: 'shell output' } })
      out({ method: 'item/completed', params: { threadId: thread, turnId: shell, item: { type: 'commandExecution', id: 'shell-cmd', command, cwd: process.cwd(), status: 'completed', aggregatedOutput: 'shell output', exitCode: 0 } } })
      out({ method: 'turn/completed', params: { threadId: thread, turn: { id: shell, status: 'completed', items: [] } } })
    }, 5)
    return
  }
  if (m.method === 'turn/start') {
    setTimeout(() => {
      out({ method: 'turn/started', params: { threadId: thread, turn: { id: turn } } })
      out({ method: 'item/started', params: { threadId: thread, turnId: turn, item: { type: 'commandExecution', id: 'cmd', command: 'echo native', cwd: process.cwd(), status: 'inProgress' } } })
      approval = true
      out({ jsonrpc: '2.0', id: 'approval', method: 'item/commandExecution/requestApproval', params: { kind: 'command', threadId: thread, turnId: turn, itemId: 'cmd', startedAtMs: Date.now(), command: 'echo native', cwd: process.cwd(), availableDecisions: ['decline','accept'] } })
    }, 5)
    return out({ jsonrpc: '2.0', id: m.id, result: { turn: { id: turn, status: 'inProgress' } } })
  }
  if (m.id === 'approval') {
    approval = false
    out({ method: 'item/commandExecution/outputDelta', params: { threadId: thread, turnId: turn, itemId: 'cmd', delta: 'native output' } })
    out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'commandExecution', id: 'cmd', command: 'echo native', cwd: process.cwd(), status: 'completed', aggregatedOutput: 'native output', exitCode: 0 } } })
    out({ method: 'item/started', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: 'msg', text: '', phase: 'final_answer' } } })
    out({ method: 'item/agentMessage/delta', params: { threadId: thread, turnId: turn, itemId: 'msg', delta: '原生图形回复' } })
    out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: 'msg', text: '原生图形回复', phase: 'final_answer', status: 'completed' } } })
    return out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', items: [] } } })
  }
  if (m.method === 'turn/interrupt') return out({ jsonrpc: '2.0', id: m.id, result: {} })
})
`, { mode: 0o700 })
  const previous = process.env.CODEX_BIN
  process.env.CODEX_BIN = bin
  const app = appFor(pool, { listModels: async () => [{ id: 'fake-model', label: 'Fake', efforts: ['low'], defaultEffort: 'low' }] })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const request = async (path, body, status = 200) => {
    const response = await fetch(origin + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Soul-Stack': 'local' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const value = await response.json()
    assert.equal(response.status, status, path + ' · ' + JSON.stringify(value))
    return value
  }
  t.after(async () => {
    await app.locals.closeAgents()
    await server[Symbol.asyncDispose]()
    await close()
    await rm(root, { recursive: true, force: true })
    if (previous === undefined) delete process.env.CODEX_BIN
    else process.env.CODEX_BIN = previous
  })
  return { request }
}

test('原生 Agent 使用图形消息、进度和审批，不打开终端', async (t) => {
  const { request } = await setup(t)
  const thread = await request('threads', { agentMode: 'native', workspaceDirIds: [] })
  const body = {
    threadId: thread.id, agentEpoch: thread.agentEpoch, dirId: null,
    selection: { provider: 'codex', model: 'fake-model', effort: 'low' }, acknowledge: true,
    text: '运行一个安全检查', access: 'workspace', operation: 'message',
  }
  const turn = await request('agent/native/send', body)
  assert.equal(turn.status, 'generating')
  let state
  for (let i = 0; i < 30; i++) {
    state = await request('agent/native/status', { threadId: thread.id, agentEpoch: thread.agentEpoch, turnId: turn.id, version: 0 })
    if (state.pending?.length) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(state.pending.length, 1)
  const pending = state.pending[0]
  assert.match(pending.title, /运行/)
  assert.deepEqual(pending.actions?.map((item) => item.label), ['拒绝', '允许这一次'])
  await request('agent/native/decide', { threadId: thread.id, agentEpoch: thread.agentEpoch, turnId: turn.id, requestId: pending.id, choice: 'accept' })
  for (let i = 0; i < 40; i++) {
    const current = await request('agent/native/status', { threadId: thread.id, agentEpoch: thread.agentEpoch, turnId: turn.id, version: 0 })
    if (current.content?.items?.some((item) => item.type === 'message')) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  let snapshot, saved
  for (let i = 0; i < 50; i++) {
    snapshot = await request('state')
    saved = snapshot.conversations.find((item) => item.id === turn.id)
    if (saved?.status !== 'generating') break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(saved.status, 'ready')
  assert.equal(saved.summary, '原生图形回复')
  assert.equal(saved.nativeInfo.hasDiff, false)
  assert.match(JSON.stringify(saved.nativeInfo), /native output/)
})

test('原生 Agent 的 $ 命令通过 Codex shellCommand 执行并保存图形结果', async (t) => {
  const { request } = await setup(t)
  const thread = await request('threads', { agentMode: 'native', workspaceDirIds: [] })
  const body = {
    threadId: thread.id, agentEpoch: thread.agentEpoch, dirId: null,
    selection: { provider: 'codex', model: 'fake-model', effort: 'low' }, acknowledge: true,
    text: '$ printf shell-test', access: 'workspace', operation: 'shell',
  }
  const turn = await request('agent/native/send', body)
  assert.equal(turn.status, 'generating')
  let snapshot, saved
  for (let i = 0; i < 80; i++) {
    snapshot = await request('state')
    saved = snapshot.conversations.find((item) => item.id === turn.id)
    if (saved?.status !== 'generating') break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.equal(saved.status, 'ready')
  assert.match(JSON.stringify(saved.nativeInfo), /shell output/)
  assert.match(JSON.stringify(saved.nativeInfo), /printf shell-test/)
})

test('结束原生会话会先停止当前回合，再允许重置上下文', async (t) => {
  const { request } = await setup(t)
  const thread = await request('threads', { agentMode: 'native', workspaceDirIds: [] })
  const body = {
    threadId: thread.id, agentEpoch: thread.agentEpoch, dirId: null,
    selection: { provider: 'codex', model: 'fake-model', effort: 'low' }, acknowledge: true,
    text: '测试结束会话', access: 'workspace', operation: 'message',
  }
  const turn = await request('agent/native/send', body)
  for (let i = 0; i < 30; i++) {
    const current = await request('agent/native/status', { threadId: thread.id, agentEpoch: thread.agentEpoch, turnId: turn.id, version: 0 })
    if (current.pending?.length) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  await request('agent/native/cancel', { threadId: thread.id, agentEpoch: thread.agentEpoch, turnId: turn.id })
  let snapshot
  for (let i = 0; i < 60; i++) {
    snapshot = await request('state')
    const saved = snapshot.conversations.find((item) => item.id === turn.id)
    if (saved?.status !== 'generating' && snapshot.threads.find((item) => item.id === thread.id)?.nativeActive === false) break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  const saved = snapshot.conversations.find((item) => item.id === turn.id)
  assert.equal(saved.status, 'failed')
  assert.equal(snapshot.threads.find((item) => item.id === thread.id)?.nativeActive, false)
  const reset = await request('threads/' + thread.id, { op: 'reset' })
  assert.notEqual(reset.agentEpoch, thread.agentEpoch)
  assert.equal(reset.cliSessionId, null)
})
