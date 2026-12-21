import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fixture } from './fixture.mjs'
import { approvalIds as all } from '../shared/approval-policy.mjs'
import { appFor } from '../server/app.mjs'
import { approvalSettings, permitsProposal, saveApprovalSettings } from '../server/approval-settings.mjs'
import { chat, decide } from '../server/chat.mjs'
import { migrate, one } from '../server/db.mjs'
import { get, list } from '../server/store.mjs'

const create = (kind, title, dependsOn = null) => ({ kind, op: 'create', changes: { title }, dependsOn })
const task = (title, dependsOn) => create('task', title, dependsOn)

async function setup(t, withApi = false) {
  const { pool, close } = await fixture()
  let base
  if (withApi) {
    const app = appFor(pool)
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(async () => {
      await server[Symbol.asyncDispose]()
      await app.locals.closeAgents?.()
    })
    base = 'http://127.0.0.1:' + server.address().port + '/api/'
  }
  t.after(close)
  const enable = async (...enabled) =>
    saveApprovalSettings(pool, { revision: (await approvalSettings(pool)).revision, enabled })
  const propose = async (text, actions, duringInference) => {
    const turn = await chat(pool, { text }, async () => {
      await duringInference?.()
      return { summary: '已生成提案', actions: actions.map((a) => ({ evidence: text, ...a })) }
    })
    assert.equal(turn.status, 'ready', turn.error)
    return (await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [turn.id]))
      .rows
  }
  const read = (p) => one(pool, 'SELECT * FROM proposals WHERE id=$1', [p.id])
  const approve = (p) => decide(pool, { id: p.id, decision: 'approve' })
  const audit = (p) => one(pool, 'SELECT automatic FROM approvals WHERE "proposalId"=$1', [p.id])
  return { pool, base, enable, propose, read, approve, audit }
}

test('对话审批默认全手动，设置接口校验来源和权限，刷新状态可核对审批来源', async (t) => {
  const { pool, base, propose, approve } = await setup(t, true)
  const state = async (tag) => {
    const response = await fetch(base + 'state', { headers: tag ? { 'If-None-Match': tag } : {} })
    assert.equal(response.status, 200)
    return { ...(await response.json()), tag: response.headers.get('etag') }
  }
  const save = async (body, source = 'local') => {
    const response = await fetch(base + 'approval-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': source },
      body: JSON.stringify(body),
    })
    await response.arrayBuffer()
    return response.status
  }
  const [old] = await propose('添加待办领快递', [task('领快递')])
  assert.equal(old.status, 'pending')
  const initial = await state()
  assert.deepEqual(initial.approvalSettings, { revision: null, enabled: [] })
  const grant = { revision: null, enabled: ['task.create'] }
  assert.equal(await save(grant, 'invalid'), 403)
  for (const enabled of [['task.*'], ['task.create', 'task.create'], ['__proto__'], 'all', [true]])
    assert.equal(await save({ revision: null, enabled }), 400)
  assert.deepEqual((await Promise.all([save(grant), save(grant)])).sort(), [200, 409])
  const updated = await state(initial.tag)
  assert.deepEqual(updated.approvalSettings.enabled, grant.enabled)
  assert.ok(updated.approvalSettings.revision)
  assert.equal(updated.proposals[0].status, 'pending')
  await migrate(pool)
  assert.deepEqual(await approvalSettings(pool), updated.approvalSettings)
  await approve(old)
  const [next] = await propose('添加待办去超市', [task('去超市')])
  const { proposals } = await state()
  assert.equal(proposals.find((p) => p.id === old.id).automatic, false)
  assert.equal(proposals.find((p) => p.id === next.id).automatic, true)
})

test('仅授权更新待办，混合提案中新增待办和项目仍待审批，重复批准不会重复写入', async (t) => {
  const { pool, enable, propose, approve, audit } = await setup(t)
  const [original] = await propose('添加待办借画具', [task('借画具')])
  const targetId = (await approve(original)).receipt.targetId
  await enable('task.update')
  const [update, other, project] = await propose('借画具的说明改成下班前，添加待办订票和项目画展', [
    { kind: 'task', op: 'update', targetId, changes: { description: '下班前' } },
    task('订票'),
    create('project', '画展'),
  ])
  assert.equal(update.status, 'executed', update.error)
  assert.deepEqual(await audit(update), { automatic: true })
  assert.deepEqual((await approve(update)).receipt, update.receipt)
  assert.equal((await get(pool, 'task', targetId)).description, '下班前')
  assert.equal((await list(pool, 'task')).length, 1)
  assert.equal((await list(pool, 'project')).length, 0)
  for (const p of [other, project]) {
    assert.equal(p.status, 'pending')
    assert.equal(await audit(p), undefined)
  }
})

test('全部自动仍遵守只读意图，重复待办留给用户选择，独立及关联提案正常执行', async (t) => {
  const { pool, enable, propose, audit } = await setup(t)
  await enable(...all)
  assert.deepEqual(await propose('只讨论要不要借画具，不要做任何修改', [task('借画具')]), [])
  await propose('添加待办借画具', [task('借画具')])
  const [duplicate, project, child] = await propose('添加待办借画具，并新建项目画展，安排布展', [
    task('借画具'),
    create('project', '画展'),
    task('布展', 1),
  ])
  assert.equal(duplicate.status, 'pending')
  assert.ok(duplicate.guards.duplicates.length)
  assert.equal(await audit(duplicate), undefined)
  for (const p of [project, child]) {
    assert.equal(p.status, 'executed', p.error)
    assert.deepEqual(await audit(p), { automatic: true })
  }
  assert.equal((await get(pool, 'task', child.receipt.targetId)).projectId, project.receipt.targetId)
  assert.equal((await list(pool, 'task')).length, 2)
})

test('只授权待办时子项等待项目审批，手动批准项目后才创建关联待办', async (t) => {
  const { pool, enable, propose, read, approve, audit } = await setup(t)
  await enable('task.create')
  const [parent, child] = await propose('新建画展项目，安排布展', [
    create('project', '画展'),
    task('布展', 0),
  ])
  assert.equal(parent.status, 'pending')
  assert.equal(child.status, 'waiting')
  assert.deepEqual(await audit(child), { automatic: true })
  assert.equal((await list(pool, 'task')).length, 0)
  const approved = await approve(parent)
  assert.deepEqual(await audit(parent), { automatic: false })
  assert.equal((await read(child)).status, 'executed')
  assert.equal((await list(pool, 'task'))[0].projectId, approved.receipt.targetId)
})

test('收回授权只撤销尚未执行的自动审批，手动批准的等待项继续有效', async (t) => {
  const { pool, enable, propose, read, approve, audit } = await setup(t)
  await enable('task.create')
  const [parent, auto, manual] = await propose('新建画展项目，添加待办借画具和里程碑开幕', [
    create('project', '画展'),
    task('借画具', 0),
    create('milestone', '开幕', 0),
  ])
  assert.equal(auto.status, 'waiting')
  assert.equal((await approve(manual)).status, 'waiting')
  await enable()
  assert.equal((await read(auto)).status, 'pending')
  assert.equal(await audit(auto), undefined)
  assert.equal((await read(manual)).status, 'waiting')
  assert.deepEqual(await audit(manual), { automatic: false })
  await approve(parent)
  assert.equal((await read(manual)).status, 'executed')
  assert.equal((await list(pool, 'task')).length, 0)
  assert.equal((await approve(auto)).status, 'executed')
  assert.deepEqual(await audit(auto), { automatic: false })
})

test('生成中新增的授权不能追溯生效，生成中收回的授权即时生效', async (t) => {
  const { pool, enable, propose, audit } = await setup(t)
  const [before] = await propose('添加待办借画具', [task('借画具')], () => enable('task.create'))
  const [after] = await propose('添加待办归还画具', [task('归还画具')], () => enable())
  for (const p of [before, after]) {
    assert.equal(p.status, 'pending')
    assert.equal(await audit(p), undefined)
  }
  assert.equal((await list(pool, 'task')).length, 0)
})

test('附带操作需一并授权，冲突记忆和清空扩展数据始终手动审批', () => {
  const file = { ...task('布展'), guards: { duplicates: [], attachmentIds: ['file'] } }
  assert.equal(permitsProposal(['task.create'], file), false)
  assert.equal(permitsProposal(['task.create', 'task.attach'], file), true)
  const extension = { ...create('extension', '借展台账'), guards: { duplicates: [] } }
  assert.equal(permitsProposal(['extension.create'], extension), false)
  assert.equal(permitsProposal(['extension.create', 'extension.install'], extension), true)
  const uninstall = { ...extension, op: 'uninstall', changes: { purgeData: true } }
  assert.equal(permitsProposal(all, uninstall), false)
  const memory = { ...create('memory', '颜色偏好'), guards: { duplicates: [], conflicts: ['other'] } }
  assert.equal(permitsProposal(all, memory), false)
})

test('文字对话的自动授权不替代语音确认', async (t) => {
  const { pool, enable } = await setup(t)
  await enable(...all)
  const text = '新增待办领取快递'
  const turn = await chat(pool, { text, channel: 'voice' }, async () => ({
    summary: '请核对',
    actions: [{ ...task('领取快递'), evidence: text }],
  }))
  assert.equal(turn.status, 'ready', turn.error)
  const p = await one(pool, 'SELECT status FROM proposals WHERE "conversationId"=$1', [turn.id])
  assert.equal(p.status, 'pending')
  assert.equal((await list(pool, 'task')).length, 0)
})

test('同轮写入后出现新的记忆冲突时保留人工核对项', async (t) => {
  const { enable, propose, audit } = await setup(t)
  await enable('memory.create')
  const [morning, evening] = await propose(
    '记住工作日早上七点学习英语，工作日晚上九点学习英语',
    ['工作日早上七点学习英语', '工作日晚上九点学习英语'].map((title) => ({
      kind: 'memory',
      op: 'create',
      changes: { title, scope: '工作日', tags: ['英语', '学习'] },
    })),
  )
  assert.equal(morning.status, 'executed')
  assert.equal(evening.status, 'pending')
  assert.match(evening.guards.reviewReason, /冲突/)
  assert.equal(await audit(evening), undefined)
})

test('旧窗口和重试不能使用新打开的自动授权', async (t) => {
  const { pool, enable } = await setup(t)
  const old = await enable('task.create')
  await enable('task.create', 'project.create')
  for (const approvalRevision of [old.revision, null]) {
    const text = '新建待办领快递'
    const turn = await chat(pool, { text, approvalRevision }, async () => ({
      summary: '新建待办',
      actions: [{ ...task('领快递'), evidence: text }],
    }))
    const p = await one(pool, 'SELECT status FROM proposals WHERE "conversationId"=$1', [turn.id])
    assert.equal(p.status, 'pending')
  }
})
