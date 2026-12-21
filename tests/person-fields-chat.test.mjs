import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
import { chat, decide } from '../server/chat.mjs'
import { contextFor } from '../server/context.mjs'
import { generate } from '../server/codex.mjs'
import { fieldDirectory, manageField } from '../server/person-fields.mjs'
import { tx, one } from '../server/db.mjs'
import { get, mutate } from '../server/store.mjs'

const birth = { name: '生日', value: '2000年12月12日' }
const home = { name: '籍贯', value: '常州' }
const update = (record, ...items) => ({
  kind: 'person',
  op: 'update',
  targetId: record.id,
  changes: { customFields: items },
})
const create = (title, ...items) => ({
  kind: 'person',
  op: 'create',
  changes: { title, ...(items.length ? { customFields: items } : {}) },
})

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const inputs = []
  const send = (text, action, focusId) =>
    chat(pool, { text, focusId }, async (input) => {
      inputs.push(input)
      return {
        summary: '请核对',
        actions: action ? [{ dependsOn: null, evidence: text, targetId: null, ...action }] : [],
      }
    })
  const ask = async (...args) => {
    const turn = await send(...args)
    assert.equal(turn.status, 'ready', turn.error)
    assert.deepEqual(turn.candidates, [])
    return one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
  }
  const invalid = async (...args) => {
    const turn = await send(...args)
    assert.equal(turn.status, 'failed', args[0])
    assert.equal(await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id]), undefined)
  }
  const approve = (p) => decide(pool, { id: p.id, decision: 'approve' })
  const execute = async (p) => {
    const result = await approve(p)
    assert.equal(result.status, 'executed', result.error)
    return get(pool, 'person', result.receipt.targetId)
  }
  const manual = async (action) => (await tx(pool, (db) => mutate(db, action))).record
  const manage = async (op, field) =>
    tx(pool, (db) => manageField(db, { op, id: field.id, version: field.version }))
  return { pool, inputs, send, ask, invalid, approve, execute, manual, manage }
}

test('限定单人单字段的查询，排除停用、附件、泛查、多项、提及、任务和写入', () => {
  const record = {
    kind: 'person',
    id: randomUUID(),
    title: '林舟',
    phone: '111222',
    email: 'omit@local',
    description: '私人备注',
    customFields: [
      { ...birth, fieldId: randomUUID(), archived: false },
      { ...home, fieldId: randomUUID(), archived: false },
      { name: '童年昵称', value: '栗子', fieldId: randomUUID(), archived: true },
      { name: '紧急电话', value: '555666', fieldId: randomUUID(), archived: false },
    ],
  }
  const other = { ...record, title: '周予', id: randomUUID() }
  const ask = (text, hasFiles = false) =>
    contextFor([record, other], text, null, undefined, { hasFiles }).records
  for (const text of [
    '林舟的生日',
    '请帮我查询联系人林舟的生日是什么时候？',
    '林舟的自定义字段「生日」是什么',
  ]) {
    assert.deepEqual(ask(text), [{ kind: 'person', id: record.id, title: '林舟', customFields: [birth] }])
  }
  assert.deepEqual(ask('林舟的紧急电话是多少？')[0].customFields, [{ name: '紧急电话', value: '555666' }])
  assert.equal(ask('林舟的紧急电话是多少？')[0].phone, undefined)
  for (const text of [
    '哪些联系人有生日？',
    '林舟的全部信息',
    '林舟有哪些自定义字段？',
    '林舟的生日和籍贯',
    '查询林舟和周予的生日',
    '林舟的童年昵称是什么',
    '帮我给林舟过生日',
    '明天提醒我问林舟的生日',
    '记录林舟的生日是1998年',
    '把林舟的生日删掉',
    '请看林舟的生日派对安排',
    '我想改林舟的籍贯',
    '林舟的生日是昨天',
  ]) {
    assert.doesNotMatch(
      JSON.stringify(ask(text)),
      /customFields|111222|omit@local|私人备注|2000年|常州|栗子|555666/,
      text,
    )
  }
  assert.equal(ask('林舟的生日', true)[0].customFields, undefined)
})

test('添加、更新及单人移除均按补丁审批，回执能回读旧值，未提及的字段和其他联系人不受影响', async (t) => {
  const { pool, ask, inputs, manual, execute } = await setup(t)
  const lin = await manual(create('林舟', home))
  const p = await ask('给联系人林舟添加自定义字段，生日是2000年12月12日', update(lin, birth))
  assert.deepEqual(p.changes.customFields, [birth])
  assert.equal((await fieldDirectory(pool)).length, 1)
  assert.doesNotMatch(JSON.stringify(inputs.at(-1)), /常州|籍贯/)
  const added = await execute(p)
  const actual = added.customFields.find((f) => f.name === '生日')
  assert.ok(actual.fieldId)
  const other = await execute(await ask('新建联系人周予，生日是2000年12月12日', create('周予', birth)))
  assert.equal(other.customFields[0].fieldId, actual.fieldId)
  const change = { name: '生日', value: '1998年1月8日' }
  const edit = await ask('把林舟的生日改为1998年1月8日', update(lin, change))
  assert.deepEqual(edit.changes.customFields, [{ ...change, fieldId: actual.fieldId }])
  assert.doesNotMatch(JSON.stringify(inputs.at(-1)), /customFields|2000年|常州/)
  const saved = await execute(edit)
  assert.equal(saved.customFields.length, 2)
  const receipt = await one(pool, 'SELECT * FROM receipts WHERE "proposalId"=$1', [edit.id])
  assert.equal(receipt.before.customFields.find((f) => f.name === '生日').value, birth.value)
  assert.equal(receipt.after.customFields.find((f) => f.name === '生日').value, change.value)
  const remove = await ask('删除林舟的生日字段', update(lin, { name: '生日', value: null }))
  assert.doesNotMatch(JSON.stringify(inputs.at(-1)), /customFields|1998年|常州/)
  const after = await execute(remove)
  assert.deepEqual(
    after.customFields.map((f) => f.name),
    ['籍贯'],
  )
  assert.equal(after.deletedAt, null)
  assert.equal((await get(pool, 'person', other.id)).customFields[0].value, birth.value)
  assert.equal((await fieldDirectory(pool)).find((f) => f.name === '生日').usageCount, 1)
})

test('同名联系人先点选，拒绝不创建字段，后续变更使旧审批失效', async (t) => {
  const { pool, manual, send, inputs, ask, approve } = await setup(t)
  const a = await manual(create('林舟'))
  const b = await manual(create('林舟'))
  const text = '记录林舟的生日是2000年12月12日'
  const turn = await send(text, update(a, birth))
  assert.deepEqual(new Set(turn.candidates), new Set([a.id, b.id]))
  assert.equal(inputs.length, 0)
  const p = await ask(text, update(a, birth), a.id)
  await decide(pool, { id: p.id, decision: 'reject' })
  assert.deepEqual(await fieldDirectory(pool), [])
  const pending = await ask(text, update(a, birth), a.id)
  await manual({ ...a, op: 'update', changes: { customFields: [home] } })
  assert.equal((await approve(pending)).status, 'failed')
  assert.equal((await get(pool, 'person', b.id)).customFields, undefined)
  assert.deepEqual(
    (await fieldDirectory(pool)).map((f) => f.name),
    ['籍贯'],
  )
})

test('停用字段仅能改已有值或单人清空，字段改名使旧提案失效', async (t) => {
  const { pool, manual, manage, ask, invalid, execute, approve } = await setup(t)
  const a = await manual(create('林舟', birth))
  const b = await manual(create('周予'))
  const stale = await ask('给联系人周予添加自定义字段，生日是2000年12月12日', update(b, birth))
  await manage('archive', (await fieldDirectory(pool))[0])
  assert.equal((await approve(stale)).status, 'failed')
  await invalid('记录周予的生日是2000年12月12日', update(b, birth))
  const old = await execute(
    await ask('记录林舟的生日是三月三日', update(a, { name: '生日', value: '三月三日' })),
  )
  assert.equal(old.customFields[0].archived, true)
  assert.equal(old.customFields[0].value, '三月三日')
  const clear = await ask('清空林舟的生日', update(a, { name: '生日', value: null }))
  assert.equal((await execute(clear)).customFields, undefined)
  await manage('restore', (await fieldDirectory(pool))[0])
  const pending = await ask('记录林舟的生日是2000年12月12日', update(a, birth))
  const [field] = await fieldDirectory(pool)
  await tx(pool, (db) =>
    manageField(db, { id: field.id, version: field.version, op: 'rename', name: '出生日期' }),
  )
  assert.equal((await approve(pending)).status, 'failed')
})

test('原话需绑定人、字段和值，禁止猜测、替换字段、跨人引用、误删联系人和全局变更', async (t) => {
  const { pool, manual, invalid } = await setup(t)
  const a = await manual(create('林舟', home))
  const b = await manual(create('周予', birth))
  const text = '记录林舟的生日是2000年12月12日'
  for (const patch of [
    { ...birth, value: '2000-12-12' },
    { ...birth, value: '2000年' },
    { ...birth, name: '出生日期' },
    { ...birth, fieldId: b.customFields[0].fieldId },
    { ...birth, archived: true },
    { ...birth, value: null },
  ])
    await invalid(text, update(a, patch))
  await invalid(text, update(a, birth, birth))
  await invalid('记录林舟的籍贯是常州，周予的生日是2000年12月12日', update(a, birth))
  await invalid('请不要记录林舟的生日是2000年12月12日', { ...update(a, birth), evidence: text })
  await invalid('林舟的生日是什么时候？', update(a, birth))
  await invalid('给联系人林舟添加自定义字段，生日是2000年12月12日', {
    ...update(a),
    changes: { description: '生日是2000年12月12日' },
  })
  await invalid('删除林舟的籍贯', {
    kind: 'person',
    op: 'delete',
    targetId: a.id,
    changes: {},
    evidence: '删除林舟',
  })
  await invalid('删除林舟的生日', update(a, { name: '生日', value: null }))
  await invalid('把所有联系人的籍贯删除，删除林舟的籍贯', update(a, { name: '籍贯', value: null }))
  await invalid('新建全局字段生日', { kind: 'personField', op: 'create', changes: { title: '生日' } })
  await invalid('新建待办记录林舟的生日是2000年12月12日', {
    kind: 'task',
    op: 'create',
    changes: { title: '记录生日', customFields: [birth] },
  })
  assert.equal((await get(pool, 'person', a.id)).version, 1)
  assert.equal((await get(pool, 'person', b.id)).version, 1)
})

// Fake both login and exec. Inspect actual stdin, including generate()'s own
// projection of records, without ever invoking a user's installed CLI.
test('模拟 CLI 验证对象数组输出结构，写入不附送旧值，查询只传指定资料', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'soul-person-fields-test-'))
  const bin = join(root, 'fake-cli'),
    log = join(root, 'stdin.json')
  const prior = { CODEX_BIN: process.env.CODEX_BIN, CODEX_HOME: process.env.CODEX_HOME }
  t.after(async () => {
    for (const [k, v] of Object.entries(prior))
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    await rm(root, { recursive: true, force: true })
  })
  process.env.CODEX_BIN = bin
  process.env.CODEX_HOME = root
  const source = [
    '#!' + process.execPath,
    'if(process.argv[2]==="login"){ console.log("Logged in using ChatGPT"); process.exit(0) }',
    'const fs=require("node:fs");const input=JSON.parse(fs.readFileSync(0,"utf8"))',
    'fs.writeFileSync(' + JSON.stringify(log) + ',JSON.stringify(input))',
    'const changes=[{field:"customFields",value:[' + JSON.stringify(birth) + ']}]',
    'const actions=input.text.startsWith("记录")?[{kind:"person",op:"update",changes,evidence:input.text,dependsOn:null,targetId:input.records[0].id}]:[]',
    'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:JSON.stringify({summary:"确认",actions})}}))',
    'console.log(JSON.stringify({type:"turn.completed"}))',
  ].join('\n')
  await writeFile(bin, source, { mode: 0o700 })
  const records = [
    {
      kind: 'person',
      id: randomUUID(),
      title: '林舟',
      customFields: [{ name: '生日', value: '三月三日', fieldId: randomUUID() }, home],
    },
  ]
  const answer = await generate({ records, text: '记录林舟的生日是2000年12月12日' })
  assert.deepEqual(answer.actions[0].changes, { customFields: [birth] })
  assert.equal(JSON.parse(await readFile(log)).records[0].customFields, undefined)
  await generate({ records, text: '林舟的生日是哪天？' })
  assert.deepEqual(JSON.parse(await readFile(log)).records[0].customFields, [
    { name: '生日', value: '三月三日' },
  ])
})
