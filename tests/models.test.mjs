import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { appFor } from '../server/app.mjs'
import { connect, migrate, one } from '../server/db.mjs'
import { providers } from '../shared/providers.mjs'
import { fixture } from './fixture.mjs'

const catalogByProvider = {
  codex: [
    { id: 'test-a', label: 'A', efforts: ['low', 'high'], defaultEffort: 'low' },
    { id: 'test-b', label: 'B', efforts: ['medium'], defaultEffort: 'medium' },
  ],
  agy: [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: null },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator', efforts: [], defaultEffort: null },
  ],
}
const initial = { provider: 'codex', model: null, effort: 'low' }
const saved = { provider: 'codex', model: 'test-a', effort: 'high' }
const savedAgy = { provider: 'agy', model: 'gemini-4-neon', effort: 'low' }
const temporary = { provider: 'codex', model: 'test-b', effort: 'medium' }
const temporaryAgy = { provider: 'agy', model: 'gemini-pro-orchestrator', effort: null }

async function start(pool) {
  const calls = []
  const app = appFor(pool, {
    listModels: async (provider = 'codex') => structuredClone(catalogByProvider[provider] || []),
    model: async (input, selection) => {
      calls.push({ text: input.text, selection })
      return { summary: '仅查询', actions: [] }
    },
    tagger: async (input, selection) => {
      calls.push({ title: input.title, selection })
      return ['天文']
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const request = async (path, body, status = 200) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    assert.equal(response.status, status, path + ' ' + JSON.stringify(body) + ' → ' + text)
    const data = JSON.parse(text)
    if (status >= 400) assert.ok(data.error)
    return data
  }
  return {
    calls,
    request,
    stop: async () => {
      if (server.listening) await server[Symbol.asyncDispose]()
    },
  }
}

async function setup(t) {
  const { pool, close } = await fixture()
  let server
  t.after(async () => {
    try {
      await server?.stop()
    } finally {
      await close()
    }
  })
  server = await start(pool)
  return { pool, ...server }
}

// A fresh JS runtime and connection pool rule out process-local or connection-local defaults.
if (!isMainThread) {
  assert.match(workerData.database, /^ss_test_[a-f0-9]{32}$/)
  const pool = connect(workerData.database)
  try {
    await migrate(pool)
    const server = await start(pool)
    try {
      const settings = await server.request('models')
      const state = await server.request('state')
      await server.request('chat', { text: '今天有哪些安排？' })
      parentPort.postMessage({ settings, defaults: state.defaults, calls: server.calls })
    } finally {
      await server.stop()
    }
  } finally {
    await pool.end()
  }
} else {
  test('模型列表和初始值可读，切换引擎并保存后重启服务仍可回读并用于对话', async (t) => {
    const { pool, request, stop } = await setup(t)
    const { database } = await one(pool, 'SELECT current_database() AS database')
    assert.deepEqual(await request('models'), {
      provider: 'codex',
      providers,
      models: catalogByProvider.codex,
      autoEfforts: [],
      defaults: initial,
    })
    assert.deepEqual((await request('state')).defaults, initial)
    assert.deepEqual(await request('models?provider=agy'), {
      provider: 'agy',
      providers,
      models: catalogByProvider.agy,
      autoEfforts: [],
      defaults: initial,
    })
    assert.deepEqual(await request('models', savedAgy), {
      provider: 'agy',
      providers,
      models: catalogByProvider.agy,
      autoEfforts: [],
      defaults: savedAgy,
    })
    assert.deepEqual((await request('state')).defaults, savedAgy)
    await stop()

    const worker = new Worker(new URL(import.meta.url), { workerData: { database } })
    let result
    worker.once('message', (message) => {
      result = message
    })
    const [exitCode] = await once(worker, 'exit')
    assert.equal(exitCode, 0)
    assert.deepEqual(result, {
      settings: {
        provider: 'agy',
        providers,
        models: catalogByProvider.agy,
        autoEfforts: [],
        defaults: savedAgy,
      },
      defaults: savedAgy,
      calls: [{ text: '今天有哪些安排？', selection: savedAgy }],
    })
  })

  test('单轮跨引擎覆盖只作用于该轮，下一轮对话和记忆标签仍使用已保存的模型与强度', async (t) => {
    const { request, calls } = await setup(t)
    await request('models', saved)
    await request('chat', { text: '查询观星时间', selection: temporaryAgy })
    await request('chat', { text: '查询观星地点' })
    assert.deepEqual(await request('tags', { title: '喜欢观星' }), ['天文'])
    assert.deepEqual(calls, [
      { text: '查询观星时间', selection: temporaryAgy },
      { text: '查询观星地点', selection: saved },
      { title: '喜欢观星', selection: saved },
    ])
    assert.deepEqual((await request('models')).defaults, saved)
    assert.deepEqual((await request('state')).defaults, saved)
  })

  test('拒绝未知引擎、未知模型、不支持的推理强度和非法参数，不改默认也不调用模型', async (t) => {
    const { request, calls } = await setup(t)
    await request('models', saved)
    await request('models?provider=unknown', undefined, 400)
    for (const selection of [
      { provider: 'unknown', model: null, effort: null },
      { provider: 'agy', model: 'test-a', effort: 'low' },
      { provider: 'agy', model: 'gemini-pro-orchestrator', effort: 'low' },
      { model: 'test-unknown', effort: 'low' },
      { model: 'test-a', effort: 'medium' },
      { model: 'test-b', effort: 'high' },
      { model: 'test-a', effort: 'invalid' },
      { model: ['test-a'], effort: 'low' },
      { model: 'test-a', effort: 3 },
      { model: 'test-a', effort: 'low', extra: true },
      {},
    ]) {
      await request('models', selection, 400)
      await request('chat', { text: '查询星图', selection }, 400)
    }
    assert.deepEqual(calls, [])
    assert.deepEqual((await request('models')).defaults, saved)
    assert.deepEqual((await request('state')).defaults, saved)
  })

  test('恢复初始值后对话和自动标签均使用 Codex CLI 默认模型与低推理强度', async (t) => {
    const { request, calls } = await setup(t)
    await request('models', temporary)
    assert.deepEqual(await request('models', initial), {
      provider: 'codex',
      providers,
      models: catalogByProvider.codex,
      autoEfforts: [],
      defaults: initial,
    })
    assert.deepEqual((await request('state')).defaults, initial)
    await request('chat', { text: '查询天象' })
    await request('tags', { title: '偏爱流星雨' })
    assert.deepEqual(calls, [
      { text: '查询天象', selection: initial },
      { title: '偏爱流星雨', selection: initial },
    ])
  })
}
