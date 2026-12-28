import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { appFor } from '../server/app.mjs'
import { local, one } from '../server/db.mjs'
import { fixture } from './fixture.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  const app = appFor(pool, { listModels: async () => [] })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const api = async (path, body, status = 200) => {
    const res = await fetch(base + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    assert.equal(res.status, status, path + ' -> ' + text)
    return JSON.parse(text)
  }
  const mcpRpc = async (payload, token, status = 200) => {
    const res = await fetch(base + '/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        'X-MCP-Client': 'mcp-test-client',
      },
      body: JSON.stringify(payload),
    })
    const text = await res.text()
    assert.equal(res.status, status, 'mcp -> ' + text)
    return text ? JSON.parse(text) : null
  }
  t.after(async () => {
    if (server.listening) await server[Symbol.asyncDispose]()
    await close()
  })
  await api('modules', { op: 'install', moduleId: 'mcp' })
  return { pool, base, api, mcpRpc }
}

test('HTTP MCP 鉴权、Token 轮换、三种写入模式（提案审批/直接写入/只读）、域权限与审计日志', async (t) => {
  const { api, mcpRpc } = await setup(t)
  const initial = await api('mcp')
  const token1 = initial.config.token
  assert.equal(initial.config.enabled, true)
  assert.equal(initial.config.writeMode, 'proposal')

  // Reject missing or invalid Bearer token
  await mcpRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, null, 401)
  await mcpRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, 'bad-token', 401)

  // Valid initialize + tools/list + resources/list + prompts/list
  const init = await mcpRpc(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'codex-test' } } },
    token1,
  )
  assert.equal(init.result.serverInfo.name, 'soul-stack')
  const tools = await mcpRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, token1)
  assert.ok(tools.result.tools.some((x) => x.name === 'soulstack_overview'))
  assert.ok(tools.result.tools.some((x) => x.name === 'soulstack_create_task'))

  // Seed a person with private phone to test privacy boundary
  await api('records', {
    kind: 'person',
    op: 'create',
    changes: { title: '林舟', organization: '架构组', phone: '13800138000' },
  })
  const deniedPrivate = await mcpRpc(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'soulstack_list_people', arguments: { includePrivate: true } },
    },
    token1,
  )
  assert.equal(deniedPrivate.result.isError, true)
  assert.match(deniedPrivate.result.content[0].text, /peoplePrivate/)

  const safePeople = await mcpRpc(
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'soulstack_list_people', arguments: { query: '林舟' } },
    },
    token1,
  )
  assert.equal(safePeople.result.isError, false)
  assert.equal(safePeople.result.structuredContent.people[0].name, '林舟')
  assert.equal(safePeople.result.structuredContent.people[0].phone, undefined)

  // Proposal mode: creating a task generates a pending proposal without writing to tasks yet
  const proposed = await mcpRpc(
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'soulstack_create_task', arguments: { title: 'MCP 提案待办', priority: 'high' } },
    },
    token1,
  )
  assert.equal(proposed.result.isError, false)
  assert.equal(proposed.result.structuredContent.mode, 'proposal')
  const proposalId = proposed.result.structuredContent.proposalId
  assert.ok(proposalId)

  // Approving the MCP proposal creates the task cleanly
  const approved = await api('decide', { id: proposalId, decision: 'approve' })
  assert.equal(approved.status, 'executed')

  // Switch to direct mode: create task + add subtask/note/link + get full detail + complete task
  await api('mcp/config', { writeMode: 'direct' })
  const created = await mcpRpc(
    {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'soulstack_create_task', arguments: { title: 'MCP 直写待办', tags: ['自动'] } },
    },
    token1,
  )
  const taskId = created.result.structuredContent.record.id
  assert.ok(taskId)

  await mcpRpc(
    {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'soulstack_add_task_item',
        arguments: { taskId, itemType: 'subtask', title: '核对接口' },
      },
    },
    token1,
  )
  await mcpRpc(
    {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'soulstack_add_task_item',
        arguments: { taskId, itemType: 'note', noteKind: 'decision', content: '使用 JSON-RPC 2.0' },
      },
    },
    token1,
  )
  const detail = await mcpRpc(
    {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'soulstack_get_task', arguments: { taskId } },
    },
    token1,
  )
  assert.equal(detail.result.structuredContent.subtasks.length, 1)
  assert.equal(detail.result.structuredContent.notes.length, 1)

  // Read resource & prompt
  const resToday = await mcpRpc(
    { jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: 'soulstack://today' } },
    token1,
  )
  assert.equal(resToday.result.contents[0].uri, 'soulstack://today')
  const promptBrief = await mcpRpc(
    { jsonrpc: '2.0', id: 11, method: 'prompts/get', params: { name: 'daily-briefing', arguments: {} } },
    token1,
  )
  assert.match(promptBrief.result.messages[0].content.text, /今日概览/)

  // Switch to readonly mode: write tools hidden and blocked
  await api('mcp/config', { writeMode: 'readonly' })
  const roTools = await mcpRpc({ jsonrpc: '2.0', id: 12, method: 'tools/list' }, token1)
  assert.ok(!roTools.result.tools.some((x) => x.name === 'soulstack_create_task'))
  const roWrite = await mcpRpc(
    {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'soulstack_create_task', arguments: { title: '不应创建' } },
    },
    token1,
  )
  assert.equal(roWrite.result.isError, true)

  // Rotate token -> old token rejected, new token accepted
  const rotated = await api('mcp/config', { op: 'rotate_token' })
  assert.notEqual(rotated.config.token, token1)
  await mcpRpc({ jsonrpc: '2.0', id: 14, method: 'ping' }, token1, 401)
  const pingOk = await mcpRpc({ jsonrpc: '2.0', id: 14, method: 'ping' }, rotated.config.token)
  assert.deepEqual(pingOk.result, {})

  // Audit logs recorded calls and can be cleared
  const mcpNow = await api('mcp')
  assert.ok(mcpNow.auditLogs.length >= 6)
  const cleared = await api('mcp/audit/clear', {})
  assert.equal(cleared.auditLogs.length, 0)
})

test('外部 MCP 服务登记与实时 HTTP 握手探测（discover tools）', async (t) => {
  const { base, api } = await setup(t)
  const initial = await api('mcp')
  const added = await api('mcp/servers', {
    op: 'create',
    server: {
      name: '自检 HTTP MCP',
      transport: 'http',
      url: base + '/mcp',
      headers: { Authorization: 'Bearer ' + initial.config.token },
      description: '测试外部 MCP 探测握手',
      enabled: true,
    },
  })
  const created = added.servers[0]
  assert.equal(created.name, '自检 HTTP MCP')

  const probed = await api(`mcp/servers/${created.id}/probe`, {})
  assert.equal(probed.ok, true)
  assert.ok(probed.toolCount >= 10)
  assert.ok(probed.tools.some((x) => x.name === 'soulstack_overview'))
})

test('Stdio MCP Server (server/mcp.mjs) 独立子进程握手与工具调用', async (t) => {
  const { pool } = await setup(t)
  const { database } = await one(pool, 'SELECT current_database() AS database')
  const { id: markerId } = await one(
    pool,
    `INSERT INTO tasks(title,"planDate") VALUES ('隔离数据库标记','2020-03-04') RETURNING id`,
  )
  const script = fileURLToPath(new URL('../server/mcp.mjs', import.meta.url))
  const child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      SOULSTACK_MCP_TEST_DB: database,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  t.after(() => {
    if (child.exitCode === null && !child.killed) child.kill('SIGKILL')
  })
  const done = once(child, 'close', { signal: AbortSignal.timeout(8000) })
  let buf = ''
  let errors = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    buf += chunk
  })
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    errors += chunk
  })

  child.stdin.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'stdio-test' } },
    }) + '\n',
  )
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n')
  child.stdin.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'soulstack_overview', arguments: {} },
    }) + '\n',
  )
  const create = JSON.stringify({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'soulstack_create_task', arguments: { title: '子进程提案' } },
  })
  child.stdin.write(`Content-Length: ${Buffer.byteLength(create)}\r\n\r\n${create}`)
  child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'ping' }))
  const [exit] = await done
  assert.equal(exit, 0, errors)
  const replies = buf
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(replies[0].result.serverInfo.name, 'soul-stack')
  assert.ok(replies[1].result.tools.length >= 10)
  assert.equal(replies[2].result.isError, false)
  assert.ok(replies[2].result.structuredContent.today)
  assert.deepEqual(
    replies[2].result.structuredContent.todayTasks.map((t) => t.id),
    [markerId],
  )
  const proposalId = replies[3].result.structuredContent.proposalId
  assert.equal(
    (await one(pool, 'SELECT changes FROM proposals WHERE id=$1', [proposalId])).changes.title,
    '子进程提案',
  )
  assert.deepEqual(replies[4].result, {})
})

async function scopedMcp(t) {
  const testApp = await setup(t)
  const token = (await testApp.api('mcp')).config.token
  const rpc = async (method, params = {}) =>
    (await testApp.mcpRpc({ jsonrpc: '2.0', id: 1, method, params }, token)).result
  const call = async (name, args = {}) => rpc('tools/call', { name: 'soulstack_' + name, arguments: args })
  return { ...testApp, call, rpc }
}

test('MCP 概览与状态筛选均展示计划日延误，仍可单独按截止日查询', async (t) => {
  const { pool, call } = await scopedMcp(t)
  const today = local()
  const yesterday = today.minus({ days: 1 }).toISODate()
  const tomorrow = today.plus({ days: 1 }).toISODate()
  await pool.query(
    `INSERT INTO tasks(title,"planDate","dueDate","inProgress") VALUES
      ('读书',$1,NULL,true), ('写作',$1,$2,false), ('复盘',$1,$1,false)`,
    [yesterday, tomorrow],
  )
  const overview = (await call('overview')).structuredContent
  assert.equal(overview.counts.overdueTasks, 3)
  assert.equal(overview.counts.todayTasks, 3)
  const delayed = (await call('list_tasks', { status: 'delayed' })).structuredContent
  assert.equal(delayed.count, 3)
  assert.ok(delayed.tasks.every((t) => t.taskStatusLabel === '已延误' && t.delayDays === 1))
  assert.equal(delayed.tasks.find((t) => t.title === '读书').inProgress, true)
  const due = (await call('list_tasks', { dueBefore: yesterday })).structuredContent
  assert.deepEqual(
    due.tasks.map((t) => t.title),
    ['复盘'],
  )
})

test('MCP 可读自动及手动提醒的本地时间，隐藏投递信息，概览按提醒时间合并且遵守项目权限', async (t) => {
  const { pool, api, call } = await scopedMcp(t)
  const when = local().plus({ days: 5 })
  const planDate = when.toISODate()
  const remindAt = when.minus({ days: 2 }).toISODate() + 'T22:15'
  const { record } = await api('records', {
    kind: 'task',
    op: 'create',
    changes: { title: '提交材料', planDate, remindAt },
  })
  const taskId = record.id
  await pool.query(`UPDATE tasks SET "notifyChannelIds"=ARRAY['private-channel'] WHERE id=$1`, [taskId])
  await pool.query(`UPDATE reminders SET error='private-manual' WHERE "taskId"=$1`, [taskId])
  await pool.query(`UPDATE auto_reminders SET error='private-auto' WHERE "taskId"=$1`, [taskId])
  const detail = (await call('get_task', { taskId })).structuredContent.task
  assert.equal(detail.autoRemind, true)
  assert.equal(detail.remindAt, remindAt)
  assert.equal(detail.autoReminders.length, 2)
  assert.equal(detail.autoReminders[0].time.slice(0, 10), when.minus({ days: 1 }).toISODate())
  assert.equal(detail.autoReminders[1].time.slice(0, 10), planDate)
  assert.deepEqual(
    detail.autoReminders.map((r) => r.minutes),
    [1440, 15],
  )
  for (const entry of detail.autoReminders) {
    assert.deepEqual(Object.keys(entry).sort(), ['eventAt', 'label', 'minutes', 'status', 'time'])
  }
  assert.ok(!JSON.stringify(detail).includes('private-'))
  assert.deepEqual((await call('list_tasks')).structuredContent.tasks[0], detail)
  const project = await api('records', {
    kind: 'project',
    op: 'create',
    changes: { title: '仅项目可见', dueDate: planDate },
  })
  const overview = async () => (await call('overview')).structuredContent
  assert.ok((await overview()).upcomingReminders.some((r) => r.id === project.record.id))
  await api('mcp/config', { scopes: { projects: false } })
  const scoped = await overview()
  assert.deepEqual(scoped.todayTasks, [])
  assert.deepEqual(
    scoped.upcomingReminders.map((r) => r.remindAt),
    [remindAt, ...detail.autoReminders.map((r) => r.time)],
  )
  assert.deepEqual(
    scoped.upcomingReminders.map((r) => r.source),
    ['manual', 'auto', 'auto'],
  )
  assert.ok(!/private-|仅项目可见/.test(JSON.stringify(scoped)))
  await pool.query(`UPDATE auto_reminders SET status='failed' WHERE "taskId"=$1 AND minutes=1440`, [taskId])
  assert.equal((await overview()).upcomingReminders.length, 2)
})

test('MCP 计划时刻和自动提醒可通过审批新增，授权直写可更改，关闭自动提醒不影响手动提醒', async (t) => {
  const { api, call } = await scopedMcp(t)
  const planDate = local().plus({ days: 5 }).toISODate()
  const changes = { title: '上交稿件', planDate, planTime: '16:30', autoRemind: false }
  const proposed = await call('create_task', changes)
  assert.equal(proposed.isError, false, proposed.content[0].text)
  assert.equal(proposed.structuredContent.status, 'pending_approval')
  assert.equal((await call('list_tasks')).structuredContent.count, 0)
  assert.deepEqual((await call('list_proposals')).structuredContent.proposals[0].changes, changes)
  const result = await api('decide', { id: proposed.structuredContent.proposalId, decision: 'approve' })
  assert.equal(result.status, 'executed')
  const [first] = (await call('list_tasks')).structuredContent.tasks
  assert.equal(first.planTime, changes.planTime)
  assert.equal(first.autoRemind, false)
  assert.deepEqual(first.autoReminders, [])
  const taskId = first.id
  await api('mcp/config', { writeMode: 'direct' })
  const update = (patch) => call('update_task', { taskId, ...patch })
  assert.equal((await update({ planTime: '24:00' })).isError, true)
  assert.equal((await update({ autoRemind: 'false' })).isError, true)
  const remindAt = local().plus({ days: 2 }).toISODate() + 'T09:00'
  const updated = await update({ planTime: '15:30', autoRemind: true, remindAt })
  assert.equal(updated.isError, false, updated.content[0].text)
  const second = updated.structuredContent.record
  assert.equal(second.planTime, '15:30')
  assert.equal(second.remindAt, remindAt)
  assert.equal(second.autoReminders[1].time, planDate + 'T15:15')
  const third = (await update({ planTime: null, autoRemind: false })).structuredContent.record
  assert.equal(third.planTime, null)
  assert.equal(third.remindAt, remindAt)
  assert.deepEqual(third.autoReminders, [])
})

test('MCP 可提议按小时重复的单条待办，读回截止时刻并显式修改整个系列', async (t) => {
  const { api, call } = await scopedMcp(t)
  const planDate = local().plus({ days: 2 }).toISODate()
  const changes = {
    title: '报工记录', planDate, planTime: '09:30', repeatRule: 'hourly:2',
    repeatUntil: planDate + 'T17:30', remindAt: planDate + 'T09:30',
  }
  const proposed = await call('create_task', changes)
  assert.equal(proposed.isError, false, proposed.content[0].text)
  assert.deepEqual((await call('list_proposals')).structuredContent.proposals[0].changes, changes)
  assert.equal((await call('list_tasks')).structuredContent.count, 0)
  const result = await api('decide', { id: proposed.structuredContent.proposalId, decision: 'approve' })
  assert.equal(result.status, 'executed')
  const [task] = (await call('list_tasks')).structuredContent.tasks
  assert.equal(task.repeatUntil, changes.repeatUntil)
  assert.equal(task.repeatRule, 'hourly:2')
  assert.equal(task.seriesActive, true)
  assert.deepEqual(task.autoReminders, [])
  await api('mcp/config', { writeMode: 'direct' })
  const edit = (patch) => call('update_task', { taskId: task.id, ...patch })
  assert.equal((await edit({ repeatRule: 'hourly:3' })).isError, true)
  assert.equal((await edit({ repeatScope: 'series', repeatRule: 'hourly:0' })).isError, true)
  const updated = await edit({ repeatScope: 'series', repeatRule: 'hourly:3', repeatUntil: null })
  assert.equal(updated.isError, false, updated.content[0].text)
  assert.equal(updated.structuredContent.record.repeatRule, 'hourly:3')
  assert.equal(updated.structuredContent.record.repeatUntil, null)
})

test('外部访问仅按允许的字段和记录检索，审批、回执、专注与原始会话也受授权范围限制', async (t) => {
  const { pool, call, api } = await scopedMcp(t)
  const create = async (kind, changes) => (await api('records', { kind, op: 'create', changes })).record
  const project = await create('project', { title: '工程保密条目' })
  const task = await create('task', { title: '工作单据', tags: ['归档'], projectId: project.id })
  const person = await create('person', {
    title: '样例人',
    description: '仅备注可见的测试词',
    phone: '13000000000',
  })
  await pool.query(`INSERT INTO memories(source,title,status) VALUES ('test','未确认的记忆内容','candidate');
    INSERT INTO memories(source,title,status,"validUntil") VALUES ('test','已到期的记忆内容','confirmed','2021-01-01');
    INSERT INTO memories(source,title,status) VALUES ('test','有效的记忆内容','confirmed');
    WITH c AS (INSERT INTO conversations(text, status) VALUES ('原始私人描述','ready') RETURNING id)
    INSERT INTO proposals (id,"conversationId",kind,op,changes,evidence,guards,ordinal)
    SELECT gen_random_uuid(), c.id, k,'create', jsonb_build_object('title', k || '提案', 'phone','13000000000','description','仅备注可见的测试词'),
    '原始私人描述','{"duplicates":[]}',1 FROM c CROSS JOIN unnest(ARRAY['project','person','meeting','memory']) k;
    INSERT INTO receipts (actor,kind,op,"targetId",title,after)
    SELECT 'manual','memory','create',id,title,'{}' FROM memories;`)
  await api('mcp/config', { scopes: { projects: false, learning: false } })
  const search = async (query) => (await call('search', { query })).structuredContent
  assert.equal((await search('仅备注可见的测试词')).count, 0)
  assert.equal((await search('样例人')).results[0].id, person.id)
  assert.equal((await search('工作 #归档')).results[0].id, task.id)
  assert.deepEqual(
    (await search('记忆内容')).results.map((r) => r.title),
    ['有效的记忆内容'],
  )
  const detail = (await call('get_task', { taskId: task.id })).structuredContent
  assert.equal('projectId' in detail.task, false)
  assert.equal('focusSessions' in detail, false)
  const pending = (await call('list_proposals')).structuredContent
  assert.deepEqual(
    pending.proposals.map((p) => p.kind),
    ['person'],
  )
  assert.deepEqual(
    pending.recentReceipts.filter((r) => r.kind === 'memory').map((r) => r.title),
    ['有效的记忆内容'],
  )
  assert.ok(!JSON.stringify(pending).match(/原始私人描述|13000000000|仅备注可见的测试词|工程保密条目/))
  assert.equal((await call('overview')).structuredContent.counts.pendingProposals, 1)
  assert.equal((await call('create_task', { title: '不能关联', projectId: project.id })).isError, true)
  await api('mcp/config', { scopes: { people: false } })
  assert.equal((await call('list_proposals')).structuredContent.proposals.length, 0)
  assert.equal((await search('样例人')).count, 0)
})

test('MCP 的版本检查、重复任务单次变更、置顶进展与断开模块后的 stdio 调用遵循本机规则', async (t) => {
  const { pool, call, api } = await scopedMcp(t)
  const { handleMcpRequest } = await import('../server/mcp-core.mjs')
  await api('mcp/config', { writeMode: 'direct' })
  const { record } = await api('records', {
    kind: 'task',
    op: 'create',
    changes: { title: '每周盘点', planDate: '2030-01-01', repeatRule: 'weekly' },
  })
  const taskId = record.id
  const read = async () => (await call('get_task', { taskId })).structuredContent.task
  assert.equal((await read()).version, record.version)
  const changed = await call('update_task', { taskId, version: record.version, priority: 'high' })
  assert.equal(changed.isError, false, changed.content[0].text)
  assert.equal((await read()).priority, 'high')
  assert.equal(
    (await call('update_task', { taskId, version: record.version, title: '旧的覆盖' })).isError,
    true,
  )
  assert.equal((await call('complete_task', { taskId, version: record.version })).isError, true)
  assert.equal((await call('list_tasks', { dueBefore: '2030-02-30' })).isError, true)
  assert.equal((await call('list_tasks', { limit: '3' })).isError, true)
  assert.equal(
    (await call('add_task_item', { taskId, itemType: 'note', content: '置顶内容', pinned: 'false' })).isError,
    true,
  )
  await call('add_task_item', { taskId, itemType: 'note', content: '置顶内容', pinned: true })
  const note = (await call('add_task_item', { taskId, itemType: 'note', content: '新的未置顶内容' }))
    .structuredContent
  assert.equal(note.latestNote.content, '新的未置顶内容')
  assert.equal(note.noteCount, 2)
  const stale = await read()
  await api('mcp/config', { writeMode: 'proposal' })
  const same = await call('create_task', { title: '每周盘点' })
  const pending = (await api('state')).proposals.find((p) => p.id === same.structuredContent.proposalId)
  assert.equal(pending.guards.duplicates[0].id, taskId)
  await api('modules', { op: 'uninstall', moduleId: 'mcp', purgeData: true })
  const closed = await handleMcpRequest(
    pool,
    { jsonrpc: '2.0', id: 4, method: 'initialize' },
    { transport: 'stdio' },
  )
  assert.match(closed.error?.message || '', /未安装|已卸载|已关闭/)
  const denied = await handleMcpRequest(
    pool,
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'soulstack_get_task', arguments: { taskId } },
    },
    { transport: 'stdio' },
  )
  assert.equal(denied.result?.structuredContent, undefined)
  assert.match(JSON.stringify(denied), /未安装|已卸载|已关闭/)
  assert.equal(stale.title, '每周盘点')
  assert.equal((await one(pool, 'SELECT COUNT(*)::int AS n FROM mcp_audit_logs')).n, 0)
})

async function probeTarget(t, respond) {
  const target = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const msg = JSON.parse(body)
    await respond(msg, req, res)
  })
  target.listen(0, '127.0.0.1')
  await once(target, 'listening')
  t.after(async () => {
    target.closeAllConnections()
    await target[Symbol.asyncDispose]()
  })
  return {
    name: '隔离探测',
    transport: 'http',
    url: `http://127.0.0.1:${target.address().port}/mcp`,
    enabled: true,
  }
}

test('MCP 探测能在保持连接的事件流中识别目标响应、握手会话和多页工具列表', async (t) => {
  const { api } = await setup(t)
  const received = []
  const server = await probeTarget(t, (msg, req, res) => {
    received.push([msg.method, req.headers['mcp-session-id'], msg.params?.cursor])
    if (msg.method === 'initialize') {
      res.setHeader('Mcp-Session-Id', 'probe-233')
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { serverInfo: { name: '模拟服务' }, protocolVersion: '2025-03-26' },
        }),
      )
      return
    }
    if (msg.method === 'notifications/initialized') return res.writeHead(202).end()
    if (!req.headers['mcp-session-id']) return res.writeHead(400).end()
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write(': waiting\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\r\n\r\n')
    const result = msg.params.cursor
      ? { tools: [{ name: '第二页' }] }
      : { tools: [{ name: '第一页' }], nextCursor: 'page-2' }
    res.write(`event: message\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\r\n\r\n`)
  })
  const [{ id }] = (await api('mcp/servers', { op: 'create', server })).servers
  const probed = await api(`mcp/servers/${id}/probe`, {})
  assert.equal(probed.ok, true, probed.error)
  assert.deepEqual(
    probed.tools.map((t) => t.name),
    ['第一页', '第二页'],
  )
  assert.deepEqual(received, [
    ['initialize', undefined, undefined],
    ['notifications/initialized', 'probe-233', undefined],
    ['tools/list', 'probe-233', undefined],
    ['tools/list', 'probe-233', 'page-2'],
  ])
})

test('等待外部探测期间仍能编辑和保存，旧响应不能覆盖新配置', async (t) => {
  const { api, base } = await setup(t)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const server = await probeTarget(t, async (msg, req, res) => {
    if (msg.method === 'initialize') {
      started.resolve()
      await release.promise
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: '旧地址' } } }))
    } else if (msg.method === 'notifications/initialized') res.writeHead(202).end()
    else
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: '旧地址的工具' }] } }))
  })
  const [{ id }] = (await api('mcp/servers', { op: 'create', server })).servers
  const probed = fetch(`${base}/api/mcp/servers/${id}/probe`, {
    method: 'POST',
    headers: { 'X-Soul-Stack': 'local', 'Content-Type': 'application/json' },
    body: '{}',
  })
  await Promise.race([started.promise, probed.then((res) => assert.fail('探测提前结束 ' + res.status))])
  const timer = AbortSignal.timeout(1500)
  const saved = api('mcp/servers', { op: 'update', id, server: { ...server, url: server.url + '/changed' } })
  const early = await Promise.race([saved, once(timer, 'abort').then(() => null)]).finally(() =>
    release.resolve(),
  )
  await saved
  const response = await probed
  assert.ok(early, '网络请求等待期间保存被阻塞')
  assert.equal(response.status, 409)
  const [current] = (await api('mcp')).servers
  assert.equal(current.url, server.url + '/changed')
  assert.equal(current.lastStatus, null)
  assert.deepEqual(current.discoveredTools, [])
})

test('卸载时清理 MCP 会撤销旧令牌和直接写入授权，重装后需要重新授权', async (t) => {
  const { api, mcpRpc } = await setup(t)
  const { config } = await api('mcp/config', { writeMode: 'direct', scopes: { peoplePrivate: true } })
  await api('modules', { op: 'uninstall', moduleId: 'mcp', purgeData: true })
  await api('modules', { op: 'install', moduleId: 'mcp' })
  const { config: after } = await api('mcp')
  assert.equal(after.enabled, false)
  assert.notEqual(after.token, config.token)
  assert.equal(after.writeMode, 'proposal')
  assert.equal(after.scopes.peoplePrivate, false)
  await mcpRpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, config.token, 401)
})

test('工作区快照不含 MCP 凭据，过期页面的修改不能撤回另一处配置', async (t) => {
  const { api } = await setup(t)
  const before = (await api('mcp')).config
  const form = {
    name: '快照隔离',
    transport: 'http',
    url: 'http://127.0.0.1:1/mcp',
    headers: { Authorization: 'private-header-42' },
  }
  const [server] = (await api('mcp/servers', { op: 'create', server: form })).servers
  const snapshot = JSON.stringify(await api('state'))
  assert.ok(!snapshot.includes(before.token))
  assert.ok(!snapshot.includes('private-header-42'))
  await api('mcp/config', { revision: before.revision, writeMode: 'readonly' })
  await api('mcp/config', { revision: before.revision, writeMode: 'direct' }, 409)
  await api('mcp/servers', {
    op: 'update',
    id: server.id,
    revision: server.revision,
    server: { ...form, name: '最新配置' },
  })
  await api('mcp/servers', { op: 'delete', id: server.id, revision: server.revision }, 409)
  const current = await api('mcp')
  assert.equal(current.config.writeMode, 'readonly')
  assert.equal(current.servers[0].name, '最新配置')
})
test('Stdio 探测支持跨块中文、多页列表、提前退出和格式无效的工具', async (t) => {
  const { api } = await setup(t)
  const probe = async (code) => {
    const [{ id }] = (
      await api('mcp/servers', {
        op: 'create',
        server: { name: '本机模拟服务', transport: 'stdio', command: process.execPath, args: ['-e', code] },
      })
    ).servers
    return api(`mcp/servers/${id}/probe`, {})
  }
  const child = `require('readline').createInterface({input:process.stdin}).on('line',l=>{
  const {id}=JSON.parse(l);if(!id)return
  const result=id===1?{}:id===2?{tools:[{name:"中文一"}],nextCursor:'next'}:{tools:[{name:'中文二'}]}
  const out=Buffer.from(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n')
  const n=out.indexOf('中')+1;process.stdout.write(out.subarray(0,n))
  setTimeout(()=>process.stdout.write(out.subarray(n)),10)
})`
  const ok = await probe(child)
  assert.equal(ok.ok, true, ok.error)
  assert.deepEqual(
    ok.tools.map((t) => t.name),
    ['中文一', '中文二'],
  )
  assert.equal((await probe('process.exit(1)')).ok, false)
  assert.equal((await probe(child.replace('[{name:"中文一"}]', 'false'))).ok, false)
})
