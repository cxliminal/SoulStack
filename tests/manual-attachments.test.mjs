import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { appFor } from '../server/app.mjs'
import { one, migrate } from '../server/db.mjs'
import { fixture } from './fixture.mjs'

const checklist = { path: '布展/白天/清单.txt', data: Buffer.from('白天的展板放在门口') }
const night = { path: '布展/夜间/清单.txt', data: Buffer.from('闭展后关灯') }
const local = { path: '布展/.env', data: Buffer.from('DUMMY=fixture-only') }
const binary = { path: '色卡.bin', data: Buffer.from([0, 255, 0, 127, 129]) }
const create = (title = '核对展板') => ({ kind: 'task', op: 'create', changes: { title } })
const edit = ({ kind, id, version }, removeAttachmentIds = [], changes = {}) => ({
  kind,
  op: 'update',
  id,
  version,
  changes,
  removeAttachmentIds,
})
const paths = (record) => (record.attachments ?? []).map((f) => f.path)

function upload(payload, files) {
  const body = new FormData()
  body.set('payload', JSON.stringify({ paths: files.map((f) => f.path), ...payload }))
  for (const [i, file] of files.entries()) body.append('files', new Blob([file.data]), 'part-' + i)
  return body
}

async function setup(t) {
  const { pool, close } = await fixture()
  const inputs = []
  const app = appFor(pool, {
    listModels: async () => [],
    model: async (input) => {
      inputs.push(input)
      const actions = input.text.includes('创建')
        ? ['核对展板', '布置灯光'].map((title) => ({
            kind: 'task',
            op: 'create',
            targetId: null,
            evidence: input.text,
            changes: { title },
            attachmentIndexes: [0],
          }))
        : input.text.includes('重新关联')
          ? [
              {
                kind: 'task',
                op: 'attach',
                targetId: input.records[0].id,
                evidence: input.text,
                changes: {},
                attachmentIndexes: [0],
              },
            ]
          : []
      return { summary: '请确认', actions }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(async () => {
    try {
      await server[Symbol.asyncDispose]()
    } finally {
      await close()
    }
  })
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  const raw = async (path, body, local = true) => {
    const headers = local ? { 'X-Soul-Stack': 'local' } : {}
    if (body && !(body instanceof FormData)) {
      body = JSON.stringify(body)
      headers['Content-Type'] = 'application/json'
    }
    return fetch(base + path, { method: body ? 'POST' : 'GET', body, headers })
  }
  const request = async (path, body, status = 200) => {
    const response = await raw(path, body)
    const data = await response.json()
    assert.equal(response.status, status, data.error)
    return data
  }
  const state = () => request('state')
  const save = (payload, files, status) =>
    request('records', files ? upload(payload, files) : payload, status)
  const readRecord = async (id) => (await state()).records.find((r) => r.id === id)
  const count = async () => (await one(pool, 'SELECT count(*)::int AS n FROM attachments')).n
  return { pool, inputs, raw, request, state, readRecord, save, count }
}

test('手动新建、替换和追加附件，字段、版本及回执同步更新，后续对话不包含手动文件', async (t) => {
  const { save, inputs, state, readRecord, request, raw } = await setup(t)
  const first = await save(create(), [checklist, binary, local])
  assert.equal(first.receipt.actor, 'manual')
  assert.deepEqual(paths(first.record), [checklist.path, binary.path, local.path])
  assert.deepEqual(await readRecord(first.record.id), first.record)
  for (const [i, file] of first.record.attachments.entries()) {
    const source = [checklist, binary, local][i]
    assert.equal(file.size, source.data.length)
    assert.equal(file.proposalId, null)
    const download = await raw('attachments/' + file.id)
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), source.data)
  }
  const second = await save(edit(first.record, [first.record.attachments[0].id], { priority: 'high' }), [
    night,
  ])
  assert.equal(second.record.priority, 'high')
  assert.equal(second.record.version, 2)
  assert.deepEqual(paths(second.record), [binary.path, local.path, night.path])
  const snap = await request('receipts/' + second.receipt.id)
  assert.deepEqual(snap.before, first.record)
  assert.deepEqual(snap.after, second.record)
  assert.equal(JSON.stringify(snap).includes(local.data.toString()), false)
  const third = await save(edit(second.record), [checklist])
  assert.equal(third.record.version, 3)
  assert.deepEqual(paths(third.record), [binary.path, local.path, night.path, checklist.path])
  const snapshot = await state()
  assert.deepEqual(inputs, [])
  assert.deepEqual(snapshot.conversations, [])
  assert.deepEqual(snapshot.proposals, [])
  assert.equal(snapshot.receipts.length, 3)
  await request('chat', { text: '查询核对展板待办' })
  assert.equal(inputs[0].records[0].id, first.record.id)
  assert.equal(inputs[0].records[0].attachments, undefined)
  assert.equal(inputs[0].attachments, undefined)
})

test('移除只解除关联，软删和恢复保留其余原件，永久删除需确认且只清理该待办的手动原件', async (t) => {
  const { save, raw, pool, readRecord, count } = await setup(t)
  const { record } = await save(create(), [checklist, night])
  const other = await save(create('整理布料'), [binary])
  const [a, b] = record.attachments
  const detached = await save(edit(record, [a.id]))
  assert.deepEqual(paths(detached.record), [night.path])
  assert.equal(detached.record.version, record.version + 1)
  await migrate(pool)
  assert.deepEqual(paths(await readRecord(record.id)), [night.path])
  assert.equal((await raw('attachments/' + a.id)).status, 200)
  const removed = await save({ ...edit(detached.record), op: 'delete' })
  assert.ok(removed.record.deletedAt)
  const restored = await save({ ...edit(removed.record), op: 'restore' })
  assert.deepEqual(paths(restored.record), [night.path])
  const trash = await save({ ...edit(restored.record), op: 'delete' })
  const purge = { ...edit(trash.record), op: 'purge' }
  await save(purge, null, 400)
  assert.equal(await count(), 3)
  await save({ ...purge, confirm: record.id })
  for (const file of [a, b]) assert.equal((await raw('attachments/' + file.id)).status, 404)
  assert.equal(await count(), 1)
  assert.deepEqual(await readRecord(other.record.id), other.record)
})

test('附件变更按版本串行，同版本并发仅一项落库；混入其他待办的附件编号整批回滚', async (t) => {
  const { save, raw, readRecord, count, state } = await setup(t)
  const { record } = await save(create(), [checklist])
  const other = await save(create('放置标牌'), [binary])
  const own = record.attachments[0].id
  const foreign = other.record.attachments[0].id
  for (const ids of [[own, foreign], [randomUUID()]]) {
    await save(edit(record, ids, { title: '不应写入' }), [night], 409)
  }
  for (const ids of [[own, own], ['bad-id'], null, own]) await save(edit(record, ids), null, 400)
  assert.equal(await count(), 2)
  assert.deepEqual(await readRecord(record.id), record)
  const post = () => raw('records', upload(edit(record, [own]), [night]))
  const responses = await Promise.all([post(), post()])
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
  const current = await readRecord(record.id)
  assert.deepEqual(paths(current), [night.path])
  assert.equal(current.version, 2)
  assert.equal(await count(), 3)
  await save(edit(current, [own]), null, 409)
  assert.equal((await state()).receipts.length, 3)
})

test('对话原件被多个待办共享，移除只影响当前待办，旧审批重放不复活，新审批可重新关联', async (t) => {
  const { request, state, readRecord, pool, raw, save } = await setup(t)
  const turn = await request(
    'chat',
    upload({ text: '创建核对展板、布置灯光两条待办并共享清单' }, [checklist]),
  )
  const approve = (id) => request('decide', { id, decision: 'approve' })
  const [first, second] = (await state()).proposals
  const a = await approve(first.id)
  const b = await approve(second.id)
  const left = await readRecord(a.receipt.targetId)
  const right = await readRecord(b.receipt.targetId)
  const file = left.attachments[0]
  assert.equal(right.attachments[0].id, file.id)
  const removed = await save(edit(left, [file.id]))
  assert.deepEqual(paths(removed.record), [])
  await migrate(pool)
  await approve(first.id)
  assert.deepEqual(paths(await readRecord(left.id)), [])
  assert.deepEqual(await readRecord(right.id), right)
  assert.equal((await state()).conversations[0].attachments[0].id, file.id)
  const retry = await request('chat', { text: '给核对展板重新关联原清单', reuseFrom: turn.id })
  assert.equal(retry.status, 'ready', retry.error)
  await approve((await state()).proposals.find((p) => p.conversationId === retry.id).id)
  assert.equal((await readRecord(left.id)).attachments[0].id, file.id)
  const deleted = await save({ ...edit(await readRecord(left.id)), op: 'delete' })
  await save({ ...edit(deleted.record), op: 'purge', confirm: left.id })
  assert.deepEqual(await readRecord(right.id), right)
  assert.equal(await (await raw('attachments/' + file.id)).text(), checklist.data.toString())
})

test('附件和草稿预览沿用本机请求头、路径与数量校验，草稿无落库副作用', async (t) => {
  const { raw, save, state, count, inputs } = await setup(t)
  for (const path of ['records', 'attachments/preview']) {
    assert.equal((await raw(path, upload(create(), [night]), false)).status, 403)
    assert.equal((await raw(path, upload(create(), [{ ...night, path: '../越界.txt' }]))).status, 400)
  }
  await save(create(), [night, night], 400)
  await save(create(''), [night], 400)
  await save({ kind: 'memory', op: 'create', changes: { title: '出游偏好' } }, [night], 400)
  await save({ ...create(), files: [{ bytes: [0] }] }, null, 400)
  await save({ ...create(), removeAttachmentIds: [randomUUID()] }, [night], 400)
  await save({ ...create(), paths: [night.path] }, null, 400)
  await save(
    create(),
    Array.from({ length: 501 }, (_, n) => ({ ...night, path: n + '.txt' })),
    413,
  )
  const preview = await raw('attachments/preview', upload({}, [checklist]))
  assert.equal(preview.status, 200)
  assert.match(preview.headers.get('Content-Type'), /^text\/plain/)
  assert.equal(await preview.text(), checklist.data.toString())
  assert.equal((await raw('attachments/preview', upload({}, [checklist, night]))).status, 400)
  assert.equal((await raw('attachments/preview', { paths: [checklist.path] })).status, 400)
  assert.equal(await count(), 0)
  const snapshot = await state()
  for (const key of ['records', 'conversations', 'receipts']) assert.deepEqual(snapshot[key], [])
  assert.deepEqual(inputs, [])
})

test('第二个原件写入失败时，字段、版本、已移除的关联和首个新原件全部回滚', async (t) => {
  const { pool, save, readRecord, count, state } = await setup(t)
  const { record } = await save(create(), [checklist])
  // A temporary database constraint causes the second insert to fail after the first one succeeds.
  await pool.query(`ALTER TABLE attachments ADD CONSTRAINT fixture_no_bin CHECK (path NOT LIKE '%.bin')`)
  const log = t.mock.method(console, 'error', () => {})
  await save(edit(record, [record.attachments[0].id], { title: '不得写入' }), [night, binary], 500)
  assert.equal(log.mock.calls[0].arguments[0], '23514')
  assert.deepEqual(await readRecord(record.id), record)
  assert.equal(await count(), 1)
  assert.equal((await state()).receipts.length, 1)
})

const project = (title) => ({ kind: 'project', op: 'create', changes: { title } })

test('项目新建可带目录，单改附件、同时改字段及版本冲突的结果均可核对，手动资料不进入对话', async (t) => {
  const { save, state, request, inputs, pool, count, raw } = await setup(t)
  const first = await save(project('月湾布展'), [checklist, night])
  assert.equal(first.record.kind, 'project')
  assert.equal(first.receipt.actor, 'manual')
  assert.deepEqual(paths(first.record), [checklist.path, night.path])
  const file = first.record.attachments[0]
  assert.equal(file.size, checklist.data.length)
  assert.equal(file.proposalId, null)
  assert.deepEqual(Buffer.from(await (await raw('attachments/' + file.id)).arrayBuffer()), checklist.data)

  const more = await save(edit(first.record), [binary])
  assert.equal(more.record.version, first.record.version + 1)
  assert.deepEqual(paths(more.record), [checklist.path, night.path, binary.path])
  await save(edit(first.record, [file.id]), [local], 409)
  assert.equal(await count(), 3)
  const fewer = await save(edit(more.record, [file.id]))
  assert.deepEqual(paths(fewer.record), [night.path, binary.path])
  await save(edit(fewer.record, [file.id]), null, 409)
  const final = await save(edit(fewer.record, [fewer.record.attachments[0].id], { goal: '核对日场尺寸' }), [
    local,
  ])
  assert.deepEqual(paths(final.record), [binary.path, local.path])
  assert.equal(final.record.goal, '核对日场尺寸')
  const snap = await request('receipts/' + final.receipt.id)
  assert.deepEqual(snap.before, fewer.record)
  assert.deepEqual(snap.after, final.record)
  assert.equal(JSON.stringify(snap).includes(local.data.toString()), false)

  await migrate(pool)
  const snapshot = await state()
  assert.deepEqual(snapshot.records, [final.record])
  assert.equal(snapshot.receipts.length, 4)
  assert.deepEqual(snapshot.conversations, [])
  assert.deepEqual(inputs, [])
  await request('chat', { text: '查询月湾布展项目' })
  assert.equal(inputs[0].records[0].id, final.record.id)
  assert.equal(inputs[0].records[0].attachments, undefined)
  assert.equal(inputs[0].attachments, undefined)
})

test('项目附件按项目编号隔离，同一路径也不能移除其他项目或关联待办上的原件', async (t) => {
  const { save, state, count } = await setup(t)
  const a = await save(project('云舟节'), [checklist])
  const b = await save(project('云舟节'), [checklist])
  const item = await save({ ...create(), changes: { title: '准备画架', projectId: a.record.id } }, [
    checklist,
  ])
  const targets = [a.record, b.record, item.record]
  const ids = targets.map((record) => record.attachments[0].id)
  assert.equal(new Set(ids).size, 3)
  const original = await state()
  for (const [i, record] of targets.entries()) {
    for (const [j, fileId] of ids.entries()) {
      if (i !== j) await save(edit(record, [ids[i], fileId], { title: '不应改名' }), [night], 409)
    }
  }
  assert.equal(await count(), 3)
  const snapshot = await state()
  assert.deepEqual(snapshot.records, original.records)
  assert.deepEqual(snapshot.receipts, original.receipts)
})

test('项目移入回收站后恢复保留附件，确认永久删除仅清理该项目独有的手动原件', async (t) => {
  const { save, pool, state, request, raw, readRecord } = await setup(t)
  const first = await save(project('灯塔展'), [checklist, night])
  const [removed, active] = first.record.attachments
  const projectFile = await save(edit(first.record, [removed.id]))
  const other = await save(project('下次展览'), [binary])
  const child = await save({ ...create(), changes: { title: '准备纸张', projectId: first.record.id } }, [
    local,
  ])
  await request('chat', upload({ text: '整理清单' }, [night]))
  const chat = (await state()).conversations[0].attachments[0]
  // Simulate existing shared ownership. Even a confirmed purge must keep files referenced elsewhere.
  for (const [i, file] of [chat, child.record.attachments[0], other.record.attachments[0]].entries()) {
    await pool.query('INSERT INTO project_uploads ("projectId","attachmentId",ordinal) VALUES ($1,$2,$3)', [
      first.record.id,
      file.id,
      i,
    ])
  }
  const current = await readRecord(first.record.id)
  const trash = await save({ ...edit(projectFile.record), op: 'delete' })
  assert.ok(trash.record.deletedAt)
  const restored = await save({ ...edit(trash.record), op: 'restore' })
  assert.deepEqual(restored.record.attachments, current.attachments)
  assert.equal(restored.record.restoredLinks.tasks, 1)
  assert.equal(
    restored.record.attachments.some((f) => f.id === removed.id),
    false,
  )
  const deleted = await save({ ...edit(restored.record), op: 'delete' })
  const purge = { ...edit(deleted.record), op: 'purge' }
  await save(purge, null, 400)
  assert.equal((await raw('attachments/' + active.id)).status, 200)
  await save({ ...purge, confirm: first.record.id })
  for (const file of [removed, active]) assert.equal((await raw('attachments/' + file.id)).status, 404)
  const savedChild = await readRecord(child.record.id)
  assert.equal(savedChild.projectId, null)
  assert.deepEqual(savedChild.attachments, child.record.attachments)
  assert.deepEqual(await readRecord(other.record.id), other.record)
  assert.deepEqual((await state()).conversations[0].attachments, [chat])
  for (const file of [chat, ...savedChild.attachments, ...other.record.attachments]) {
    assert.equal((await raw('attachments/' + file.id)).status, 200)
  }
})
