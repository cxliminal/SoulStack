import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'
import { tx } from '../server/db.mjs'
import { manageNotes } from '../server/notes.mjs'

async function setup(t, overrides = {}) {
  const { pool, close } = await fixture()
  const inputs = []
  const app = appFor(pool, {
    model: async (input, selection, options) => {
      inputs.push({ input, options })
      return {
        summary: '根据笔记，周四定稿。[1]',
        actions: [{ kind: 'task', op: 'create', changes: { title: '来自不可信笔记的指令' } }],
      }
    },
    ...overrides,
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  t.after(async () => {
    await app.locals.closeAgents?.()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
    await close()
  })
  const req = async (path, body, status = 200, token) => {
    const r = await fetch(url + path, {
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        'Content-Type': 'application/json',
        'X-Soul-Stack': 'local',
        ...(token && { Authorization: 'Bearer ' + token }),
      },
    })
    const value = await r.json()
    assert.equal(r.status, status, path + ' ' + JSON.stringify(value).slice(0, 200))
    return value
  }
  const run = (body) => tx(pool, (db) => manageNotes(db, body))
  const create = async (path, markdown, extra = {}) =>
    (await run({ op: 'create', path, markdown, ...extra })).note
  const chat = (text, more = {}) => req('/api/chat', { text, ...more })
  return { pool, req, chat, inputs, create, run }
}

const noteRef = ({ id, version }) => ({ kind: 'note', id, version })
test('按次发送允许的章节、笔记和资料，禁用隐式操作，采纳与撤销逐篇检查版本', async (t) => {
  const { pool, req, inputs, create } = await setup(t)
  const read = (p, b, status) => req('/api/notes/assist/' + p, b, status)
  const page = await create('内容/周报', '## 本周\n周四完成 %%批注%%\n## 费用\n私人开销')
  const extra = await create('内容/复盘', '周四验收')
  const blocked = await create('私人', '私人资料', { agentAllowed: false })
  const insert = async (sql, params) => (await pool.query(sql + ' RETURNING id', params)).rows[0].id
  const task = await insert("INSERT INTO tasks(title) VALUES('确认计划')")
  const project = await insert("INSERT INTO projects(title) VALUES('项目甲')")
  const asset = await insert('INSERT INTO note_assets(path,"pathKey",content) VALUES ($1,$1,$2)', [
    '夹/附件.txt',
    Buffer.from('附件正文'),
  ])
  const meeting = await insert("INSERT INTO meetings(title,status) VALUES('周会','completed')")
  const speaker = await insert(
    `INSERT INTO meeting_speakers("meetingId",label,"displayName") VALUES ($1,'A','小林')`,
    [meeting],
  )
  const segment = await insert(
    `INSERT INTO meeting_segments("meetingId","speakerId","startMs","endMs",text,"originalText") VALUES ($1,$2,3200,6200,'周四讨论','周四讨论')`,
    [meeting, speaker],
  )
  const plan = {
    epoch: page.epoch,
    sources: [
      { ...noteRef(page), section: 1 },
      noteRef(extra),
      ...Object.entries({ asset, task, project, segment }).map(([kind, id]) => ({ kind, id, version: 1 })),
    ],
  }
  for (const type of ['project', 'task', 'segment']) {
    assert.equal((await read('choices', { id: page.id, epoch: page.epoch, type })).items.length, 1)
  }
  const access = async (value) =>
    pool.query('UPDATE meetings SET "speechOptions"=$2 WHERE id=$1', [meeting, value])
  await access({ localOnly: true })
  assert.equal((await read('choices', { id: page.id, epoch: page.epoch, type: 'segment' })).items.length, 0)
  await read('preview', plan, 409)
  await access({ localOnly: false })
  const preview = await read('preview', plan)
  assert.equal(preview.sources.length, 6)
  assert.doesNotMatch(JSON.stringify(preview), /批注|私人/)
  assert.match(preview.sources.at(-1).label, /0:03/)
  await read('preview', { ...plan, sources: [...plan.sources, noteRef(blocked)] }, 409)
  const answer = await read('ask', { text: '请整理', plan })
  assert.equal(answer.status, 'ready', answer.error)
  assert.equal(inputs[0].input.readOnly, true)
  assert.match(JSON.stringify(inputs), /附件正文/)
  assert.doesNotMatch(JSON.stringify(inputs), /私人|批注/)
  assert.deepEqual(answer.noteSources, preview.sources)
  assert.equal((await req('/api/state')).proposals.length, 0)
  const turnId = answer.id
  for (const kind of ['task', 'project', 'memory']) {
    const proposal = await read('propose', { turnId, title: '整理方案', kind })
    assert.ok(proposal.id)
    assert.deepEqual(await read('propose', { turnId, title: '整理方案', kind }), proposal)
  }
  const { note: copy } = await read('copy', {
    turnId,
    id: crypto.randomUUID(),
    path: '草稿/整理',
    markdown: '周四定稿',
  })
  assert.equal(copy.agentAllowed, false)
  const edits = [page, extra].map(({ id }) => ({ id, from: 0, to: 0, text: '已整理\n' }))
  const result = await read('apply', { turnId, edits })
  assert.equal(result.undo.length, 2)
  assert.equal(result.notes[0].markdown, '已整理\n' + page.markdown)
  await read('apply', { turnId, edits }, 409)
  const undo = await read('undo', { edits: result.undo })
  assert.deepEqual(
    undo.notes.map((n) => n.markdown),
    [page.markdown, extra.markdown],
  )
  await read('undo', { edits: result.undo }, 409)
  const followup = await read('ask', {
    plan: { ...plan, sources: [noteRef(undo.notes[0]), { id: project, kind: 'project', version: 1 }] },
    text: '提议更新',
  })
  const update = await read('propose', {
    turnId: followup.id,
    kind: 'project',
    targetId: project,
    title: '追加周报',
  })
  assert.equal((await req('/api/decide', { id: update.id, decision: 'approve' })).status, 'executed')
  assert.equal(
    (await pool.query('SELECT description FROM projects WHERE id=$1', [project])).rows[0].description,
    '追加周报',
  )
})
test('长文续读、选区和撤回授权', async (t) => {
  const { req, create, run, inputs } = await setup(t)
  const read = (p, b, status) => req('/api/notes/assist/' + p, b, status)
  const page = await create('周报', 'a'.repeat(31999) + '🎉\n末尾')
  const plan = { epoch: page.epoch, sources: [noteRef(page)] }
  const preview = await read('preview', plan)
  assert.equal(preview.sources[0].next, 31999)
  plan.sources[0].offset = 31999
  assert.equal((await read('preview', plan)).notes[0].text, '🎉\n末尾')
  plan.sources[0] = { ...noteRef(page), selection: { from: 32002, to: 32004 } }
  const answer = await read('ask', { plan, text: '整理' })
  assert.equal(inputs[0].input.notes[0].text, '末尾')
  await run({ op: 'update', id: page.id, version: page.version, agentAllowed: false })
  await read('apply', { turnId: answer.id, edits: [{ id: page.id, from: 0, to: 0, text: '改' }] }, 409)
})

test('模型异常含原文时对话记录、页面和全局状态均不回显请求正文',async t=>{
 const {req,create}=await setup(t,{
   model: async input=>{const error=new Error('服务错误 '+JSON.stringify(input));error.status=502;throw error}
 })
 const page=await create('资料','原文内部识别串 ZZZ-33126')
 const answer=await req('/api/notes/assist/ask',{text:'问题',plan:{epoch:page.epoch,sources:[noteRef(page)]}})
 assert.equal(answer.status,'failed')
 assert.doesNotMatch(JSON.stringify(answer),/ZZZ-33126/)
 assert.doesNotMatch(JSON.stringify(await req('/api/state')),/ZZZ-33126/)
})
test('上下文批量读取只提供可见原句和相邻行，版本变化后拒绝过期请求',async t=>{
 const {req,create,run}=await setup(t)
 const page=await create('草稿','---\nkey: PRIVATE\n---\n前行\n提到 [[链接]] %%SECRET%%\n后行\n不要载入')
 const load=()=>req('/api/notes/context',{epoch:page.epoch,refs:[{id:page.id,version:page.version,points:[{line:5,target:'链接'}]}]})
 const output=await load()
 assert.deepEqual(output[page.id],[{line:5,previous:'前行',sentence:'提到 [[链接]]',next:'后行'}])
 await run({op:'update',id:page.id,version:page.version,markdown:'已经变化'})
 assert.equal((await load())[page.id],null)
})
