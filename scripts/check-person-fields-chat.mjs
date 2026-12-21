// Exercise the installed Codex with fictional contacts in a disposable database.
import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { tx } from '../server/db.mjs'
import { chat, decide } from '../server/chat.mjs'
import { fieldDirectory } from '../server/person-fields.mjs'
import { mutate, records } from '../server/store.mjs'

const { pool, close } = await fixture()
const create = async (title) =>
  (await tx(pool, (db) => mutate(db, { op: 'create', kind: 'person', changes: { title } }))).record
const snapshot = async () => [await fieldDirectory(pool), await records(pool)]
async function ask(text) {
  const before = await snapshot()
  const turn = await chat(pool, { text, selection: { model: null, effort: 'low' } })
  assert.equal(turn.status, 'ready', turn.error)
  const { rows } = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
  assert.deepEqual(await snapshot(), before)
  console.log(turn.summary)
  return { turn, rows }
}
async function approve(person, text, value) {
  const { rows } = await ask(text)
  assert.equal(rows.length, 1)
  const [p] = rows
  assert.equal(p.kind, 'person')
  assert.equal(p.targetId, person.id)
  assert.equal(p.op, 'update')
  assert.deepEqual(Object.keys(p.changes), ['customFields'])
  assert.equal(p.changes.customFields[0].name, '生日')
  assert.equal(p.changes.customFields[0].value, value)
  const result = await decide(pool, { id: p.id, decision: 'approve' })
  assert.equal(result.status, 'executed', result.error)
}
try {
  const lin = await create('林舟')
  const wen = await create('闻冬')
  await approve(lin, '请给联系人林舟添加自定义字段，生日是2000年12月12日。', '2000年12月12日')
  await approve(wen, '请记录闻冬的生日是1998年3月6日。', '1998年3月6日')
  const [fields, people] = await snapshot()
  assert.equal(fields.length, 1)
  assert.equal(fields[0].usageCount, 2)
  for (const person of people) {
    assert.equal(person.customFields[0].fieldId, fields[0].id)
    assert.equal(person.customFields[0].value, person.id === lin.id ? '2000年12月12日' : '1998年3月6日')
  }
  const { turn, rows } = await ask('林舟的生日是哪天？')
  assert.equal(rows.length, 0)
  assert.match(turn.summary, /2000年12月12日|2000-12-12/)
  assert.doesNotMatch(turn.summary, /1998/)
  console.log('真实 Codex 对话验证通过。两人分别审批、共用一个字段，按姓名查询只返回指定生日。')
} finally {
  await close()
}
