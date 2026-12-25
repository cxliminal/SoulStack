import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { fixture } from './fixture.mjs'
import { local, tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { tick } from '../server/worker.mjs'
import {
  clearNotificationDeliveries,
  createNotificationDispatcher,
  manageNotificationChannel,
  notificationHubState,
  testNotificationChannel,
  testNotificationRoute,
  updateNotificationRoutes,
  updateNotificationSettings,
} from '../server/notification-channels.mjs'
import { computeDingtalkSign, computeFeishuSign, clearTokenCache } from '../server/notification-senders.mjs'
import { BUILTIN_MACOS_CHANNEL_ID, isInQuietHours } from '../shared/notification-channels.mjs'

async function startMockHttpServer() {
  const received = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString('utf8')
    let json = null
    try {
      json = raw ? JSON.parse(raw) : null
    } catch {}
    received.push({ method: req.method, url: req.url, headers: req.headers, json, raw })

    if (req.url.startsWith('/cgi-bin/gettoken')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(
        JSON.stringify({ errcode: 0, errmsg: 'ok', access_token: 'wecom_tok_123', expires_in: 7200 }),
      )
    }
    if (req.url.startsWith('/cgi-bin/message/send') || req.url.startsWith('/wecom-hook')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }))
    }
    if (req.url.startsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ code: 0, tenant_access_token: 'feishu_tok_456', expire: 7200 }))
    }
    if (req.url.startsWith('/open-apis/im/v1/messages') || req.url.startsWith('/feishu-hook')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ code: 0, msg: 'success' }))
    }
    if (req.url.startsWith('/dingtalk-hook')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }))
    }
    if (req.url.startsWith('/wxpusher')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ code: 1000, success: true, msg: '处理成功' }))
    }
    if (req.url.startsWith('/bark/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ code: 200, message: 'success' }))
    }
    if (req.url.startsWith('/fail-hook')) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ message: 'mock upstream failure' }))
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  return { server, baseUrl, received }
}

async function startMockSmtpServer() {
  const transcript = []
  let dataBody = ''
  const server = net.createServer((socket) => {
    let inData = false
    let buf = ''
    socket.write('220 mock.smtp.local ESMTP Ready\r\n')
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      while (buf.includes('\r\n')) {
        const idx = buf.indexOf('\r\n')
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        if (inData) {
          if (line === '.') {
            inData = false
            socket.write('250 2.0.0 OK queued\r\n')
          } else {
            dataBody += line + '\r\n'
          }
          continue
        }
        transcript.push(line)
        if (line.startsWith('EHLO')) socket.write('250-mock.smtp.local\r\n250 AUTH PLAIN LOGIN\r\n')
        else if (line.startsWith('AUTH PLAIN')) socket.write('235 Authentication succeeded\r\n')
        else if (line.startsWith('MAIL FROM')) socket.write('250 OK\r\n')
        else if (line.startsWith('RCPT TO')) socket.write('250 OK\r\n')
        else if (line === 'DATA') {
          inData = true
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n')
        } else if (line === 'QUIT') {
          socket.write('221 Bye\r\n')
          socket.end()
        } else {
          socket.write('250 OK\r\n')
        }
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, port: server.address().port, transcript, getData: () => dataBody }
}

test('多通道账号绑定、凭据脱敏保留、多平台协议投递（微信/企微/飞书/钉钉/SMTP/Bark）与清理', async (t) => {
  clearTokenCache()
  const { pool, close } = await fixture()
  const mockHttp = await startMockHttpServer()
  const mockSmtp = await startMockSmtpServer()
  t.after(async () => {
    mockHttp.server.close()
    mockSmtp.server.close()
    await close()
  })

  // 1. Default seeded state has built-in macOS channel & 5 default scenario routes
  const initHub = await tx(pool, (db) => notificationHubState(db), false)
  assert.equal(initHub.channels.length, 1)
  assert.equal(initHub.channels[0].id, BUILTIN_MACOS_CHANNEL_ID)
  assert.equal(initHub.routes.length, 5)
  await assert.rejects(
    tx(pool, (db) => manageNotificationChannel(db, { op: 'delete', id: BUILTIN_MACOS_CHANNEL_ID })),
    /内置/,
  )

  // 2. Bind multiple accounts across WeChat, WeCom App, Feishu Webhook (signed), DingTalk (signed), SMTP & Bark
  const wechat = (
    await tx(pool, (db) =>
      manageNotificationChannel(db, {
        op: 'create',
        provider: 'wechat_push',
        name: '我的个人微信',
        personaTag: '本人 · 生活',
        config: {
          mode: 'wxpusher',
          appToken: 'AT_secret_token_999',
          uids: 'UID_alice,UID_bob',
          apiBase: `${mockHttp.baseUrl}/wxpusher`,
        },
      }),
    )
  ).channel
  // Secrets must be masked and never returned in raw config
  assert.equal(wechat.config.appToken, undefined)
  assert.equal(wechat.hasSecrets.appToken, true)
  assert.match(wechat.maskedSecrets.appToken, /^AT_••••999$/)

  // Update non-secret fields without re-entering secret -> secret must be preserved!
  const updatedWechat = (
    await tx(pool, (db) =>
      manageNotificationChannel(db, {
        op: 'update',
        id: wechat.id,
        name: '个人微信（主力）',
        personaTag: '本人 · 生活',
        config: { mode: 'wxpusher', uids: 'UID_alice,UID_bob' },
      }),
    )
  ).channel
  assert.equal(updatedWechat.name, '个人微信（主力）')
  assert.equal(updatedWechat.hasSecrets.appToken, true)

  const wecomApp = (
    await tx(pool, (db) =>
      manageNotificationChannel(db, {
        op: 'create',
        provider: 'wecom_app',
        name: '工作企业微信',
        personaTag: '本人 · 工作',
        config: {
          corpId: 'ww123456',
          agentId: '1000002',
          corpSecret: 'wecom_secret_xyz',
          toUser: 'zhangsan',
          apiBase: mockHttp.baseUrl,
        },
      }),
    )
  ).channel

  const feishuHook = (
    await tx(pool, (db) =>
      manageNotificationChannel(db, {
        op: 'create',
        provider: 'feishu_webhook',
        name: '赢销通飞书群',
        personaTag: '团队协作群',
        config: {
          webhookUrl: `${mockHttp.baseUrl}/feishu-hook`,
          secret: 'feishu_sign_key',
        },
      }),
    )
  ).channel

  const dingHook = (
    await tx(pool, (db) =>
      manageNotificationChannel(db, {
        op: 'create',
        provider: 'dingtalk_webhook',
        name: '研发钉钉群',
        config: {
          webhookUrl: `${mockHttp.baseUrl}/dingtalk-hook`,
          secret: 'SEC_ding_secret',
          atMobiles: '13800138000',
        },
      }),
    )
  ).channel

  const emailChan = (
    await tx(pool, (db) =>
      manageNotificationChannel(db, {
        op: 'create',
        provider: 'email_smtp',
        name: '私人邮箱',
        personaTag: '本人 · 生活',
        bypassQuietHours: true,
        config: {
          host: '127.0.0.1',
          port: mockSmtp.port,
          secure: false,
          username: 'bot@soulstack.local',
          password: 'app_password_123',
          from: 'Soul Stack',
          to: 'me@example.com',
        },
      }),
    )
  ).channel

  const barkChan = (
    await tx(pool, (db) =>
      manageNotificationChannel(db, {
        op: 'create',
        provider: 'bark',
        name: '我的 iPhone',
        config: { serverUrl: `${mockHttp.baseUrl}/bark`, deviceKey: 'bark_key_777', group: 'SoulStack' },
      }),
    )
  ).channel

  // 3. Test sending on every single provider and verify actual wire payloads + signatures
  for (const ch of [wechat, wecomApp, feishuHook, dingHook, emailChan, barkChan]) {
    const res = await testNotificationChannel(pool, ch.id)
    assert.equal(res.ok, true, `${ch.name} 测试应成功: ${res.error || ''}`)
  }

  // Verify Feishu signature matches official HMAC-SHA256 formula
  const feishuReq = mockHttp.received.find((r) => r.url === '/feishu-hook')
  assert.ok(feishuReq && feishuReq.json.msg_type === 'interactive')
  assert.equal(feishuReq.json.sign, computeFeishuSign(feishuReq.json.timestamp, 'feishu_sign_key'))

  // Verify DingTalk signature query parameters
  const dingReq = mockHttp.received.find((r) => r.url.startsWith('/dingtalk-hook'))
  const dingUrl = new URL(dingReq.url, 'http://127.0.0.1')
  assert.equal(
    dingUrl.searchParams.get('sign'),
    decodeURIComponent(computeDingtalkSign(dingUrl.searchParams.get('timestamp'), 'SEC_ding_secret')),
  )

  // Verify WeCom App fetched token and posted to /cgi-bin/message/send
  assert.ok(mockHttp.received.some((r) => r.url.startsWith('/cgi-bin/gettoken')))
  const wecomSend = mockHttp.received.find((r) => r.url.startsWith('/cgi-bin/message/send'))
  assert.equal(wecomSend.json.touser, 'zhangsan')

  // Verify real SMTP protocol dialogue & UTF-8 Base64 body delivered
  assert.ok(mockSmtp.transcript.some((l) => l.startsWith('AUTH PLAIN')))
  assert.ok(mockSmtp.transcript.includes('RCPT TO:<me@example.com>'))
  assert.match(mockSmtp.getData(), /Subject: =\?UTF-8\?B\?/)

  // 4. Delete a channel removes it from routes cleanly
  await tx(pool, (db) =>
    updateNotificationRoutes(db, {
      scenario: 'birthday',
      enabled: true,
      channelIds: [wechat.id, barkChan.id],
    }),
  )
  await tx(pool, (db) => manageNotificationChannel(db, { op: 'delete', id: barkChan.id }))
  const afterDel = await tx(pool, (db) => notificationHubState(db), false)
  assert.deepEqual(afterDel.routes.find((r) => r.scenario === 'birthday').channelIds, [wechat.id])
})

test('场景路由并行分发、单通道失败容错、免打扰时段穿透与单条待办通道覆盖', async (t) => {
  const { pool, close } = await fixture()
  const mockHttp = await startMockHttpServer()
  t.after(async () => {
    mockHttp.server.close()
    await close()
  })

  const okChan = (
    await tx(pool, (db) =>
      manageNotificationChannel(db, {
        op: 'create',
        provider: 'custom_webhook',
        name: '正常回调',
        bypassQuietHours: true,
        config: {
          url: `${mockHttp.baseUrl}/ok-hook`,
          method: 'POST',
          authHeaderName: 'X-Token',
          authHeaderValue: 'abc',
        },
      }),
    )
  ).channel
  const failChan = (
    await tx(pool, (db) =>
      manageNotificationChannel(db, {
        op: 'create',
        provider: 'custom_webhook',
        name: '故障通道',
        bypassQuietHours: false,
        config: { url: `${mockHttp.baseUrl}/fail-hook`, method: 'POST' },
      }),
    )
  ).channel

  // Configure `task` scenario -> [okChan, failChan]
  await tx(pool, (db) =>
    updateNotificationRoutes(db, { scenario: 'task', enabled: true, channelIds: [okChan.id, failChan.id] }),
  )

  // Partial failure: okChan succeeds, failChan fails -> overall dispatch succeeds & logs both!
  const routeRes = await testNotificationRoute(pool, 'task')
  assert.equal(routeRes.ok, true)
  assert.equal(routeRes.sentCount, 1)
  assert.equal(routeRes.failedCount, 1)

  // Quiet hours helper check (overnight 22:30 -> 08:00)
  assert.equal(isInQuietHours('23:15', '22:30', '08:00'), true)
  assert.equal(isInQuietHours('07:59', '22:30', '08:00'), true)
  assert.equal(isInQuietHours('14:00', '22:30', '08:00'), false)

  // Enable quiet hours 22:30 ~ 08:00 and trigger dispatch at 23:00 Asia/Shanghai
  await tx(pool, (db) =>
    updateNotificationSettings(db, { quietHoursEnabled: true, quietStart: '22:30', quietEnd: '08:00' }),
  )
  const dispatch = createNotificationDispatcher(pool, {
    macosSend: async () => ({ delivered: true }),
  })
  const nightTime = new Date('2026-12-19T15:00:00Z') // 23:00 Asia/Shanghai
  const nightRes = await dispatch({
    id: 'quiet-test-1',
    scenario: 'task',
    title: '夜间提醒',
    body: '测试免打扰穿透',
    now: nightTime,
  })
  // okChan has bypassQuietHours=true -> sent; failChan has bypassQuietHours=false -> skipped_quiet!
  assert.equal(nightRes.sentCount, 1)
  assert.equal(nightRes.results.find((r) => r.channelId === failChan.id).status, 'skipped_quiet')

  // Per-task notifyChannelIds override via worker tick()
  await tx(pool, (db) => updateNotificationSettings(db, { quietHoursEnabled: false }))
  const remindAt = local().plus({ minutes: 5 }).toFormat("yyyy-MM-dd'T'HH:mm")
  const createdTask = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'task',
        op: 'create',
        changes: { title: '定向推送给微信/Webhook的待办', remindAt, notifyChannelIds: [okChan.id] },
      }),
    )
  ).record
  const beforeCount = mockHttp.received.filter((r) => r.url === '/ok-hook').length
  const dueTime = local().plus({ minutes: 6 }).toJSDate()
  const ticked = await tick(pool, dispatch, dueTime)
  assert.equal(ticked.status, 'sent')
  const afterHits = mockHttp.received.filter((r) => r.url === '/ok-hook')
  assert.equal(afterHits.length, beforeCount + 1)
  assert.equal(afterHits.at(-1).headers['x-token'], 'abc')
  assert.equal(afterHits.at(-1).json.title, createdTask.title)

  // Clear delivery logs
  const cleared = await tx(pool, (db) => clearNotificationDeliveries(db))
  assert.equal(cleared.deliveries.length, 0)
})

test('删除唯一指定通道后，待办、后续期次与自动化保持静音，不回退到默认收件人', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const { manageAutomation, executeAutomation } = await import('../server/automations.mjs')
  const { list } = await import('../server/store.mjs')
  const { channel } = await tx(pool, (db) =>
    manageNotificationChannel(db, {
      op: 'create',
      provider: 'custom_webhook',
      name: '私人通道',
      config: { url: 'http://localhost/test', method: 'POST' },
    }),
  )
  const tomorrow = local().plus({ days: 1 }).startOf('day')
  const { record } = await tx(pool, (db) =>
    mutate(db, {
      op: 'create',
      kind: 'task',
      changes: {
        title: '私人待办',
        planDate: tomorrow.toISODate(),
        repeatRule: 'daily',
        notifyChannelIds: [channel.id],
        remindAt: tomorrow.toISODate() + 'T09:00',
      },
    }),
  )
  const { automation } = await tx(pool, (db) =>
    manageAutomation(db, {
      op: 'create',
      changes: {
        name: '私人日报',
        prompt: '检查待办',
        kind: 'cron',
        rrule: 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0',
        actionMode: 'readonly',
        dataScopes: ['tasks'],
        timeWindow: 'today',
        notificationPolicy: 'always',
        channelIds: [channel.id],
        autoArchive: false,
      },
    }),
  )
  await tx(pool, (db) => manageNotificationChannel(db, { op: 'delete', id: channel.id }))
  let sent = 0
  const send = createNotificationDispatcher(pool, {
    macosSend: async () => {
      sent++
    },
  })
  for (const days of [0, 1]) {
    assert.equal((await tick(pool, send, tomorrow.plus({ days, hours: 9 }).toJSDate())).status, 'skipped')
  }
  const tasks = await list(pool, 'task')
  assert.equal(tasks.length, 2)
  assert.ok(tasks.find((task) => task.id === record.id).version > record.version)
  assert.ok(tasks.every((task) => task.notifyChannelIds.length === 0))
  const run = await executeAutomation(pool, automation.id, {
    trigger: 'manual',
    send,
    model: async () => ({ inboxTitle: '检查完毕', inboxSummary: '无', actions: [] }),
  })
  assert.equal(run.status, 'completed')
  assert.equal(sent, 0)
  assert.equal(
    (await pool.query('SELECT "notifiedAt" FROM automation_runs WHERE id=$1', [run.id])).rows[0].notifiedAt,
    null,
  )
})

test('场景静音优先于单条定向，单独切换静音保留所选通道，失效配置不会静默清空路由', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const setRoute = (body) => tx(pool, (db) => updateNotificationRoutes(db, body))
  const routes = await setRoute({ scenario: 'task', enabled: false })
  assert.deepEqual(routes.routes.find((r) => r.scenario === 'task').channelIds, [BUILTIN_MACOS_CHANNEL_ID])
  let calls = 0
  const send = createNotificationDispatcher(pool, {
    macosSend: async () => {
      calls++
      return {}
    },
  })
  const result = await send({
    title: '静音',
    body: '保密',
    id: 'quiet',
    scenario: 'task',
    channelIds: [BUILTIN_MACOS_CHANNEL_ID],
  })
  assert.equal(result.reason, 'scenario_disabled')
  assert.equal(calls, 0)
  await assert.rejects(setRoute({ scenario: 'task', channelIds: ['missing'] }), { status: 409 })
  await assert.rejects(setRoute({ scenario: 'task', enabled: 'false' }), { status: 400 })
  await assert.rejects(
    tx(pool, (db) =>
      mutate(db, {
        op: 'create',
        kind: 'task',
        changes: { title: '过期选项', notifyChannelIds: ['deleted'] },
      }),
    ),
    { status: 409 },
  )
  await assert.rejects(
    tx(pool, (db) => updateNotificationSettings(db, { quietHoursEnabled: 'false' })),
    { status: 400 },
  )
  const next = await setRoute({ scenario: 'task', enabled: true })
  assert.deepEqual(next.routes.find((r) => r.scenario === 'task').channelIds, [BUILTIN_MACOS_CHANNEL_ID])
  await send({ id: 'send', title: '正常', body: '测试', scenario: 'task' })
  assert.equal(calls, 1)
})
test('通道编辑保护旧版本，Webhook 地址与授权信息不会被错误回显到状态、日志或测试结果', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const manage = (body) => tx(pool, (db) => manageNotificationChannel(db, body))
  const url = 'https://example.invalid/hook/private-path?key=hidden-code'
  const value = 'Bearer secret-for-test'
  const config = { url, method: 'POST', authHeaderName: 'Authorization', authHeaderValue: value }
  const payload = { op: 'create', name: '业务通道', provider: 'custom_webhook', config }
  for (const p of [
    { enabled: 'false' },
    { personId: 'missing' },
    { config: { ...config, method: 'UNKNOWN' } },
    { config: { ...config, authHeaderName: 'not valid' } },
  ]) {
    await assert.rejects(manage({ ...payload, ...p }), { status: 400 })
  }
  const { channel } = await manage(payload)
  const { id, revision } = channel
  assert.ok(revision)
  assert.equal(channel.hasSecrets.url, true)
  const updated = await manage({ op: 'update', id, revision, name: '改名', config: { url: '' } })
  await assert.rejects(manage({ op: 'delete', id, revision }), { status: 409 })
  const testResult = await testNotificationChannel(pool, id, {
    fetchImpl: async (u, opts) => {
      assert.equal(String(u), url)
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: '错误 ' + url + ' ' + value }),
      }
    },
  })
  assert.equal(testResult.ok, false)
  const exported = JSON.stringify([updated, testResult])
  for (const snippet of [value, 'private-path', 'hidden-code']) assert.ok(!exported.includes(snippet))
})

test('通知上游返回登录页、空响应或超时不能算已送达，明确拒绝与未知分开，普通回调允许 204', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const { channel } = await tx(pool, (db) =>
    manageNotificationChannel(db, {
      op: 'create',
      provider: 'feishu_webhook',
      name: '测试群',
      config: { webhookUrl: 'https://example.invalid/hook/abc' },
    }),
  )
  const payload = {
    id: 'uncertain',
    scenario: 'task',
    title: '通知',
    body: '待核对',
    channelIds: [channel.id],
    ignoreQuietHours: true,
  }
  const send = (fetchImpl) => createNotificationDispatcher(pool, { fetchImpl })(payload)
  for (const response of ['<html>登录</html>', '', '{}', '{"code":"bad"}']) {
    await assert.rejects(
      send(async () => new Response(response)),
      { deliveryUnknown: true },
    )
  }
  await assert.rejects(
    send(async () => {
      throw new DOMException('已中断', 'AbortError')
    }),
    { deliveryUnknown: true },
  )
  await assert.rejects(
    send(async () => new Response('{"code":"400","msg":"拒绝"}')),
    { deliveryUnknown: false },
  )
  assert.equal((await send(async () => new Response('{"StatusCode":0}'))).sentCount, 1)
  const { rows } = await pool.query(
    'SELECT status,count(*)::int AS n FROM notification_deliveries GROUP BY status',
  )
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.status, r.n])), { sent: 1, failed: 1, unknown: 5 })
  const { deliverToChannel } = await import('../server/notification-senders.mjs')
  const webhook = { provider: 'custom_webhook', config: { url: 'https://example.invalid/test' } }
  const ok = await deliverToChannel(webhook, payload, {
    fetchImpl: async () => new Response(null, { status: 204 }),
  })
  assert.ok(ok.detail)
  for (const [provider, config] of [
    ['dingtalk_webhook', { webhookUrl: 'https://example.invalid/test' }],
    ['wecom_webhook', { webhookUrl: 'https://example.invalid/test' }],
    ['telegram', { botToken: 'abc', chatId: '1' }],
    ['bark', { serverUrl: 'https://example.invalid', deviceKey: '001' }],
    ['wechat_push', { mode: 'wxpusher', appToken: 'abc', uids: 'UID_X' }],
  ]) {
    await assert.rejects(
      deliverToChannel({ provider, config }, payload, { fetchImpl: async () => new Response('') }),
      { deliveryUnknown: true },
      provider,
    )
  }
})

test('企微和飞书在凭据变更后重新鉴权，同时发送只取一次令牌，网络不确定时绝不自动重发', async (t) => {
  const { deliverToChannel } = await import('../server/notification-senders.mjs')
  clearTokenCache()
  t.after(clearTokenCache)
  for (const provider of ['feishu_app', 'wecom_app']) {
    const wecom = provider === 'wecom_app'
    const auth = []
    const sent = []
    let mode = 'ok'
    const fetchImpl = async (url, init) => {
      if (url.includes('gettoken') || url.includes('/auth/')) {
        const secret = wecom ? new URL(url).searchParams.get('corpsecret') : JSON.parse(init.body).app_secret
        auth.push(secret)
        const token = 'tk' + auth.length
        return Response.json(
          wecom ? { errcode: 0, access_token: token } : { code: 0, tenant_access_token: token },
        )
      }
      sent.push(
        wecom ? new URL(url).searchParams.get('access_token') : init.headers.Authorization.split(' ')[1],
      )
      if (mode === 'timeout') throw new DOMException('超时', 'AbortError')
      if (mode === 'expired') {
        mode = 'ok'
        return Response.json(wecom ? { errcode: 42001 } : { code: 99991663 })
      }
      return Response.json(wecom ? { errcode: 0 } : { code: 0 })
    }
    const send = (secret) =>
      deliverToChannel(
        {
          provider,
          config: wecom
            ? { corpId: 'example', agentId: 1, corpSecret: secret, toUser: 'mock' }
            : { appId: 'example', appSecret: secret, receiveId: 'mock' },
        },
        { scenario: 'manual', title: '演练', body: '测试' },
        { fetchImpl },
      )
    await Promise.all([send('first'), send('first')])
    await send('next')
    assert.deepEqual(auth, ['first', 'next'])
    assert.deepEqual(sent, ['tk1', 'tk1', 'tk2'])
    mode = 'expired'
    await send('next')
    assert.deepEqual(sent, ['tk1', 'tk1', 'tk2', 'tk2', 'tk3'])
    mode = 'timeout'
    await assert.rejects(send('next'), { deliveryUnknown: true })
    assert.equal(sent.length, 6)
  }
})

test('旧地址测试的迟到结果不能证明更新后的通知配置已送达', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const manage = (body) => tx(pool, (db) => manageNotificationChannel(db, body))
  const { channel } = await manage({
    op: 'create',
    provider: 'custom_webhook',
    name: '模拟服务',
    config: { url: 'https://example.invalid/before' },
  })
  const started = Promise.withResolvers()
  const response = Promise.withResolvers()
  const probe = testNotificationChannel(pool, channel.id, {
    fetchImpl: async () => {
      started.resolve()
      return response.promise
    },
  })
  await started.promise
  await manage({ op: 'update', id: channel.id, config: { url: 'https://example.invalid/after' } })
  response.resolve(new Response(null, { status: 204 }))
  const result = await probe
  assert.equal(result.stale, true)
  const updated = result.hub.channels.find((c) => c.id === channel.id)
  assert.equal(updated.lastTestStatus, null)
  assert.equal(updated.lastTestAt, null)
  assert.equal((await pool.query('SELECT status FROM notification_deliveries')).rows[0].status, 'sent')
})

test('免打扰编辑冲突不覆盖新时间，过期收件端在请求发送前被拦截，删除后仍保存投递事实', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const manage = (body) => tx(pool, (db) => manageNotificationChannel(db, body))
  const { channel, hub } = await manage({
    op: 'create',
    provider: 'custom_webhook',
    name: '已换绑',
    config: { url: 'https://example.invalid/initial' },
  })
  assert.ok(hub.settings.revision)
  const change = (patch) => tx(pool, (db) => updateNotificationSettings(db, { ...hub.settings, ...patch }))
  await change({ quietEnd: '07:15' })
  await assert.rejects(change({ quietEnd: '06:15' }), { status: 409 })
  await manage({ op: 'update', id: channel.id, config: { url: 'https://example.invalid/new' } })
  let seen = false
  await assert.rejects(
    testNotificationChannel(pool, channel.id, {
      revision: channel.revision,
      fetchImpl: async () => {
        seen = true
      },
    }),
    { status: 409 },
  )
  assert.equal(seen, false)
  const result = await testNotificationChannel(pool, channel.id, {
    fetchImpl: async () => {
      await manage({ op: 'delete', id: channel.id })
      return new Response(null, { status: 204 })
    },
  })
  assert.equal(result.stale, true)
  assert.equal(result.hub.settings.quietEnd, '07:15')
  assert.equal(result.hub.deliveries[0].status, 'sent')
  assert.equal(result.hub.deliveries[0].channelId, null)
})
