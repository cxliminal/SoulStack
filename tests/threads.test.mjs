import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { appFor } from '../server/app.mjs'
import { generate } from '../server/codex.mjs'
import { fixture } from './fixture.mjs'

const baseInput = {
  text: '咱们现在有哪些项目啊',
  now: '2026-12-18 10:30',
  timeZone: 'Asia/Shanghai',
  records: [],
  memories: [],
  tags: [],
}

async function setupServer(t, { model } = {}) {
  const { pool, close } = await fixture()
  const calls = []
  const app = appFor(pool, {
    listModels: async (provider = 'codex') =>
      provider === 'agy'
        ? [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'high'], defaultEffort: null }]
        : [{ id: 'gpt-5', label: 'GPT-5', efforts: ['low', 'high'], defaultEffort: 'low' }],
    model:
      model ||
      (async (input, selection, sessionOptions) => {
        calls.push({ text: input.text, selection, sessionOptions })
        const provider = selection?.provider || 'codex'
        const sid = sessionOptions?.sessionId || `${provider}-sess-${calls.length}`
        if (input.text.includes('新建待办')) {
          return {
            summary: '建议新建待办',
            sessionId: sid,
            actions: [
              {
                kind: 'task',
                op: 'create',
                targetId: null,
                evidence: input.text,
                dependsOn: null,
                changes: { title: '整理周报' },
              },
            ],
          }
        }
        return { summary: '已收到：' + input.text, sessionId: sid, actions: [] }
      }),
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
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
  t.after(async () => {
    if (server.listening) await server[Symbol.asyncDispose]()
    await close()
  })
  return { pool, calls, request }
}

test('对话管理：创建、独立会话续聊、重命名、重置会话、阻止删除含待审批对话并支持安全归档', async (t) => {
  const { calls, request } = await setupServer(t)

  const t1 = await request('threads', { provider: 'agy' })
  assert.equal(t1.title, '新对话')
  assert.equal(t1.provider, 'agy')
  assert.equal(t1.cliSessionId, null)

  const t2 = await request('threads', { title: '工作安排', provider: 'codex' })
  assert.equal(t2.title, '工作安排')

  // Turn 1 in thread 1 (agy) establishes session ID and auto-titles thread 1.
  const turn1 = await request('chat', {
    text: '咱们现在有哪些项目啊',
    threadId: t1.id,
    selection: { provider: 'agy', model: 'gemini-4-neon', effort: 'low' },
  })
  assert.equal(turn1.threadId, t1.id)
  assert.equal(calls[0].sessionOptions.persistSession, true)
  assert.equal(calls[0].sessionOptions.sessionId, null)

  // Turn 2 in thread 1 automatically passes the saved agy session ID.
  await request('chat', {
    text: '你上一轮是怎么处理的？',
    threadId: t1.id,
    selection: { provider: 'agy', model: 'gemini-4-neon', effort: 'low' },
  })
  assert.equal(calls[1].sessionOptions.sessionId, 'agy-sess-1')

  // Turn 1 in thread 2 is completely isolated with its own fresh Codex session.
  await request('chat', {
    text: '新建待办：整理周报',
    threadId: t2.id,
    selection: { provider: 'codex', model: 'gpt-5', effort: 'low' },
  })
  assert.equal(calls[2].sessionOptions.sessionId, null)

  // State reflects both threads with distinct session IDs and auto-title on t1.
  const state = await request('state')
  const st1 = state.threads.find((x) => x.id === t1.id)
  const st2 = state.threads.find((x) => x.id === t2.id)
  assert.equal(st1.title, '咱们现在有哪些项目啊')
  assert.equal(st1.cliSessionId, 'agy-sess-1')
  assert.equal(st1.turnCount, 2)
  assert.equal(st2.cliSessionId, 'codex-sess-3')
  assert.equal(st2.pendingCount, 1)

  // Rename thread 1.
  const renamed = await request('threads/' + t1.id, { op: 'rename', title: '项目复盘' })
  assert.equal(renamed.title, '项目复盘')

  // Reset thread 1's CLI session -> next turn starts fresh.
  const reset = await request('threads/' + t1.id, { op: 'reset' })
  assert.equal(reset.cliSessionId, null)
  await request('chat', {
    text: '重新开始聊',
    threadId: t1.id,
    selection: { provider: 'agy', model: 'gemini-4-neon', effort: 'low' },
  })
  assert.equal(calls[3].sessionOptions.sessionId, null)

  // Deleting thread 2 with a pending proposal is blocked (409).
  await request('threads/' + t2.id, { op: 'delete' }, 409)

  // Deleting thread 1 (no pending proposals) archives it cleanly from the active list.
  const deleted = await request('threads/' + t1.id, { op: 'delete' })
  assert.equal(deleted.deleted, true)
  const afterDelete = await request('state')
  assert.ok(!afterDelete.threads.some((x) => x.id === t1.id))
})

test('Codex CLI 持久化会话与 codex exec resume 传参正确，并捕获 thread_id', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'soulstack-codex-resume-'))
  const bin = join(root, 'codex')
  const log = join(root, 'log.json')
  const original = { ...process.env }
  process.env.CODEX_BIN = bin
  process.env.CODEX_HOME = root
  process.env.CODEX_TIMEOUT_MS = '5000'
  t.after(async () => {
    for (const key of ['CODEX_BIN', 'CODEX_HOME', 'CODEX_TIMEOUT_MS']) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
    await rm(root, { recursive: true, force: true })
  })

  await writeFile(
    bin,
    `#!${process.execPath}
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    if (args[0] === 'login') {
      console.error('Logged in using ChatGPT')
      process.exit(0)
    }
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args }))
    console.log(JSON.stringify({ type: 'thread.started', thread_id: '019a-codex-thread' }))
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ summary: '好的', actions: [] }) } }))
    console.log(JSON.stringify({ type: 'turn.completed' }))
  `,
    { mode: 0o700 },
  )

  // Turn 1 with persistSession: true omits --ephemeral and returns sessionId.
  const turn1 = await generate(
    baseInput,
    { provider: 'codex', model: null, effort: 'low' },
    { persistSession: true },
  )
  assert.equal(turn1.sessionId, '019a-codex-thread')
  const call1 = JSON.parse(await readFile(log, 'utf8'))
  assert.equal(call1.args[0], 'exec')
  assert.notEqual(call1.args[1], 'resume')
  assert.ok(!call1.args.includes('--ephemeral'))

  // Turn 2 with sessionId invokes `codex exec resume ... <sessionId> -`.
  const turn2 = await generate(
    baseInput,
    { provider: 'codex', model: null, effort: 'low' },
    { persistSession: true, sessionId: '019a-codex-thread' },
  )
  assert.equal(turn2.sessionId, '019a-codex-thread')
  const call2 = JSON.parse(await readFile(log, 'utf8'))
  assert.equal(call2.args[0], 'exec')
  assert.equal(call2.args[1], 'resume')
  assert.ok(!call2.args.includes('--ephemeral'))
  assert.equal(call2.args.at(-2), '019a-codex-thread')
  assert.equal(call2.args.at(-1), '-')
})

test('Antigravity CLI 会话续聊传 --conversation 并捕获 conversation_id，无效会话报错清晰', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'soulstack-agy-resume-'))
  const bin = join(root, 'agy')
  const log = join(root, 'log.json')
  const original = { ...process.env }
  process.env.AGY_BIN = bin
  process.env.AGY_HOME = root
  process.env.AGY_TIMEOUT_MS = '5000'
  t.after(async () => {
    for (const key of ['AGY_BIN', 'AGY_HOME', 'AGY_TIMEOUT_MS']) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
    await rm(root, { recursive: true, force: true })
  })

  await writeFile(
    bin,
    `#!${process.execPath}
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args }))
    if (args.includes('expired-conv')) {
      console.error('conversation not found')
      process.exit(1)
    }
    console.log(JSON.stringify({ event: 'init', conversation_id: 'agy-conv-42', init: {} }))
    console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'agy-conv-42', status: 'SUCCESS', structured_output: { summary: '记得', actions: [] } } }))
  `,
    { mode: 0o700 },
  )

  const turn1 = await generate(
    baseInput,
    { provider: 'agy', model: 'gemini-4-neon', effort: 'low' },
    { persistSession: true },
  )
  assert.equal(turn1.sessionId, 'agy-conv-42')
  const call1 = JSON.parse(await readFile(log, 'utf8'))
  assert.ok(!call1.args.includes('--conversation'))

  const turn2 = await generate(
    baseInput,
    { provider: 'agy', model: 'gemini-4-neon', effort: 'low' },
    { persistSession: true, sessionId: 'agy-conv-42' },
  )
  assert.equal(turn2.sessionId, 'agy-conv-42')
  const call2 = JSON.parse(await readFile(log, 'utf8'))
  assert.equal(call2.args[call2.args.indexOf('--conversation') + 1], 'agy-conv-42')

  await assert.rejects(
    generate(
      baseInput,
      { provider: 'agy', model: 'gemini-4-neon', effort: 'low' },
      { sessionId: 'expired-conv' },
    ),
    { code: 'agy_session' },
  )
})

test('同一会话生成期间阻止并发续聊、重置、换目录和删除，失败重试不创建空白分组', async (t) => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const { pool, request } = await setupServer(t, {
    model: async () => {
      started.resolve()
      await finish.promise
      return { summary: '已收到', actions: [], sessionId: 'keep-this-session' }
    },
  })
  const thread = await request('threads', { title: '正在使用' })
  const generating = request('chat', { text: '整理现有内容', threadId: thread.id })
  await started.promise
  try {
    for (const op of ['reset', 'delete', 'setWorkspaces'])
      await request('threads/' + thread.id, { op, workspaceDirIds: [] }, 409)
    await request('chat', { text: '第二条消息', threadId: thread.id }, 409)
    await request('threads/' + thread.id, { op: 'rename', title: '生成中改名' })
  } finally {
    finish.resolve()
    await generating
  }
  const state = await request('state')
  assert.equal(state.threads[0].title, '生成中改名')
  assert.equal(state.threads[0].cliSessionId, 'keep-this-session')
  await request('chat', { text: '附件重试', reuseFrom: 'e27c03a1-cafb-4806-ae79-0e33711d1745' }, 404)
  assert.equal((await pool.query('SELECT count(*)::int n FROM chat_threads')).rows[0].n, 1)
  await request('threads/' + thread.id, { op: 'delete' })
  assert.equal((await request('state')).conversations.length, 0)
})
