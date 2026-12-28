import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'

async function withServer(t, extraOpts = {}) {
  const { pool, close } = await fixture()
  const server = appFor(pool, { listModels: async () => [], ...extraOpts }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    await close()
  })
  const req = async (path, body = null, { method = body ? 'POST' : 'GET', headers = {} } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const ct = res.headers.get('content-type') || ''
    const data = ct.includes('application/json') ? await res.json() : await res.text()
    return { status: res.status, data }
  }
  return { pool, base, req }
}

test('行业扩展中心：默认未安装时彻底拦截后端接口，安装/固定/保留卸载/彻底清空闭环生效', async (t) => {
  const { req } = await withServer(t)

  // 1. Fresh DB: no vertical modules installed; state hides mcp & endpoints return 404 MODULE_NOT_INSTALLED
  const st0 = await req('/api/state')
  assert.equal(st0.status, 200)
  assert.deepEqual(st0.data.modules, [])
  assert.equal(st0.data.mcp, null)

  const dbBlocked = await req('/api/db/state')
  assert.equal(dbBlocked.status, 404)
  assert.equal(dbBlocked.data.code, 'MODULE_NOT_INSTALLED')
  assert.equal(dbBlocked.data.moduleId, 'db-studio')

  const mcpBlocked = await req('/api/mcp')
  assert.equal(mcpBlocked.status, 404)
  assert.equal(mcpBlocked.data.code, 'MODULE_NOT_INSTALLED')
  assert.equal(mcpBlocked.data.moduleId, 'mcp')

  const mcpRpcBlocked = await req(
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { headers: { 'Content-Type': 'application/json' } },
  )
  assert.equal(mcpRpcBlocked.status, 404)
  assert.equal(mcpRpcBlocked.data.code, 'MODULE_NOT_INSTALLED')

  // 2. Reject planned & unknown modules
  const planned = await req('/api/modules', { op: 'install', moduleId: 'ecommerce-ops' })
  assert.equal(planned.status, 400)
  const unknown = await req('/api/modules', { op: 'install', moduleId: 'does-not-exist' })
  assert.equal(unknown.status, 404)

  // 3. Install db-studio -> unlocks /api/db/* and supports pin toggle
  const instDb = await req('/api/modules', { op: 'install', moduleId: 'db-studio' })
  assert.equal(instDb.status, 200)
  assert.equal(instDb.data.module.moduleId, 'db-studio')
  assert.equal(instDb.data.module.pinned, true)

  const dbOk = await req('/api/db/state')
  assert.equal(dbOk.status, 200)

  const ensureBuiltin = await req('/api/db/connections', { op: 'ensure_builtin' })
  assert.equal(ensureBuiltin.status, 200)
  const tabCreated = await req('/api/db/tabs', {
    op: 'create',
    title: '保留测试标签',
    connectionId: ensureBuiltin.data.connection.id,
    content: 'SELECT 1;',
  })
  assert.equal(tabCreated.status, 200)

  const unpin = await req('/api/modules', { op: 'pin', moduleId: 'db-studio', pinned: false })
  assert.equal(unpin.status, 200)
  assert.equal(unpin.data.module.pinned, false)

  // 4. Uninstall db-studio keeping data -> immediately blocks API, re-install preserves saved connections/tabs
  const unKeep = await req('/api/modules', { op: 'uninstall', moduleId: 'db-studio', purgeData: false })
  assert.equal(unKeep.status, 200)
  assert.equal(unKeep.data.purged, false)

  const dbReblocked = await req('/api/db/state')
  assert.equal(dbReblocked.status, 404)
  assert.equal(dbReblocked.data.code, 'MODULE_NOT_INSTALLED')

  await req('/api/modules', { op: 'install', moduleId: 'db-studio' })
  const dbAfterKeep = await req('/api/db/state')
  assert.equal(dbAfterKeep.status, 200)
  assert.equal(dbAfterKeep.data.connections.length, 1)
  assert.ok(dbAfterKeep.data.tabs.some((tab) => tab.title === '保留测试标签'))

  // 5. Uninstall db-studio with purgeData: true -> wipes db_* tables
  const unPurge = await req('/api/modules', { op: 'uninstall', moduleId: 'db-studio', purgeData: true })
  assert.equal(unPurge.status, 200)
  assert.equal(unPurge.data.purged, true)

  await req('/api/modules', { op: 'install', moduleId: 'db-studio' })
  const dbAfterPurge = await req('/api/db/state')
  assert.equal(dbAfterPurge.status, 200)
  assert.equal(dbAfterPurge.data.connections.length, 0)
  assert.equal(dbAfterPurge.data.tabs.length, 0)

  // 6. Install & uninstall MCP -> /api/state, /api/mcp, and /mcp RPC all react immediately
  await req('/api/modules', { op: 'install', moduleId: 'mcp' })
  const stWithMcp = await req('/api/state')
  assert.ok(stWithMcp.data.mcp?.revision)
  const token = (await req('/api/mcp')).data.config.token
  assert.ok(token)
  assert.equal(JSON.stringify(stWithMcp.data).includes(token), false)

  const mcpInit = await req(
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } },
  )
  assert.equal(mcpInit.status, 200)
  assert.equal(mcpInit.data.result.serverInfo.name, 'soul-stack')

  await req('/api/modules', { op: 'uninstall', moduleId: 'mcp', purgeData: true })
  const stAfterMcpOff = await req('/api/state')
  assert.equal(stAfterMcpOff.data.mcp, null)
  const mcpAfterOff = await req(
    '/mcp',
    { jsonrpc: '2.0', id: 2, method: 'initialize', params: {} },
    { headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } },
  )
  assert.equal(mcpAfterOff.status, 404)
  assert.equal(mcpAfterOff.data.code, 'MODULE_NOT_INSTALLED')
})

test('对话中创建、更新、安装、卸载自定义与内置行业扩展全流程（含审批门禁、工作台数据 CRUD 与 CSV 导出）', async (t) => {
  const seenInputs = []
  let nextReply = null
  const { req } = await withServer(t, {
    model: async (input) => {
      seenInputs.push(input)
      return nextReply(input)
    },
  })

  // 1. Chat turn proposes creating & installing a brand-new custom industry extension
  const createText =
    '帮我创建一个直播选品复盘扩展，归类到内容与电商运营，包含类目、GMV、ROI 和备注，并直接安装'
  nextReply = () => ({
    summary: '已为你设计「直播选品复盘台」扩展（内容与电商运营），确认批准后将自动创建并安装到侧栏。',
    actions: [
      {
        kind: 'extension',
        op: 'create',
        targetId: null,
        dependsOn: null,
        evidence: createText,
        changes: {
          moduleId: 'live-selection',
          title: '直播选品复盘台',
          shortName: '选品复盘',
          industry: 'content_ecommerce',
          icon: 'ShoppingBag',
          summary: '记录直播间爆款选品、GMV 与投放 ROI 复盘数据',
          highlights: ['按类目看板分组追踪', '自动汇总预估 GMV 与平均 ROI'],
          tags: ['直播电商', '选品', 'ROI'],
          extensionFields: [
            {
              key: 'stage',
              label: '选品状态',
              type: 'select',
              required: true,
              options: ['初筛', '测款中', '主推'],
              unit: '',
              showInTable: true,
              summaryOp: 'none',
            },
            {
              key: 'gmv',
              label: '预估GMV',
              type: 'currency',
              required: false,
              options: [],
              unit: '元',
              showInTable: true,
              summaryOp: 'sum',
            },
            {
              key: 'roi',
              label: '投放ROI',
              type: 'number',
              required: false,
              options: [],
              unit: '',
              showInTable: true,
              summaryOp: 'avg',
            },
            {
              key: 'notes',
              label: '复盘备注',
              type: 'textarea',
              required: false,
              options: [],
              unit: '',
              showInTable: false,
              summaryOp: 'none',
            },
          ],
          defaultView: 'board',
          groupByField: 'stage',
          autoInstall: true,
          pinned: true,
        },
      },
    ],
  })

  const turn1 = await req('/api/chat', { text: createText })
  assert.equal(turn1.status, 200)
  assert.equal(turn1.data.status, 'ready')
  // Model received built-in extensions snapshot
  assert.ok(seenInputs[0].extensions.some((e) => e.id === 'db-studio' && e.installed === false))
  assert.ok(seenInputs[0].extensions.some((e) => e.id === 'mcp' && e.installed === false))

  // Before approval: extension is NOT created or accessible
  const gatedBefore = await req('/api/extensions/live-selection/items')
  assert.equal(gatedBefore.status, 404)
  assert.equal(gatedBefore.data.code, 'MODULE_NOT_INSTALLED')

  const stPending = await req('/api/state')
  const prop1 = stPending.data.proposals.find((p) => p.conversationId === turn1.data.id)
  assert.ok(prop1)
  assert.equal(prop1.kind, 'extension')
  assert.equal(prop1.op, 'create')
  assert.equal(prop1.targetId, null)

  // Approve -> creates & installs immediately
  const approved1 = await req('/api/decide', { id: prop1.id, decision: 'approve' })
  assert.equal(approved1.status, 200)
  assert.equal(approved1.data.status, 'executed')
  assert.equal(approved1.data.receipt.after.route, 'ext/live-selection')
  assert.equal(approved1.data.receipt.after.installed, true)

  const stAfterCreate = await req('/api/state')
  assert.ok(stAfterCreate.data.customExtensions.some((e) => e.id === 'live-selection'))
  assert.ok(stAfterCreate.data.modules.some((m) => m.moduleId === 'live-selection' && m.pinned === true))

  // 2. Use the live custom extension workbench CRUD & CSV export
  const addItem = await req('/api/extensions/live-selection/items', {
    op: 'create',
    title: '清扬二硫化硒洗发水',
    data: { stage: '主推', gmv: 128000, roi: 3.6, notes: '=1+1 爆款前贴表现优异' },
  })
  assert.equal(addItem.status, 200)
  const itemId = addItem.data.item.id
  assert.equal(addItem.data.item.data.gmv, 128000)

  const updItem = await req('/api/extensions/live-selection/items', {
    op: 'update',
    id: itemId,
    version: 1,
    data: { roi: 4.1 },
  })
  assert.equal(updItem.status, 200)
  assert.equal(updItem.data.item.version, 2)
  assert.equal(updItem.data.item.data.roi, 4.1)

  // Optimistic concurrency guard
  const staleItem = await req('/api/extensions/live-selection/items', {
    op: 'update',
    id: itemId,
    version: 1,
    data: { roi: 2.0 },
  })
  assert.equal(staleItem.status, 409)

  // CSV export neutralizes formula injection
  const csv = await req('/api/extensions/live-selection/export', {})
  assert.equal(csv.status, 200)
  assert.ok(csv.data.includes("'=1+1 爆款前贴表现优异"))

  // 3. Chat turn updates custom extension schema (adds a field)
  const updateText = '给直播选品复盘台加一个达人昵称字段'
  nextReply = (input) => {
    const cur = input.extensions.find((e) => e.id === 'live-selection')
    assert.ok(cur && cur.installed === true)
    return {
      summary: '准备为「直播选品复盘台」新增「达人昵称」字段，请确认批准。',
      actions: [
        {
          kind: 'extension',
          op: 'update',
          targetId: 'live-selection',
          dependsOn: null,
          evidence: updateText,
          changes: {
            extensionFields: [
              ...cur.fields.map((f) => ({
                key: f.key,
                label: f.label,
                type: f.type,
                required: f.key === 'stage',
                options: f.options || [],
                unit: f.unit || '',
                showInTable: true,
                summaryOp: f.key === 'gmv' ? 'sum' : f.key === 'roi' ? 'avg' : 'none',
              })),
              {
                key: 'creator',
                label: '达人昵称',
                type: 'text',
                required: false,
                options: [],
                unit: '',
                showInTable: true,
                summaryOp: 'none',
              },
            ],
          },
        },
      ],
    }
  }
  const turn2 = await req('/api/chat', { text: updateText })
  assert.equal(turn2.status, 200)
  const st2 = await req('/api/state')
  const prop2 = st2.data.proposals.find((p) => p.conversationId === turn2.data.id)
  const approved2 = await req('/api/decide', { id: prop2.id, decision: 'approve' })
  assert.equal(approved2.data.status, 'executed')
  const stAfterUpd = await req('/api/state')
  const updatedExt = stAfterUpd.data.customExtensions.find((e) => e.id === 'live-selection')
  assert.equal(updatedExt.version, 2)
  assert.ok(updatedExt.schema.fields.some((f) => f.key === 'creator' && f.label === '达人昵称'))

  // 4. Chat turn installs built-in db-studio AND uninstalls live-selection
  const installBuiltinText = '帮我安装数据库工作台，并卸载直播选品复盘台'
  nextReply = () => ({
    summary: '已生成安装「Data Studio 数据库工作台」与卸载「直播选品复盘台」两项提案。',
    actions: [
      {
        kind: 'extension',
        op: 'install',
        targetId: 'db-studio',
        dependsOn: null,
        evidence: '帮我安装数据库工作台',
        changes: { pinned: true },
      },
      {
        kind: 'extension',
        op: 'uninstall',
        targetId: 'live-selection',
        dependsOn: null,
        evidence: '卸载直播选品复盘台',
        changes: { purgeData: false },
      },
    ],
  })
  const turn3 = await req('/api/chat', { text: installBuiltinText })
  assert.equal(turn3.status, 200)
  const st3 = await req('/api/state')
  const props3 = st3.data.proposals.filter((p) => p.conversationId === turn3.data.id)
  assert.equal(props3.length, 2)

  // Batch approve both!
  const batchRes = await req('/api/decide-batch', {
    ids: props3.map((p) => p.id),
    decision: 'approve',
  })
  assert.equal(batchRes.status, 200)

  // db-studio is now unlocked; live-selection is immediately gated with 404!
  assert.equal((await req('/api/db/state')).status, 200)
  const gatedAfterUninstall = await req('/api/extensions/live-selection/items')
  assert.equal(gatedAfterUninstall.status, 404)
  assert.equal(gatedAfterUninstall.data.code, 'MODULE_NOT_INSTALLED')

  // Built-in extension cannot be deleted via chat
  const illegalDeleteText = '删除数据库工作台扩展'
  nextReply = () => ({
    summary: '尝试删除内置扩展',
    actions: [
      {
        kind: 'extension',
        op: 'delete',
        targetId: 'db-studio',
        dependsOn: null,
        evidence: illegalDeleteText,
        changes: {},
      },
    ],
  })
  const turn4 = await req('/api/chat', { text: illegalDeleteText })
  assert.equal(turn4.data.status, 'failed')
})

test('自定义工作台全量导出、分页和字面检索，禁止错误日期和旧版本覆盖，字段隐藏后再启用不丢历史值', async (t) => {
  const { pool, req } = await withServer(t)
  const fields = [
    { key: 'due', label: '截止日', type: 'date' },
    { key: 'tag', label: '物料', type: 'text' },
    { key: 'cost', label: '费用', type: 'currency' },
    { key: 'done', label: '出库', type: 'boolean' },
  ]
  const result = await req('/api/extensions', { op: 'create', id: 'inventory-sample', name: '库存', fields })
  assert.equal(result.status, 200)
  const id = result.data.extension.id
  const path = '/api/extensions/' + id + '/items'
  for (const data of [{ due: '2027-02-29' }, { cost: ' ' }, { done: 'false' }]) {
    assert.equal((await req(path, { op: 'create', title: '无效数据', data })).status, 400)
  }
  const item = (
    await req(path, {
      op: 'create',
      title: '  入库A',
      data: { tag: '原先物料', cost: '￥1,234.5', due: '2028-02-29' },
    })
  ).data.item
  assert.equal(item.data.cost, 1234.5)
  assert.equal(
    (await req('/api/extensions', { op: 'update', id, version: 1, fields: fields.slice(0, 1) })).status,
    200,
  )
  assert.equal(
    (await req('/api/extensions', { op: 'update', id, version: 1, name: '过期的更改' })).status,
    409,
  )
  const edit = await req(path, { op: 'update', id: item.id, version: item.version, title: '入库A（已改）' })
  assert.equal(edit.status, 200)
  assert.equal((await req(path, { op: 'delete', id: item.id, version: item.version })).status, 409)
  await req('/api/extensions', { op: 'update', id, version: 2, fields })
  await pool.query(
    `INSERT INTO custom_extension_items("extensionId",title)
    SELECT $1,'仓单'||i FROM generate_series(1,1010) i`,
    [id],
  )
  await pool.query(
    `INSERT INTO custom_extension_items("extensionId",title) VALUES ($1,'  =1+2'),($1,'完成100%')`,
    [id],
  )
  const page1 = (await req(path + '?limit=500')).data
  assert.equal(page1.items.length, 500)
  assert.ok(page1.nextCursor)
  const page2 = (await req(path + '?limit=500&cursor=' + encodeURIComponent(page1.nextCursor))).data
  const page3 = (await req(path + '?limit=500&cursor=' + encodeURIComponent(page2.nextCursor))).data
  const items = [...page1.items, ...page2.items, ...page3.items]
  assert.equal(new Set(items.map((i) => i.id)).size, 1013)
  assert.equal(items.find((i) => i.id === item.id).data.tag, '原先物料')
  assert.equal((await req(path + '?q=%25')).data.items.length, 1)
  const csv = (await req('/api/extensions/' + id + '/export', {})).data
  assert.equal(csv.split('\r\n').length, 1014)
  assert.ok(csv.includes("'  =1+2"))
  assert.ok(csv.includes('旧物料') || csv.includes('原先物料'))
})

test('工作台仅调整默认视图不改变字段要求，清空提案之后新增的数据受到保护', async (t) => {
  let action
  const { req } = await withServer(t, {
    model: async ({text}) => ({summary:'核对扩展变更', actions:[{kind:'extension',evidence:text,...action}]}),
  })
  const create = await req('/api/extensions', {op:'create',id:'dispatch-work',name:'履约台',fields:[
    {key:'cost',label:'成本',required:true,showInTable:false,type:'currency',summaryOp:'sum'},
    {key:'stage',label:'阶段',type:'select',options:['已发货','未发货']},
  ]})
  const ext = create.data.extension
  const id = ext.id
  const propose = async (op,changes) => {
    action = {op,targetId:id,changes}
    const text = op === 'uninstall'
      ? '卸载履约台' + (changes.purgeData ? '并清空全部数据' : '但保留数据')
      : op === 'delete' ? '删除履约台扩展及其数据' : '修改履约台的设置'
    const turn = await req('/api/chat', {text})
    assert.equal(turn.data.status,'ready',turn.data.error)
    return (await req('/api/state')).data.proposals.find(p => p.conversationId===turn.data.id)
  }
  const update = await propose('update',{defaultView:'board',groupByField:'stage'})
  assert.deepEqual(update.changes.extensionFields,ext.schema.fields)
  const commit = (p) => req('/api/decide',{id:p.id,decision:'approve'})
  const updated = await commit(update)
  assert.equal(updated.data.status,'executed')
  assert.equal(updated.data.receipt.actor,'ai')
  for (const [text, op, changes] of [
    ['修改履约台的设置','delete',{}],
    ['别删除履约台扩展','delete',{}],
    ['卸载履约台','delete',{}],
    ['卸载履约台','uninstall',{purgeData:true}],
    ['卸载履约台，但不要删除数据','uninstall',{purgeData:true}],
    ['卸载其他扩展并清空全部记录','uninstall',{purgeData:true}],
  ]) {
    action={op,targetId:id,changes}
    const rejected = await req('/api/chat',{text})
    assert.equal(rejected.data.status,'failed',text)
  }
  const purge = await propose('uninstall',{purgeData:true})
  const batch = await req('/api/decide-batch',{ids:[purge.id],decision:'approve'})
  assert.match(JSON.stringify(batch.data),/单独确认/)
  assert.equal((await req('/api/state')).data.proposals.find(p=>p.id===purge.id).status,'pending')
  const deletion = await propose('delete',{})
  const prev = (await req('/api/state')).data.modules.find(m => m.moduleId===id)
  const items = '/api/extensions/'+id+'/items'
  assert.equal((await req(items,{op:'create',title:'新发票',data:{cost:200}})).status,200)
  for (const stale of [purge,deletion]) {
    const blocked=await commit(stale)
    assert.equal(blocked.data.status,'failed')
    assert.match(blocked.data.error,/变化/)
  }
  assert.equal((await req('/api/modules',{op:'uninstall',moduleId:id,purgeData:true,revision:prev.revision})).status,409)
  assert.equal((await req('/api/modules',{op:'uninstall',moduleId:id,purgeData:'false'})).status,400)
  assert.equal((await req(items)).data.items[0].title,'新发票')
  const ok = await commit(await propose('uninstall',{purgeData:false}))
  assert.equal(ok.data.status,'executed')
  assert.equal((await req('/api/modules',{op:'uninstall',moduleId:id,purgeData:true})).status,409)
  await req('/api/modules',{op:'install',moduleId:id})
  assert.equal((await req(items)).data.items[0].title,'新发票')
})

test('Folia 卸载断开旧会话，保留导入歌单，只有最新的清除确认可清空所有账号', async (t) => {
  let account = 'one'
  const qq = {
    name: 'QQ 音乐',
    baseUrl: 'https://example.invalid',
    start: async () => ({
      qrCode: 'data:image/png;base64,ZmFrZQ==',
      poll: async () => ({ status: 'success', account }),
    }),
    libraryId: async (owner) => owner,
    playlists: async () => ({ playlists: [{ id: 'liked', title: '我喜欢', kind: 'liked', count: 1 }] }),
    playlistPage: async (owner) => ({ size: 1, total: 1, songs: [{ id: 'song-' + owner }] }),
  }
  const { pool, req } = await withServer(t, { musicProviders: { qq } })
  const change = (op, options) => req('/api/modules', { op, moduleId: 'music-player', ...options })
  const revision = async () => (await req('/api/modules')).data.installed.find((m) => m.moduleId === 'music-player').revision
  const source = (action, data) => req('/api/music/source/' + action, data)
  const login = async () => {
    const { loginSessionId } = (await source('qr/start', { provider: 'qq' })).data
    return (await source('qr/poll', { loginSessionId })).data.sessionId
  }
  const count = async () => (await pool.query('SELECT 1 FROM music_qq_playlists')).rowCount

  assert.equal((await change('install')).status, 200)
  const stale = await revision()
  for (account of ['one', 'two']) {
    const sessionId = await login()
    assert.equal((await source('playlists', { sessionId })).status, 200)
    const selection = { sessionId, playlistId: 'liked' }
    if (account === 'one') {
      const prepare = async () => {
        const { status, data } = await source('playlist', { ...selection, prepare: true })
        assert.equal(status, 200)
        assert.ok(data.prepared)
        return { ...selection, prepared: data.prepared }
      }
      const cancelled = await prepare()
      assert.equal(await count(), 0)
      assert.equal((await source('playlist/remove', selection)).status, 200)
      assert.equal((await source('playlist/import', cancelled)).status, 409)
      const payload = await prepare()
      assert.equal(await count(), 0)
      const commits = await Promise.all([source('playlist/import', payload), source('playlist/import', payload)])
      assert.deepEqual(commits.map((result) => result.status).sort(), [200, 409])
      assert.equal((await source('playlist/import', payload)).status, 409)
      assert.equal(await count(), 1)
    } else {
      assert.equal((await source('playlist/import', selection)).status, 200)
    }
  }
  const sessionId = await login()
  assert.notEqual(await revision(), stale)
  assert.equal((await change('uninstall', { purgeData: true, revision: stale })).status, 409)
  assert.equal((await source('library', { sessionId })).data.playlists[0].tracks[0].id, 'qq-song-two')
  assert.equal((await change('uninstall', { purgeData: false, revision: await revision() })).status, 200)
  assert.equal(await count(), 2)
  assert.equal((await source('library', { sessionId })).status, 404)
  assert.equal((await change('install')).status, 200)
  assert.equal((await source('library', { sessionId })).status, 401)
  assert.equal((await source('library', { sessionId: await login() })).data.playlists.length, 1)
  assert.equal((await change('uninstall', { purgeData: true, revision: await revision() })).status, 200)
  assert.equal(await count(), 0)
})
