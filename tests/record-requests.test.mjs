import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { recordWriter } from '../client/record-requests.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  const server = appFor(pool, { listModels: async () => [] }).listen(0, '127.0.0.1')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await close()
  })
  await once(server, 'listening')
  const api = 'http://127.0.0.1:' + server.address().port + '/api/'
  const post = async (payload, bytes = null) => {
    const headers = { 'X-Soul-Stack': 'local' }
    let body
    if (bytes) {
      body = new FormData()
      body.append('payload', JSON.stringify({ ...payload, paths: ['资料/核对.txt'] }))
      body.append('files', new Blob([bytes]), 'part-0')
    } else {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(payload)
    }
    const res = await fetch(api + 'records', { method: 'POST', headers, body })
    const json = await res.json()
    if (!res.ok) throw Object.assign(new Error(json.error), { status: res.status })
    return json
  }
  const lookup = async (id) => {
    const res = await fetch(api + 'record-requests/' + id)
    assert.equal(res.status, 200)
    return res.json()
  }
  return { pool, post, lookup }
}
const payload = { kind: 'task', op: 'create', changes: { title: '核对原件', priority: 'high' } }

test('手动写入回执按请求编号去重，重发同一笔含附件提交不重复落库，篡改内容拒绝', async (t) => {
  const { pool, post, lookup } = await setup(t)
  const requestId = randomUUID()
  const data = { ...payload, requestId }
  assert.equal(await lookup(requestId), null)
  const [a, b] = await Promise.all([
    post(data, 'first'),
    post({ ...data, changes: { priority: 'high', title: '核对原件' } }, 'first'),
  ])
  assert.equal(a.record.id, b.record.id)
  assert.deepEqual(a.receipt, b.receipt)
  assert.deepEqual((await lookup(requestId)).record, a.record)
  assert.equal(a.record.attachments.length, 1)
  await assert.rejects(post(data, 'other'), { status: 409 })
  await assert.rejects(post(data), { status: 409 })
  await assert.rejects(post({ ...payload, requestId: 'bad' }), { status: 400 })
  assert.equal((await pool.query('SELECT * FROM tasks')).rowCount, 1)
  assert.equal((await pool.query('SELECT * FROM receipts')).rowCount, 1)
  const intentional = await post({ ...data, requestId: randomUUID() })
  assert.notEqual(intentional.record.id, a.record.id)
  const update = {
    requestId: randomUUID(),
    kind: 'task',
    id: a.record.id,
    version: 1,
    op: 'update',
    changes: { title: '完成核对' },
  }
  const result = await post(update)
  assert.deepEqual((await post(update)).receipt, result.receipt)
  assert.equal(result.record.version, 2)
  await assert.rejects(post({ ...update, requestId: randomUUID() }), { status: 409 })
})

test('已提交但响应丢失时只读找回回执，离线重试沿用请求编号，成功后相同内容可另建', async (t) => {
  const { pool, post, lookup } = await setup(t)
  const write = recordWriter(lookup)
  let posts = 0
  const lost = async (data) => {
    posts++
    await post(data)
    throw new TypeError('断开')
  }
  const [a, b] = await Promise.all([write(payload, [], lost), write(payload, [], lost)])
  assert.equal(a.receipt.id, b.receipt.id)
  assert.equal(posts, 1)
  const c = await write(payload, [], post)
  assert.notEqual(a.record.id, c.record.id)
  let offline = true
  const retry = recordWriter(async (id) => {
    if (offline) throw new Error('offline')
    return lookup(id)
  })
  await assert.rejects(retry(payload, [], lost), /回执|未确认/)
  offline = false
  await retry(payload, [], post)
  assert.equal((await pool.query('SELECT * FROM tasks')).rowCount, 3)
})

test('回执查询不掩盖服务端校验，文件改动与纯文本重试分开，旧请求不会占用新内容', async () => {
  let lookups = 0
  const write = recordWriter(async () => {
    lookups++
    return null
  })
  await assert.rejects(
    write(payload, [], async () => {
      throw Object.assign(new Error('版本变化'), { status: 409 })
    }),
    /版本变化/,
  )
  assert.equal(lookups, 0)
  const keys = []
  const lost = async (data) => {
    keys.push(data.requestId)
    throw new Error('offline')
  }
  const item = { path: 'a.txt', file: new Blob(['1']) }
  for (const file of [item, item, { ...item, file: new Blob(['2']) }])
    await assert.rejects(write(payload, [file], lost))
  assert.equal(keys[0], keys[1])
  assert.notEqual(keys[0], keys[2])
})

test('HTTP 成功但回执残缺时用同一编号查询，既不报告假成功也不重复写入', async () => {
  for (const response of [null, { error: '代理返回的错误页面' }, { receipt: {} }]) {
    let savedId
    let lookups = 0
    const write = recordWriter(async (id) => {
      lookups++
      assert.equal(id, savedId)
      return { receipt: { id: 'confirmed' } }
    })
    const result = await write(payload, [], async ({ requestId }) => {
      assert.equal(savedId, undefined)
      savedId = requestId
      return response
    })
    assert.equal(result.receipt.id, 'confirmed')
    assert.equal(lookups, 1)
  }
})
