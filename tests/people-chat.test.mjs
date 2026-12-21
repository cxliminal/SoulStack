import test from 'node:test'
import assert from 'node:assert/strict'
import { chat, decide } from '../server/chat.mjs'
import { contextFor } from '../server/context.mjs'
import { one, tx } from '../server/db.mjs'
import { get, list, mutate } from '../server/store.mjs'
import { fixture } from './fixture.mjs'

const person = (title, more = {}) => ({ kind: 'person', op: 'create', changes: { title, ...more } })
const relation = (fromId, toId, title) => ({
  kind: 'relation',
  op: 'create',
  changes: { fromId, toId, title },
})
const update = (r, changes) => ({ kind: r.kind, op: 'update', targetId: r.id, changes })
const remove = (r) => ({ kind: r.kind, op: 'delete', targetId: r.id })
async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const manual = async (action) => (await tx(pool, (db) => mutate(db, action))).record
  const prompts = []
  const send = (text, actions = [], focusId) =>
    chat(pool, { text, focusId }, async (input) => {
      prompts.push(input)
      return {
        summary: '请核对',
        actions: actions.map((a) => ({ targetId: null, changes: {}, dependsOn: null, evidence: text, ...a })),
      }
    })
  const ask = async (...args) => {
    const turn = await send(...args)
    assert.equal(turn.status, 'ready', turn.error)
    assert.deepEqual(turn.candidates, [])
    const { rows } = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [
      turn.id,
    ])
    assert.equal(rows.length, args[1]?.length || 0)
    return rows
  }
  const denied = async (text, actions) => {
    const turn = await send(text, actions)
    assert.equal(turn.status, 'failed', text)
    assert.equal(await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id]), undefined)
  }
  const approve = (p) => decide(pool, { id: p.id, decision: 'approve' })
  const reject = (p) => decide(pool, { id: p.id, decision: 'reject' })
  const execute = async (p) => {
    const result = await approve(p)
    assert.equal(result.status, 'executed', result.error)
    return get(pool, p.kind, result.receipt.targetId)
  }
  return { pool, manual, send, prompts, ask, denied, approve, execute, reject }
}

test('人脉单独检索，电话、邮箱、账号、备注仅在明确索取对应资料时提供，隐藏关系不外发', () => {
  const a = {
    ...person('林舟', {
      organization: '海松',
      phone: '12345',
      email: 'a@example.org',
      handle: 'echo_x',
      description: '内部备注',
    }).changes,
    id: 'a',
    kind: 'person',
  }
  const b = {
    ...a,
    id: 'b',
    title: '周予',
    phone: '54321',
    email: 'b@example.org',
    description: '另一个秘密',
  }
  const edge = {
    id: 'r',
    kind: 'relation',
    title: '合作伙伴',
    fromId: 'a',
    toId: 'b',
    description: '关系隐私',
  }
  const hidden = { ...edge, id: 'hidden', hidden: true, title: '邻居' }
  const query = (text) => contextFor([a, b, edge, hidden], text).records
  for (const text of [
    '明天有哪些待办',
    '我明天想去海松买东西',
    '这两个项目有什么关系？',
    '列出所有提醒',
    '帮我看看已有的项目',
  ])
    assert.deepEqual(query(text), [], text)
  for (const text of [
    '明天提醒我给林舟打电话',
    '林舟是什么人？',
    '给林舟发邮件',
    '今天要给林舟打电话吗？',
    '林舟和周予是什么关系',
    '我的人脉有哪些',
    '我的联系人里有谁',
  ]) {
    const found = query(text)
    assert.ok(found.length, text)
    assert.doesNotMatch(JSON.stringify(found), /12345|54321|echo_x|@example|秘密|内部备注|关系隐私|邻居/)
  }
  assert.equal(query('给我林舟的电话')[0].phone, '12345')
  assert.equal(query('林舟的电话')[0].phone, '12345')
  assert.equal(query('林舟的邮箱是什么？')[0].email, 'a@example.org')
  assert.equal(query('林舟的微信')[0].handle, 'echo_x')
  assert.equal(query('林舟的备注是什么')[0].description, '内部备注')
  assert.equal(query('给我林舟的电话')[0].email, undefined)
  const pair = query('林舟的电话和周予的邮箱')
  assert.equal(pair.find((r) => r.id === 'b').phone, undefined)
  assert.equal(pair.find((r) => r.id === 'a').email, undefined)
  assert.equal(query('林舟和周予是什么关系？').find((r) => r.kind === 'relation').title, '合作伙伴')
  assert.deepEqual(
    query('我和林舟是什么关系？').map((r) => r.id),
    ['a'],
  )
})

test('我与新联系人分别审批，关系不先执行，拒绝时不影响联系人，回执保留姓名', async (t) => {
  const { pool, ask, approve, execute, reject } = await setup(t)
  const [p, r] = await ask('记录林舟是我的大学同学', [person('林舟'), relation(null, '@0', '大学同学')])
  assert.equal(r.guards.people[1].title, '林舟')
  assert.equal(r.guards.people[1].proposalId, p.id)
  await assert.rejects(approve(r), /先分别批准/)
  assert.equal(await one(pool, 'SELECT * FROM approvals'), undefined)
  assert.deepEqual(await list(pool, 'person'), [])
  const lin = await execute(p)
  assert.equal(lin.description, '')
  assert.deepEqual(await list(pool, 'relation'), [])
  const edge = await execute(r)
  assert.equal(edge.fromId, null)
  assert.equal(edge.toId, lin.id)
  assert.equal(edge.fromName, '我')
  assert.equal(edge.toName, '林舟')
  assert.equal((await approve(r)).receipt.targetId, edge.id)
  const receipt = await one(pool, 'SELECT * FROM receipts WHERE "proposalId"=$1', [r.id])
  assert.equal(receipt.after.toName, '林舟')
  const [another] = await ask('记录林舟是我的朋友', [relation(null, lin.id, '朋友')])
  await reject(another)
  assert.equal((await list(pool, 'relation')).length, 1)
  assert.equal((await get(pool, 'person', lin.id)).version, 1)
})

test('双方均新建时可以按任意顺序分别批准，拒绝父项使关系失效且不自动审批另一项', async (t) => {
  const { pool, ask, approve, execute, reject } = await setup(t)
  const [a, b, r] = await ask('记录林舟和周予是合作伙伴', [
    person('林舟'),
    person('周予'),
    relation('@0', '@1', '合作伙伴'),
  ])
  const zhou = await execute(b)
  await assert.rejects(approve(r), /先分别批准/)
  const lin = await execute(a)
  assert.equal((await list(pool, 'relation')).length, 0)
  const edge = await execute(r)
  assert.deepEqual([edge.fromId, edge.toId], [lin.id, zhou.id])
  const [c, d, e] = await ask('记录阿青和阿白是朋友', [
    person('阿青'),
    person('阿白'),
    relation('@0', '@1', '朋友'),
  ])
  await reject(c)
  assert.equal((await approve(e)).status, 'failed')
  assert.equal((await one(pool, 'SELECT status FROM proposals WHERE id=$1', [d.id])).status, 'pending')
  assert.equal((await list(pool, 'person')).length, 2)
  assert.equal((await list(pool, 'relation')).length, 1)
})

test('已有联系人可独立修改、记录和移除关系，软删除联系人后已有关联不进入对话', async (t) => {
  const { pool, manual, ask, execute, prompts } = await setup(t)
  const a = await manual(person('林舟', { organization: '海松', phone: '12345' }))
  const b = await manual(person('周予'))
  const c = await manual(person('李言'))
  const [p] = await ask('把林舟的公司改成青舟，微信改成 lin_20', [
    update(a, { organization: '青舟', handle: 'lin_20' }),
  ])
  const edited = await execute(p)
  assert.equal(edited.organization, '青舟')
  assert.equal(edited.handle, 'lin_20')
  const [r] = await ask('记录林舟和周予是合作伙伴', [relation(a.id, b.id, '合作伙伴')])
  const edge = await execute(r)
  const [change] = await ask('把林舟和周予的合作伙伴关系改成朋友', [update(edge, { title: '朋友' })])
  const renamed = await execute(change)
  assert.equal(renamed.title, '朋友')
  const [move] = await ask('把林舟和周予的朋友关系中的周予改成李言', [update(renamed, { toId: c.id })])
  const moved = await execute(move)
  assert.equal(moved.toName, '李言')
  const [drop] = await ask('删除林舟和李言的朋友关系', [remove(moved)])
  assert.ok((await execute(drop)).deletedAt)
  assert.equal((await get(pool, 'person', c.id)).deletedAt, null)
  const other = await manual(relation(null, a.id, '同事'))
  const [del] = await ask('删除联系人林舟', [remove(edited)])
  assert.ok((await execute(del)).deletedAt)
  await ask('我和林舟是什么关系？')
  assert.deepEqual(prompts.at(-1).records, [])
  assert.equal((await get(pool, 'relation', other.id)).hidden, true)
})

test('同名先选择，保留另一方上下文，已有关联目标及新建联系人版本变化均使审批失败', async (t) => {
  const { pool, manual, send, prompts, ask, approve, execute } = await setup(t)
  const a = await manual(person('林舟', { organization: '海松' }))
  const b = await manual(person('林舟', { organization: '夏木' }))
  const c = await manual(person('周予'))
  const text = '记录林舟和周予是合作伙伴'
  const turn = await send(text)
  assert.deepEqual(new Set(turn.candidates), new Set([a.id, b.id]))
  assert.equal(prompts.length, 0)
  const [r] = await ask(text, [relation(a.id, c.id, '合作伙伴')], a.id)
  assert.deepEqual(new Set(prompts.at(-1).records.map((r) => r.id)), new Set([a.id, c.id]))
  await manual({ ...a, op: 'update', changes: { phone: '44444' } })
  assert.equal((await approve(r)).status, 'failed')
  const [p, edge] = await ask('记录周予和许诺是同学', [person('许诺'), relation(c.id, '@0', '同学')])
  const x = await execute(p)
  await manual({ ...x, op: 'update', changes: { description: '新资料' } })
  assert.equal((await approve(edge)).status, 'failed')
  assert.deepEqual(await list(pool, 'relation'), [])
})

test('称呼、共同活动、否定、无效引用、错误目标或误写备注均不建立关系', async (t) => {
  const { pool, manual, denied } = await setup(t)
  const a = await manual(person('林舟'))
  const b = await manual(person('周予'))
  const c = await manual(person('李言'))
  await denied('记录林舟和周予一起开会', [relation(a.id, b.id, '同事')])
  await denied('记录林舟和周予一起参加合作伙伴大会', [relation(a.id, b.id, '合作伙伴')])
  await denied('记录林舟老师的名片', [relation(null, a.id, '老师')])
  await denied('林舟和周予是合作伙伴吗？', [relation(a.id, b.id, '合作伙伴')])
  await denied('记录林舟和周予不是合作伙伴', [relation(a.id, b.id, '合作伙伴')])
  await denied('记录林舟和周予是合作伙伴', [relation(a.id, c.id, '合作伙伴')])
  await denied('记录林舟和周予是合作伙伴', [relation(a.id, '@3', '合作伙伴')])
  await denied('记录林舟和周予是合作伙伴', [relation('@1', a.id, '合作伙伴'), person('周予')])
  await denied('记录苏叶是我的大学同学', [person('苏叶', { description: '大学同学' })])
  await denied('记录苏叶是我的大学同学', [person('苏叶'), relation(null, '@0', '同学')])
  await denied('新增联系人许诺和许诺', [person('许诺'), person('许诺')])
  await denied('新增联系人许诺和李平', [person('许诺', { phone: '55555' }), person('李平')])
  await denied('明天提醒我给林舟打电话', [remove(a)])
  await denied('删除林舟的手机号', [remove(a)])
  assert.deepEqual(await list(pool, 'relation'), [])
  assert.equal((await list(pool, 'person')).length, 3)
})

test('省略“的”的明确关系可记录，另一轮先建同名联系人则整条依赖失效', async (t) => {
  const { pool, ask, approve, execute } = await setup(t)
  const text = '帮我记录林舟是我大学同学'
  const actions = [person('林舟'), relation(null, '@0', '大学同学')]
  const [first, link] = await ask(text, actions)
  const [racing, other] = await ask(text, actions)
  await execute(first)
  await execute(link)
  assert.equal((await approve(racing)).status, 'failed')
  assert.equal((await approve(other)).status, 'failed')
  assert.equal((await list(pool, 'person')).length, 1)
  assert.equal((await list(pool, 'relation')).length, 1)
})

test('联系人只按明确查询交给模型，附件内查找、否定、日常叙述与名字包含不混用私人资料',()=>{
  const people = ['李文','李文清','钱宇'].map((title,index)=>({
    id:'p'+index,kind:'person',title,organization:'本机单位'+index,jobTitle:'本机职务',
    phone:'本机电话'+index,email:'本机邮箱'+index,handle:'本机账号'+index,description:'本机备注'+index,
  }))
  const read=(text,options={})=>contextFor(people,text,null,undefined,options).records
  for(const q of ['不要显示李文清的电话','李文的手机丢了怎么办？','给李文打个电话可以吗？','钱宇的微信登录异常怎么办？','别告诉我李文的联系方式','李文的邮箱退信了，怎么处理？']){
    assert.doesNotMatch(JSON.stringify(read(q)),/本机/,q)
  }
  assert.doesNotMatch(JSON.stringify(read('附件里李文清的手机号是什么？',{hasFiles:true})),/本机/)
  const long=read('请查一下李文清的电话和邮箱')
  assert.equal(long.length,1)
  assert.equal(long[0].organization,undefined)
  assert.equal(long[0].jobTitle,undefined)
  const profile=read('李文清在哪家公司上班？')[0]
  assert.equal(profile.organization,'本机单位1')
  assert.equal(profile.jobTitle,undefined)
  const post=read('告诉我钱宇的职位')[0]
  assert.equal(post.jobTitle,'本机职务')
  assert.equal(post.organization,undefined)
  const masked=read('请给我钱宇的联系方式，不要显示手机号')[0]
  assert.equal(masked.phone,undefined)
  assert.equal(masked.email,'本机邮箱2')
  assert.equal(long[0].phone,'本机电话1')
  assert.equal(long[0].email,'本机邮箱1')
  const pair=read('给我李文的手机号和李文清的微信号')
  assert.equal(pair.find(r=>r.title==='李文').phone,'本机电话0')
  assert.equal(pair.find(r=>r.title==='李文清').handle,'本机账号1')
  assert.equal(pair.find(r=>r.title==='李文清').phone,undefined)
  const only=read('只查钱宇的邮箱，不要显示电话')[0]
  assert.equal(only.email,'本机邮箱2')
  assert.equal(only.phone,undefined)
  const local=read('查本机通讯录里钱宇的电话号码',{hasFiles:true})[0]
  assert.equal(local.phone,'本机电话2')
})
