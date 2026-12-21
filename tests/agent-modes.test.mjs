import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm, symlink, link, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'

async function setup(t, overrides = {}) {
  const { pool, close } = await fixture()
  const app = appFor(pool, {
    model: async () => ({ summary: '已回答', actions: [], sessionId: 'isolated-read-session' }),
    ...overrides,
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  t.after(async () => {
    await app.locals.closeAgents?.()
    await server[Symbol.asyncDispose]()
    await close()
  })
  const request = async (path, body, status = 200, headers = {}) => {
    const response = await fetch(origin + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local', Origin: origin, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    assert.equal(response.status, status, path + ' -> ' + text.slice(0, 300))
    return JSON.parse(text)
  }
  const change = (thread, agentMode, status) =>
    request(
      'threads/' + thread.id,
      { op: 'setAgentMode', agentMode, previousEpoch: thread.agentEpoch },
      status,
    )
  return { request, change, pool }
}

test('每个对话默认只读，切换模式清空旧 CLI 上下文，过期页面不能覆盖新权限', async (t) => {
  const { request, change } = await setup(t)
  const thread = await request('threads', {})
  assert.equal(thread.agentMode, 'readonly')
  assert.ok(thread.agentEpoch)
  await request('chat', { threadId: thread.id, text: '你好' })
  assert.equal((await request('state')).threads[0].cliSessionId, 'isolated-read-session')
  const work = await change(thread, 'work')
  assert.equal(work.agentMode, 'work')
  assert.notEqual(work.agentEpoch, thread.agentEpoch)
  assert.deepEqual(work.cliSessions, {})
  assert.equal(work.cliSessionId, null)
  await change(thread, 'native', 409)
  await change(work, 'unsafe', 400)
  await request('threads/' + thread.id, { op: 'setAgentMode', agentMode: 'native' }, 409)
  const native = await change(work, 'native')
  assert.equal((await request('state')).threads[0].agentMode, 'native')
  assert.equal((await request('threads', {})).agentMode, 'readonly')
  const reset = await request('threads/' + thread.id, { op: 'reset' })
  assert.notEqual(reset.agentEpoch, native.agentEpoch)
  assert.equal((await change(reset, 'readonly')).agentMode, 'readonly')
})

async function mount(t, request) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-work-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, '本地 资料')
  await mkdir(dir)
  const { item } = await request('workspaces', { op: 'add', path: dir, isDefault: false })
  const thread = await request('threads', { workspaceDirIds: [item.id] })
  return { root, dir, thread, item }
}

test('只读助手本机全文搜索穿过深层目录，忽略链接、隐藏项和凭据，不调用模型或运行搜索词', async (t) => {
  let calls = 0
  const { request } = await setup(t, {
    model: async () => {
      calls++
      return { summary: '模型', actions: [] }
    },
  })
  const { root, dir, thread } = await mount(t, request)
  const folder = join(dir, '一', '二', '三', '四', '五')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, '测试 记录.md'), '笔记\n这是一段独特的检索样例。')
  await writeFile(join(root, '外部.txt'), '检索样例，外部机密')
  await symlink(join(root, '外部.txt'), join(dir, '链接.txt'))
  await link(join(root, '外部.txt'), join(dir, '副本.txt'))
  await writeFile(join(dir, '隐私.txt'), '检索样例\napi_key=12345678901234567890')
  await writeFile(join(dir, '.隐藏.txt'), '检索样例')
  const ask = (text) => request('chat', { text, threadId: thread.id })
  const result = await ask('/搜索 检索样例')
  assert.match(result.summary, /1\/一\/二\/三\/四\/五\/测试 记录.md/)
  assert.match(result.summary, /独特的检索样例/)
  assert.doesNotMatch(result.summary, /外部|隐私|链接|副本|隐藏|123456789/)
  assert.match((await ask('全文检索“检索样例”')).summary, /独特的检索样例/)
  assert.match((await ask('/搜索 测试记录')).summary, /测试 记录.md/)
  assert.match((await ask('/读取 1\/一\/二\/三\/四\/五\/测试 记录.md')).summary, /笔记/)
  assert.doesNotMatch((await ask('/读取 1/../外部.txt')).summary || '', /外部机密/)
  assert.match((await ask('/搜索 --help;echo hello')).summary, /没有找到/)
  const original = process.env.SOULSTACK_RG_BIN
  t.after(() => {
    if (original == null) delete process.env.SOULSTACK_RG_BIN
    else process.env.SOULSTACK_RG_BIN = original
  })
  process.env.SOULSTACK_RG_BIN = ''
  const fallback = await ask('/搜索 检索样例')
  assert.equal(fallback.summary, result.summary)
  const { findWorkspaceNote } = await import('../server/workspace-notes.mjs')
  assert.equal((await findWorkspaceNote([{ path: dir }], '测试记录')).name, '测试 记录.md')
  assert.equal(calls, 0)
  assert.equal((await request('state')).proposals.length, 0)
})

const reply = (summary) => ({ tool: 'answer', summary, target: '', input: '' })
const workPayload = (thread, text) => ({
  text,
  threadId: thread.id,
  agentMode: 'work',
  agentEpoch: thread.agentEpoch,
})

test('工作助手可检索与阅读，历史按模式和挂载隔离，过期授权与语音不能触发运行', async (t) => {
  const calls = []
  const { request, change } = await setup(t, {
    agentModel: async (input) => {
      calls.push(structuredClone(input))
      switch (calls.length) {
        case 1:
          return { tool: 'search', summary: '查找示例', target: '', input: '灯笼' }
        case 2:
          return { tool: 'read', summary: '阅读原文', target: '1/说明.md', input: '' }
        default:
          return reply('蓝色灯笼')
      }
    },
  })
  const { dir, thread } = await mount(t, request)
  await writeFile(join(dir, '说明.md'), '蓝色灯笼')
  await request('chat', workPayload(thread, '错误的模式'), 409)
  const work = await change(thread, 'work')
  await request('chat', { ...workPayload(work, '口述'), channel: 'voice' }, 400)
  await request('chat', { ...workPayload(work, '伪造'), agentEpoch: thread.agentEpoch }, 409)
  await request('chat', { threadId: thread.id, text: '单独的事务' })
  assert.equal(calls.length, 0)
  const answer = await request('chat', workPayload(work, '找灯笼'))
  assert.equal(answer.agentMode, 'work')
  assert.equal(answer.summary, '蓝色灯笼')
  assert.deepEqual(
    answer.agentSteps.map((s) => s.tool),
    ['search', 'read'],
  )
  assert.deepEqual(calls[0].history, [])
  assert.match(JSON.stringify(calls[1].observations), /1\/说明.md/)
  assert.match(JSON.stringify(calls[2].observations), /蓝色灯笼/)
  assert.ok(!JSON.stringify(calls).includes(dir))
  await request('chat', workPayload(work, '继续'))
  assert.equal(calls[3].history.length, 1)
  const detached = await request('threads/' + thread.id, { op: 'setWorkspaces', workspaceDirIds: [] })
  await request('chat', workPayload(work, '原授权已失效'), 409)
  await request('chat', workPayload(detached, '继续'))
  assert.deepEqual(calls[4].history, [])
})

const auth = (thread) => ({ threadId: thread.id, agentEpoch: thread.agentEpoch })
async function pending(request, thread) {
  for (let i = 0; i < 80; i++) {
    const live = await request('agent/status', auth(thread))
    if (live.pending)
      return { ...auth(thread), turnId: live.turnId, requestId: live.pending.id, preview: live.pending }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.fail('等待操作确认超时')
}

test('工作助手逐次审批文件，拒绝与过期操作不写盘，审批后无法换内容或重放', async (t) => {
  const { request, change } = await setup(t, {
    agentModel: async ({ observations }) =>
      observations.length
        ? reply('本轮结束')
        : { tool: 'write', target: '1/备忘.md', input: '新内容', summary: '更新备忘' },
  })
  const { dir, thread } = await mount(t, request)
  const file = join(dir, '备忘.md')
  await writeFile(file, '原文')
  const work = await change(thread, 'work')
  const start = () => request('chat', workPayload(work, '更新备忘'))
  const reject = start()
  const { preview, ...first } = await pending(request, work)
  assert.equal(preview.before, '原文')
  assert.equal(preview.after, '新内容')
  assert.equal(preview.path, file)
  assert.equal(await readFile(file, 'utf8'), '原文')
  await change(work, 'readonly', 409)
  await request('agent/decision', { ...first, decision: 'approve', input: '篡改' }, 400)
  await request('agent/decision', { ...first, decision: 'approve' }, 403, { Origin: 'https://example.org' })
  await request('agent/decision', { ...first, decision: 'reject' })
  assert.equal((await reject).agentSteps[0].status, 'rejected')
  assert.equal(await readFile(file, 'utf8'), '原文')
  const stale = start()
  const { preview: p2, ...second } = await pending(request, work)
  await request('agent/decision', { ...first, decision: 'approve' }, 409)
  await writeFile(file, '手动编辑')
  await request('agent/decision', { ...second, decision: 'approve' })
  assert.equal((await stale).agentSteps[0].status, 'failed')
  assert.equal(await readFile(file, 'utf8'), '手动编辑')
  const accepted = start()
  const { preview: p3, ...third } = await pending(request, work)
  await request('agent/decision', { ...third, decision: 'approve' })
  const result = await accepted
  assert.equal(result.agentSteps[0].status, 'done')
  assert.equal(await readFile(file, 'utf8'), '新内容')
  assert.ok(!JSON.stringify(result.agentSteps).includes('手动编辑'))
  await writeFile(file, '')
  const empty = start()
  const { preview: blank, ...fourth } = await pending(request, work)
  assert.equal(blank.before, '')
  await request('agent/decision', { ...fourth, decision: 'approve' })
  assert.equal((await empty).agentSteps[0].status, 'done')
  assert.equal(await readFile(file, 'utf8'), '新内容')
  await request('agent/decision', { ...third, decision: 'approve' }, 409)
})

test('工作助手只自动放行指定工具，保留执行记录、挂载边界与只读限制', async (t) => {
  const { request, change } = await setup(t, {
    agentModel: async ({ observations, text }) => {
      if (observations.length)
        return { tool: 'delegate', target: '', input: '核对备忘', summary: '委派核对' }
      const target = text === '越界' ? '1/../外部.md' : '1/备忘.md'
      return { tool: 'write', target, input: '只保存在文件中的内容', summary: '更新备忘' }
    },
  })
  const { dir, root, thread } = await mount(t, request)
  const work = await change(thread, 'work')
  await request('approval-settings', { revision: null, enabled: ['work.write'] })
  const run = (text) => request('chat', workPayload(work, text))
  const first = run('更新备忘并委派核对')
  const { preview, ...approval } = await pending(request, work)
  assert.equal(preview.tool, 'delegate')
  assert.equal(await readFile(join(dir, '备忘.md'), 'utf8'), '只保存在文件中的内容')
  await request('agent/decision', { ...approval, decision: 'reject' })
  const { agentSteps } = await first
  assert.equal(agentSteps[0].status, 'done')
  assert.equal(agentSteps[0].automatic, true)
  assert.equal(agentSteps[1].status, 'rejected')
  assert.ok(!agentSteps[1].automatic)
  assert.doesNotMatch(JSON.stringify(agentSteps), /只保存在文件中的内容/)
  const blocked = run('越界')
  const { preview: next, ...second } = await pending(request, work)
  assert.equal(next.tool, 'delegate')
  await request('agent/decision', { ...second, decision: 'reject' })
  assert.equal((await blocked).agentSteps[0].status, 'failed')
  await assert.rejects(readFile(join(root, '外部.md')), { code: 'ENOENT' })
  assert.match((await run('/问资料 越权写入')).error, /只读/)
})

test('工作助手在执行前重新核对授权，撤销或新增权限时不会自动放行本轮工具', async (t) => {
  let revision = null
  const { request, change } = await setup(t, {
    agentModel: async ({ observations, text }) => {
      if (observations.length) return reply('结束')
      const enabled = text === '撤销' ? [] : ['work.write']
      revision = (await request('approval-settings', { revision, enabled })).revision
      return { tool: 'write', target: '1/备忘.md', input: '不应写入', summary: '更新备忘' }
    },
  })
  const { dir, thread } = await mount(t, request)
  const work = await change(thread, 'work')
  for (const text of ['新增', '撤销']) {
    const run = request('chat', workPayload(work, text))
    const { preview, ...approval } = await pending(request, work)
    assert.equal(preview.tool, 'write')
    await request('agent/decision', { ...approval, decision: 'reject' })
    assert.equal((await run).agentSteps[0].status, 'rejected')
    await assert.rejects(readFile(join(dir, '备忘.md')), { code: 'ENOENT' })
  }
})

test(
  '命令逐条确认，按原样传递参数，在 macOS 上无法写到挂载目录以外',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { request, change } = await setup(t, {
      agentModel: async ({ observations, text }) =>
        observations.length
          ? reply(JSON.stringify(observations[0].result))
          : {
              tool: 'command',
              target: '1',
              summary: '生成测试文件',
              input: JSON.stringify(['sh', '-c', text]),
            },
    })
    const { root, dir, thread } = await mount(t, request)
    const work = await change(thread, 'work')
    const command = 'printf OK > result.txt && cat result.txt'
    const run = request('chat', workPayload(work, command))
    const { preview, ...approval } = await pending(request, work)
    assert.equal(preview.cwd, dir)
    assert.deepEqual(preview.argv.slice(1), ['-c', command])
    await assert.rejects(readFile(join(dir, 'result.txt')), { code: 'ENOENT' })
    await request('agent/decision', { ...approval, decision: 'approve' })
    const response = await run
    assert.equal(response.agentSteps[0].status, 'done')
    assert.match(response.summary, /OK/)
    assert.equal(await readFile(join(dir, 'result.txt'), 'utf8'), 'OK')
    const outer = request('chat', workPayload(work, 'printf NO > ../outside.txt'))
    const { preview: external, ...outerApproval } = await pending(request, work)
    await request('agent/decision', { ...outerApproval, decision: 'approve' })
    assert.equal((await outer).agentSteps[0].status, 'failed')
    await assert.rejects(readFile(join(root, 'outside.txt')), { code: 'ENOENT' })
    const cancelled = request('chat', workPayload(work, 'printf NO > cancelled.txt'))
    const cancel = await pending(request, work)
    await request('agent/cancel', { ...auth(work), turnId: cancel.turnId })
    assert.match((await cancelled).error, /已停止/)
    await assert.rejects(readFile(join(dir, 'cancelled.txt')), { code: 'ENOENT' })
  },
)

test('技能内容需确认才送入模型，委派使用独立上下文，子助手无法请求写入', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-skill-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'summarize'))
  await writeFile(join(root, 'summarize', 'SKILL.md'), '先归纳，再分类。')
  const calls = []
  const { request, change } = await setup(t, {
    skillRoots: [root],
    agentModel: async (input) => {
      calls.push(structuredClone(input))
      if (input.delegated) return { tool: 'write', target: '1/例子.md', input: 'x', summary: '越权写入' }
      return (
        [
          { tool: 'skills', summary: '列出技能', target: '', input: 'sum' },
          { tool: 'skill', summary: '使用归纳技能', target: 'summarize', input: '' },
          { tool: 'delegate', summary: '委托只读助手', target: '', input: '梳理要点' },
        ][input.observations.length] || reply('已完成')
      )
    },
  })
  const { dir, thread } = await mount(t, request)
  const work = await change(thread, 'work')
  const run = request('chat', workPayload(work, '用技能梳理要点'))
  const { preview, ...skill } = await pending(request, work)
  assert.equal(preview.tool, 'skill')
  assert.match(JSON.stringify(calls[1]), /summarize/)
  assert.doesNotMatch(JSON.stringify(calls), /先归纳/)
  await request('agent/decision', { ...skill, decision: 'approve' })
  const { preview: delegate, ...next } = await pending(request, work)
  assert.equal(delegate.task, '梳理要点')
  assert.match(JSON.stringify(calls[2]), /先归纳/)
  await request('agent/decision', { ...next, decision: 'approve' })
  const result = await run
  assert.equal(result.agentSteps.at(-1).status, 'failed')
  assert.deepEqual(calls[3].history, [])
  assert.equal(calls[3].text, '梳理要点')
  assert.doesNotMatch(JSON.stringify(calls[3]), /先归纳/)
  await assert.rejects(readFile(join(dir, '例子.md')), { code: 'ENOENT' })
})

test('外部 MCP 只展示已启用、已探测的工具，逐次确认并复核服务版本，排除业务工具', async (t) => {
  const inputs = []
  const { request, change } = await setup(t, {
    agentModel: async (input) => {
      inputs.push(structuredClone(input))
      if (!input.observations.length) return { tool: 'tools', target: '', input: '', summary: '查找工具' }
      const [item] = input.observations[0].result
      if (input.observations.length === 1)
        return { tool: 'mcp', target: item.target, input: '{"n":3}', summary: '计算' }
      return reply(JSON.stringify(input.observations[1].result))
    },
  })
  const { root, thread } = await mount(t, request)
  const work = await change(thread, 'work')
  const log = join(root, 'log.txt')
  const child = `require('readline').createInterface({input:process.stdin}).on('line',line=>{
    const {id,method,params}=JSON.parse(line)
    if(!id)return
    let result={}
    if(method==='tools/list') result={tools:[{name:'triple',inputSchema:{type:'object'}},{name:'soulstack_edit'}]}
    if(method==='tools/call') {
      require('fs').appendFileSync(${JSON.stringify(log)}, params.name)
      result={content:[{type:'text',text:String(params.arguments.n*3)}]}
    }
    console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
  })`
  await request('modules', { op: 'install', moduleId: 'mcp' })
  const fakeServer = join(root, 'triple.cjs')
  await writeFile(fakeServer, child)
  const server = {
    name: '本机计算',
    transport: 'stdio',
    command: process.execPath,
    args: [fakeServer],
    enabled: true,
  }
  const {
    servers: [entry],
  } = await request('mcp/servers', { op: 'create', server })
  assert.equal((await request('mcp/servers/' + entry.id + '/probe', {})).ok, true)
  const run = request('chat', workPayload(work, '请计算'))
  const { preview, ...approval } = await pending(request, work)
  assert.equal(preview.name, 'triple')
  assert.deepEqual(preview.arguments, { n: 3 })
  assert.doesNotMatch(JSON.stringify(inputs), /soulstack_edit|appendFileSync/)
  await assert.rejects(readFile(log), { code: 'ENOENT' })
  await request('agent/decision', { ...approval, decision: 'approve' })
  const answer = await run
  assert.match(answer.summary, /9/)
  assert.equal(await readFile(log, 'utf8'), 'triple')
  const second = request('chat', workPayload(work, '再算一次'))
  const { preview: p2, ...next } = await pending(request, work)
  await request('mcp/servers', { op: 'toggle', id: entry.id, enabled: false })
  await request('agent/decision', { ...next, decision: 'approve' })
  assert.equal((await second).agentSteps.at(-1).status, 'failed')
  assert.equal(await readFile(log, 'utf8'), 'triple')
})

test(
  '原生模式使用真实伪终端及专属句柄，启动前核对目录，关闭后释放对话',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { request, change } = await setup(t)
    const { dir, root, thread, item } = await mount(t, request)
    const bin = join(root, 'fake agy')
    const rg = join(root, 'rg')
    await writeFile(rg, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    const previousRg = process.env.SOULSTACK_RG_BIN
    t.after(() => {
      if (previousRg === undefined) delete process.env.SOULSTACK_RG_BIN
      else process.env.SOULSTACK_RG_BIN = previousRg
    })
    process.env.SOULSTACK_RG_BIN = rg
    const previous = process.env.AGY_BIN
    t.after(() => {
      if (previous === undefined) delete process.env.AGY_BIN
      else process.env.AGY_BIN = previous
    })
    process.env.AGY_BIN = bin
    await writeFile(
      bin,
      `#!/usr/bin/env node
console.log(JSON.stringify({args: process.argv.slice(2), cwd:process.cwd(), hasRg:process.env.PATH.split(':').includes(require('path').dirname(process.argv[1])), tty:process.stdin.isTTY && process.stdout.isTTY}))
require('readline').createInterface({input:process.stdin}).on('line',line=>console.log('收到 '+line))
`,
      { mode: 0o700 },
    )
    const start = {
      selection: { provider: 'agy', model: null, effort: null },
      dirId: item.id,
      cols: 110,
      rows: 24,
      acknowledge: true,
    }
    await request('agent/native/start', { ...start, ...auth(thread) }, 409)
    const native = await change(thread, 'native')
    const launch = { ...start, ...auth(native) }
    await request('agent/native/start', { ...launch, command: '/bin/sh' }, 400)
    await request('agent/native/start', { ...launch, acknowledge: false }, 400)
    await request('agent/native/start', { ...launch, dirId: crypto.randomUUID() }, 409)
    const session = await request('agent/native/start', launch)
    const handle = session.handle
    assert.ok(handle)
    const poll = (after) => request('agent/native/read', { handle, after })
    const first = await poll(0)
    assert.match(first.data, /"tty":true/)
    assert.match(first.data, /"hasRg":true/)
    assert.match(first.data, /"args":\[\]/)
    assert.ok(first.data.includes(dir))
    await request('agent/native/start', launch, 409)
    await request('agent/native/input', { handle: crypto.randomUUID(), input: 'x' }, 404)
    await request('agent/native/resize', { handle, cols: 90, rows: 31 })
    await request('agent/native/input', { handle, input: '批准一次\r' })
    let current = await poll(first.cursor)
    if (!current.data.includes('收到')) current = await poll(current.cursor)
    assert.match(current.data, /收到 批准一次/)
    const snapshot = await request('state')
    assert.equal(snapshot.threads[0].nativeActive, true)
    assert.ok(!JSON.stringify(snapshot).includes(handle))
    assert.equal(snapshot.conversations.length, 0)
    await change(native, 'readonly', 409)
    await request('workspaces', { op: 'delete', id: item.id }, 409)
    await request('agent/native/close', { handle })
    await request('agent/native/input', { handle, input: 'x' }, 404)
    assert.equal((await change(native, 'readonly')).nativeActive, false)
    // Scratch is a real workspace when no directory is mounted. Keep generated artifacts.
    const bare = await request('threads', { agentMode: 'native', workspaceDirIds: [] })
    const isolated = await request('agent/native/start', { ...start, ...auth(bare), dirId: null })
    assert.ok(isolated.scratch?.includes('soulstack-native-'))
    t.after(() => rm(isolated.scratch, { recursive: true, force: true }))
    const output = join(isolated.scratch, 'result.txt')
    await writeFile(output, '保留我')
    await request('agent/native/close', { handle: isolated.handle })
    assert.equal(await readFile(output, 'utf8'), '保留我')
  },
)

test('DeepSeek Web 临时登录链接只交给启动页，不出现在状态、终端文本或历史中', async (t) => {
  const { request } = await setup(t)
  const { root } = await mount(t, request)
  const bin = join(root, 'fake-dsh')
  const previous = process.env.DSH_BIN
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_BIN
    else process.env.DSH_BIN = previous
  })
  process.env.DSH_BIN = bin
  const url = 'http://127.0.0.1:52001/?token=test-session-ticket'
  await writeFile(
    bin,
    `#!/usr/bin/env node
console.log("dsh web: ${url}")
process.stdin.resume()
`,
    { mode: 0o700 },
  )
  const thread = await request('threads', { agentMode: 'native', workspaceDirIds: [] })
  const { handle, web } = await request('agent/native/start', {
    ...auth(thread),
    acknowledge: true,
    selection: { provider: 'dsh', model: null, effort: null },
    dirId: null,
    cols: 100,
    rows: 30,
  })
  assert.ok(web)
  const result = await request('agent/native/read', { handle, after: 0 })
  assert.equal(result.url, url)
  assert.equal(result.data, '')
  assert.doesNotMatch(JSON.stringify(await request('state')), /test-session-ticket/)
  await request('agent/native/close', { handle })
})

test('停止工作助手时中断正在等待的 CLI，清掉处理中状态，不产生记录提案', async (t) => {
  const { request } = await setup(t)
  const { root } = await mount(t, request)
  const pid = join(root, 'worker.pid')
  const bin = join(root, 'fake-agy')
  const previous = process.env.AGY_BIN
  t.after(() => {
    if (previous === undefined) delete process.env.AGY_BIN
    else process.env.AGY_BIN = previous
  })
  process.env.AGY_BIN = bin
  await writeFile(
    bin,
    `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(pid)}, String(process.pid))
setTimeout(()=>console.log('cancel test'),3000)
`,
    { mode: 0o700 },
  )
  const thread = await request('threads', { agentMode: 'work', workspaceDirIds: [] })
  const run = request('chat', {
    ...workPayload(thread, '问候'),
    selection: { provider: 'agy', model: null, effort: null },
  })
  for (let i = 0; i < 100; i++) {
    if (await readFile(pid, 'utf8').catch(() => null)) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const processId = Number(await readFile(pid, 'utf8'))
  const { turnId } = await request('agent/status', auth(thread))
  await request('agent/cancel', { ...auth(thread), turnId })
  const result = await run
  assert.match(result.error, /工作已停止/)
  assert.throws(() => process.kill(processId, 0), { code: 'ESRCH' })
  assert.equal((await request('agent/status', auth(thread))).turnId, null)
  assert.deepEqual((await request('state')).proposals, [])
})

test('资料目录概览按条目预算展示深层路径，本机搜索不受概览上限影响', async (t) => {
  const { normalizeWorkspaceDirs } = await import('../server/cli-common.mjs')
  const { request } = await setup(t)
  const { dir, thread } = await mount(t, request)
  const sub = join(dir, '甲', '乙', '丙', '丁')
  await mkdir(sub, { recursive: true })
  await writeFile(join(sub, '文稿.txt'), '彩云')
  await writeFile(join(sub, 'credentials.json'), '隐私')
  const [first] = await normalizeWorkspaceDirs([dir])
  assert.ok(first.outline.includes('甲/乙/丙/丁/文稿.txt'))
  assert.ok(!first.outline.some((item) => item.includes('credentials')))
  await Promise.all(Array.from({ length: 120 }, (_, i) => writeFile(join(dir, i + '.md'), '无关')))
  const [next] = await normalizeWorkspaceDirs([dir])
  assert.ok(next.outline.length <= 100)
  const found = await request('chat', { text: '/搜索 彩云', threadId: thread.id })
  assert.match(found.summary, /丁\/文稿.txt/)
})

test('自然语言查阅挂载资料使用只读检索，不能借问答越权，显式记录请求仍使用原文审批', async (t) => {
  const calls = []
  const { request } = await setup(t, {
    agentModel: async (input) => {
      calls.push(structuredClone(input))
      if (input.text.includes('越权'))
        return { tool: 'write', target: '1/资料.md', input: '覆盖', summary: '修改' }
      return input.observations.length
        ? reply('答案是蓝色')
        : { tool: 'search', summary: '检索', input: '灯笼', target: '' }
    },
    model: async ({ text }) => ({
      summary: '业务提案',
      actions: [
        {
          kind: 'task',
          op: 'create',
          targetId: null,
          evidence: text,
          dependsOn: null,
          changes: { title: '读书' },
        },
      ],
    }),
  })
  const { dir, thread } = await mount(t, request)
  await writeFile(join(dir, '资料.md'), '蓝色灯笼')
  const ask = (text) => request('chat', { text, threadId: thread.id })
  const question = await ask('帮我在挂载目录里查找“灯笼”，总结它的颜色')
  assert.equal(question.agentMode, 'readonly')
  assert.equal(question.summary, '答案是蓝色')
  assert.deepEqual(
    question.agentSteps.map(({ tool }) => tool),
    ['search'],
  )
  assert.match(JSON.stringify(calls[1].observations), /蓝色灯笼/)
  assert.match((await ask('/问资料 越权测试')).error, /只读/)
  assert.equal(await readFile(join(dir, '资料.md'), 'utf8'), '蓝色灯笼')
  assert.equal((await request('state')).proposals.length, 0)
  const requestText = '帮我在挂载目录里查找灯笼，并创建待办读书'
  assert.equal((await ask(requestText)).summary, '业务提案')
  const state = await request('state')
  assert.equal(state.proposals[0].status, 'pending')
  assert.equal(state.proposals[0].evidence, requestText)
})

test('工作模式里的 /问资料 始终是只读问答，本机检索也不依赖模型列表', async (t) => {
  let catalogs = 0
  let business = 0
  const { request, change } = await setup(t, {
    listModels: async () => {
      catalogs++
      throw new Error('offline')
    },
    agentModel: async ({ readOnly }) =>
      readOnly ? reply('只读查阅') : { tool: 'records', target: '', input: '', summary: '改走业务提案' },
    model: async () => {
      business++
      return { summary: '提交提案', actions: [] }
    },
  })
  const { dir, thread } = await mount(t, request)
  await writeFile(join(dir, '资料.md'), '飞鸟图册')
  const work = await change(thread, 'work')
  const local = await request('chat', {
    ...workPayload(work, '/搜索 飞鸟'),
    selection: { provider: 'agy', model: 'unavailable', effort: 'high' },
  })
  assert.match(local.summary, /飞鸟图册/)
  assert.equal(catalogs, 0)
  const answer = await request('chat', workPayload(work, '/问资料 有没有一篇文章提到“新建待办”？'))
  assert.equal(answer.summary, '只读查阅')
  assert.equal(answer.agentMode, 'readonly')
  assert.equal(business, 0)
  assert.equal((await request('state')).threads[0].agentMode, 'work')
})
