import { createHash, createHmac, randomUUID } from 'node:crypto'
import net from 'node:net'
import tls from 'node:tls'
import { notify as macosNotify } from './notify.mjs'
import { SCENARIO_MAP } from '../shared/notification-channels.mjs'

const TIMEOUT_MS = 12_000

// In-memory token caches for enterprise app APIs (WeCom / Feishu)
const tokenCache = new Map()

// A rotated credential must be verified even when the account ID stays the same.
// Concurrent reminders for the same account share an in-flight token request.
function accountKey(...parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}
async function appToken(key, load) {
  const current = tokenCache.get(key)
  if (current && current.expiresAt > Date.now() + 60000) return current.promise
  const entry = { expiresAt: Infinity, promise: load() }
  tokenCache.set(key, entry)
  if (tokenCache.size > 128) tokenCache.delete(tokenCache.keys().next().value)
  try {
    const result = await entry.promise
    result.release = () => {
      if (tokenCache.get(key) === entry) tokenCache.delete(key)
    }
    entry.expiresAt = result.expiresAt
    return result
  } catch (error) {
    if (tokenCache.get(key) === entry) tokenCache.delete(key)
    throw error
  }
}

function assertHttpUrl(raw, label = '地址') {
  let u
  try {
    u = new URL(String(raw || '').trim())
  } catch {
    throw new Error(`${label}不是合法的网址。`)
  }
  if (!['https:', 'http:'].includes(u.protocol)) {
    throw new Error(`${label}仅支持 http 或 https 协议。`)
  }
  return u
}

function uncertain(message = '通知接口未返回可核实的投递结果，请核对接收端。') {
  return Object.assign(new Error(message), { deliveryUnknown: true })
}

// Many corporate gateways return HTTP 200 with a sign-in page instead of a bot response.
function replyCode(value) {
  if (Number.isSafeInteger(value)) return value
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value)
  throw uncertain()
}

async function fetchJson(fetchImpl, url, init = {}, label = '通知接口', authenticating = false) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal })
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (!res.ok) {
      const detail = data?.errmsg || data?.msg || data?.message || data?.description || text.slice(0, 160)
      throw new Error(`${label}返回 HTTP ${res.status}${detail ? '：' + detail : ''}`)
    }
    return { status: res.status, data, text }
  } catch (err) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError' || controller.signal.aborted) {
      const message = `${label}请求超时（超过 ${TIMEOUT_MS / 1000} 秒）。`
      if (authenticating) throw new Error(message)
      throw uncertain(message + '未能确认是否已送达。')
    }
    if (
      !authenticating &&
      ['ECONNRESET', 'UND_ERR_SOCKET', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'].includes(
        err.cause?.code ?? err.code,
      )
    )
      throw uncertain(`${label}连接中断，未能确认是否已送达。`)
    throw err
  } finally {
    clearTimeout(timer)
  }
}

function scenarioLabel(scenario) {
  return SCENARIO_MAP[scenario]?.label || '系统通知'
}

function splitList(raw) {
  return String(raw || '')
    .split(/[\s,，;；|]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function escapeHtml(s) {
  return String(s || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

// ==================== 1. WeChat Push (WxPusher / ServerChan / PushPlus) ====================

async function sendWechatPush(config, msg, fetchImpl) {
  const mode = config.mode || 'wxpusher'
  const tag = scenarioLabel(msg.scenario)
  const fullTitle = `【Soul Stack · ${tag}】${msg.title}`
  const textBody = msg.url ? `${msg.body}\n\n查看详情：${msg.url}` : msg.body

  if (mode === 'wxpusher') {
    const uids = splitList(config.uids)
    if (!config.appToken || !uids.length) throw new Error('WxPusher 缺少 AppToken 或接收人 UID。')
    const endpoint = config.apiBase
      ? assertHttpUrl(config.apiBase, 'WxPusher API').toString()
      : 'https://wxpusher.zjiecode.com/api/send/message'
    const html = `<p><strong>${escapeHtml(msg.title)}</strong></p><p>${escapeHtml(msg.body).replaceAll('\n', '<br/>')}</p>${
      msg.url ? `<p style="color:#6653df;font-size:12px;">Soul Stack 链接：${escapeHtml(msg.url)}</p>` : ''
    }`
    const { data } = await fetchJson(
      fetchImpl,
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appToken: config.appToken,
          summary: fullTitle.slice(0, 99),
          content: html,
          contentType: 2,
          uids,
        }),
      },
      'WxPusher 微信推送',
    )
    if (data?.success === false || (data?.success !== true && replyCode(data?.code) !== 1000)) {
      throw new Error(`WxPusher 推送失败：${data.msg || '未知错误'}`)
    }
    return { detail: `已通过 WxPusher 推送至 ${uids.length} 位微信用户` }
  }

  if (mode === 'serverchan') {
    const key = String(config.sendKey || '').trim()
    if (!key) throw new Error('Server酱 缺少 SendKey。')
    let endpoint
    if (config.apiBase) {
      endpoint = assertHttpUrl(config.apiBase, 'Server酱 API').toString()
    } else if (/^sctp(\d+)t/i.test(key)) {
      const uid = key.match(/^sctp(\d+)t/i)[1]
      endpoint = `https://${uid}.push.ft07.com/send/${encodeURIComponent(key)}.send`
    } else {
      endpoint = `https://sctapi.ftqq.com/${encodeURIComponent(key)}.send`
    }
    const { data } = await fetchJson(
      fetchImpl,
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: fullTitle.slice(0, 32),
          desp: `**${msg.title}**\n\n${textBody}`,
        }),
      },
      'Server酱 微信推送',
    )
    if (replyCode(data?.code) !== 0) {
      throw new Error(`Server酱 推送失败：${data.message || data.info || data.code}`)
    }
    return { detail: '已通过 Server酱 推送至微信' }
  }

  // PushPlus
  const token = String(config.token || '').trim()
  if (!token) throw new Error('PushPlus 缺少 Token。')
  const endpoint = config.apiBase
    ? assertHttpUrl(config.apiBase, 'PushPlus API').toString()
    : 'https://www.pushplus.plus/send'
  const { data } = await fetchJson(
    fetchImpl,
    endpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token,
        title: fullTitle.slice(0, 100),
        content: `<h3>${escapeHtml(msg.title)}</h3><p>${escapeHtml(msg.body).replaceAll('\n', '<br/>')}</p>${
          msg.url ? `<p style="color:#6653df;">${escapeHtml(msg.url)}</p>` : ''
        }`,
        template: 'html',
        ...(config.topic ? { topic: String(config.topic).trim() } : {}),
      }),
    },
    'PushPlus 微信推送',
  )
  if (replyCode(data?.code) !== 200) {
    throw new Error(`PushPlus 推送失败：${data.msg || data.code}`)
  }
  return {
    detail: config.topic
      ? `已通过 PushPlus 推送至微信群组 ${config.topic}`
      : '已通过 PushPlus 推送至个人微信',
  }
}

// ==================== 2. Enterprise WeChat (WeCom) Webhook & App ====================

async function sendWecomWebhook(config, msg, fetchImpl) {
  const url = assertHttpUrl(config.webhookUrl, '企业微信 Webhook').toString()
  const mobiles = splitList(config.mentionedMobiles)
  const tag = scenarioLabel(msg.scenario)
  const payload = mobiles.length
    ? {
        msgtype: 'text',
        text: {
          content: `【Soul Stack · ${tag}】\n${msg.title}\n${msg.body}${msg.url ? '\n' + msg.url : ''}`,
          mentioned_mobile_list: mobiles,
        },
      }
    : {
        msgtype: 'markdown',
        markdown: {
          content: `### Soul Stack · ${tag}\n**${msg.title}**\n> ${msg.body.replaceAll('\n', '\n> ')}${
            msg.url ? `\n\n[打开 Soul Stack 查看](${msg.url})` : ''
          }`,
        },
      }
  const { data } = await fetchJson(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    '企业微信群机器人',
  )
  if (replyCode(data?.errcode) !== 0) {
    throw new Error(`企业微信返回错误 (${data.errcode})：${data.errmsg || '发送失败'}`)
  }
  return { detail: '已发送至企业微信群机器人' }
}

async function sendWecomApp(config, msg, fetchImpl, refreshed = false) {
  const { corpId, agentId, corpSecret, toUser = '@all' } = config
  if (!corpId || !agentId || !corpSecret) throw new Error('企业微信应用缺少 CorpID、AgentId 或 Secret。')
  const apiBase = config.apiBase
    ? assertHttpUrl(config.apiBase, '企微 API').origin
    : 'https://qyapi.weixin.qq.com'
  const cached = await appToken(accountKey('wecom', apiBase, corpId, agentId, corpSecret), async () => {
    const tokenUrl = `${apiBase}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(corpSecret)}`
    const { data: tok } = await fetchJson(fetchImpl, tokenUrl, { method: 'GET' }, '企业微信鉴权', true)
    if (!tok || tok.errcode !== 0 || !tok.access_token) {
      throw new Error(`企业微信获取 Token 失败：${tok?.errmsg || '请核对 CorpID 与 Secret'}`)
    }
    return {
      token: tok.access_token,
      expiresAt: Date.now() + Math.max(60, Number(tok.expires_in || 7200) - 120) * 1000,
    }
  })
  const tag = scenarioLabel(msg.scenario)
  const sendUrl = `${apiBase}/cgi-bin/message/send?access_token=${encodeURIComponent(cached.token)}`
  const { data } = await fetchJson(
    fetchImpl,
    sendUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        touser: String(toUser || '@all').trim(),
        msgtype: 'text',
        agentid: Number(agentId) || agentId,
        text: {
          content: `【Soul Stack · ${tag}】\n${msg.title}\n${msg.body}${msg.url ? '\n' + msg.url : ''}`,
        },
      }),
    },
    '企业微信应用消息',
  )
  if (replyCode(data?.errcode) !== 0) {
    // Retry only a definitive token rejection. Never replay a timeout or an ambiguous response.
    if ([40014, 42001].includes(Number(data.errcode))) {
      cached.release()
      if (!refreshed) return sendWecomApp(config, msg, fetchImpl, true)
    }
    throw new Error(`企业微信应用发送失败 (${data.errcode})：${data.errmsg || '未知错误'}`)
  }
  return { detail: `已通过企微应用直推至 ${toUser}` }
}

// ==================== 3. Feishu / Lark Webhook & App ====================

export function computeFeishuSign(timestampSec, secret) {
  const stringToSign = `${timestampSec}\n${secret}`
  return createHmac('sha256', stringToSign).digest('base64')
}

async function sendFeishuWebhook(config, msg, fetchImpl) {
  const url = assertHttpUrl(config.webhookUrl, '飞书 Webhook').toString()
  const tag = scenarioLabel(msg.scenario)
  const payload = {
    msg_type: 'interactive',
    card: {
      header: {
        template: msg.scenario === 'birthday' ? 'orange' : msg.scenario === 'automation' ? 'purple' : 'blue',
        title: { tag: 'plain_text', content: `Soul Stack · ${tag}` },
      },
      elements: [
        {
          tag: 'markdown',
          content: `**${msg.title}**\n${msg.body}${msg.url ? `\n\n[在 Soul Stack 中查看](${msg.url})` : ''}`,
        },
      ],
    },
  }
  if (config.secret) {
    const timestamp = String(Math.floor(Date.now() / 1000))
    payload.timestamp = timestamp
    payload.sign = computeFeishuSign(timestamp, config.secret)
  }
  const { data } = await fetchJson(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    '飞书群机器人',
  )
  const code = replyCode(data?.code ?? data?.StatusCode)
  if (code !== 0) {
    throw new Error(`飞书返回错误 (${code})：${data?.msg || data?.StatusMessage || '发送失败'}`)
  }
  return { detail: '已发送至飞书群机器人' }
}

async function sendFeishuApp(config, msg, fetchImpl, refreshed = false) {
  const { appId, appSecret, receiveIdType = 'open_id', receiveId } = config
  if (!appId || !appSecret || !receiveId) throw new Error('飞书应用缺少 App ID、App Secret 或接收者 ID。')
  const apiBase = config.apiBase ? assertHttpUrl(config.apiBase, '飞书 API').origin : 'https://open.feishu.cn'
  const cached = await appToken(accountKey('feishu', apiBase, appId, appSecret), async () => {
    const { data: tok } = await fetchJson(
      fetchImpl,
      `${apiBase}/open-apis/auth/v3/tenant_access_token/internal`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      },
      '飞书应用鉴权',
      true,
    )
    if (!tok || tok.code !== 0 || !tok.tenant_access_token) {
      throw new Error(`飞书获取 Token 失败：${tok?.msg || '请核对 App ID 与 App Secret'}`)
    }
    return {
      token: tok.tenant_access_token,
      expiresAt: Date.now() + Math.max(60, Number(tok.expire || 7200) - 120) * 1000,
    }
  })
  const tag = scenarioLabel(msg.scenario)
  const sendUrl = `${apiBase}/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(receiveIdType)}`
  const { data } = await fetchJson(
    fetchImpl,
    sendUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cached.token}`,
      },
      body: JSON.stringify({
        receive_id: String(receiveId).trim(),
        msg_type: 'text',
        content: JSON.stringify({
          text: `【Soul Stack · ${tag}】\n${msg.title}\n${msg.body}${msg.url ? '\n' + msg.url : ''}`,
        }),
      }),
    },
    '飞书应用直推',
  )
  if (replyCode(data?.code) !== 0) {
    // Retry only a definitive token rejection. Never replay a timeout or an ambiguous response.
    if ([99991663, 99991664].includes(Number(data.code))) {
      cached.release()
      if (!refreshed) return sendFeishuApp(config, msg, fetchImpl, true)
    }
    throw new Error(`飞书应用发送失败 (${data.code})：${data.msg || '未知错误'}`)
  }
  return { detail: `已通过飞书应用直推至 ${receiveId}` }
}

// ==================== 4. DingTalk Webhook ====================

export function computeDingtalkSign(timestampMs, secret) {
  const stringToSign = `${timestampMs}\n${secret}`
  return encodeURIComponent(createHmac('sha256', secret).update(stringToSign).digest('base64'))
}

async function sendDingtalkWebhook(config, msg, fetchImpl) {
  const parsed = assertHttpUrl(config.webhookUrl, '钉钉 Webhook')
  if (config.secret) {
    const ts = String(Date.now())
    parsed.searchParams.set('timestamp', ts)
    parsed.searchParams.set('sign', decodeURIComponent(computeDingtalkSign(ts, config.secret)))
  }
  const tag = scenarioLabel(msg.scenario)
  const atMobiles = splitList(config.atMobiles)
  const { data } = await fetchJson(
    fetchImpl,
    parsed.toString(),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        msgtype: 'markdown',
        markdown: {
          title: `Soul Stack · ${msg.title}`,
          text: `### Soul Stack · ${tag}\n**${msg.title}**\n\n${msg.body}${
            msg.url ? `\n\n[在 Soul Stack 中查看](${msg.url})` : ''
          }`,
        },
        ...(atMobiles.length ? { at: { atMobiles, isAtAll: false } } : {}),
      }),
    },
    '钉钉机器人',
  )
  if (replyCode(data?.errcode) !== 0) {
    throw new Error(`钉钉返回错误 (${data.errcode})：${data.errmsg || '发送失败'}`)
  }
  return { detail: '已发送至钉钉机器人' }
}

// ==================== 5. Email (Zero-Dependency Node SMTP / SMTPS / STARTTLS) ====================

function encodeMimeHeader(text) {
  return `=?UTF-8?B?${Buffer.from(String(text || ''), 'utf8').toString('base64')}?=`
}

function dotStuff(str) {
  return String(str || '')
    .replace(/\r?\n/g, '\r\n')
    .replace(/^\./gm, '..')
}

export async function sendSmtpMail({
  host,
  port,
  secure,
  username,
  password,
  from,
  to,
  subject,
  text,
  html,
}) {
  const recipients = splitList(to)
  if (!host || !username || !password || !recipients.length) {
    throw new Error('邮件配置不完整：需要 SMTP 服务器、发件账号、授权码与收件人邮箱。')
  }
  if ([username, ...recipients].some((value) => /[<>\r\n\s]/.test(value)))
    throw new Error('发件账号和收件邮箱格式不正确。')
  const numericPort = Number(port) || (secure ? 465 : 587)
  const boundary = `soulstack_${randomUUID().replaceAll('-', '')}`
  const displayFrom = from
    ? `${encodeMimeHeader(from)} <${username}>`
    : `${encodeMimeHeader('Soul Stack 提醒助手')} <${username}>`

  const mimeMessage = [
    `From: ${displayFrom}`,
    `To: ${recipients.join(', ')}`,
    `Subject: ${encodeMimeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@soulstack.local>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(text, 'utf8')
      .toString('base64')
      .replace(/.{76}(?=.)/g, '$&\r\n'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html, 'utf8')
      .toString('base64')
      .replace(/.{76}(?=.)/g, '$&\r\n'),
    '',
    `--${boundary}--`,
  ].join('\r\n')

  return new Promise((resolve, reject) => {
    let settled = false
    let awaitingAcceptance = false
    let socket = null
    let buffer = ''
    let waiter = null

    const finish = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (err) socket?.destroy()
      if (err && awaitingAcceptance) reject(uncertain('邮件已提交，尚未收到服务器确认，请检查收件箱。'))
      else if (err) reject(err)
      else resolve(val)
    }

    const timeout = setTimeout(() => finish(new Error('SMTP 服务器连接或发送超时。')), TIMEOUT_MS)

    const attachSocket = (sock) => {
      socket = sock
      buffer = ''
      sock.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        // SMTP multi-line reply continues with "XYZ-" and ends with "XYZ "
        const lines = buffer.split(/\r?\n/)
        if (lines[lines.length - 1] !== '') return
        const complete = lines.slice(0, -1).filter(Boolean)
        if (!complete.length) return
        const last = complete[complete.length - 1]
        if (/^\d{3} /.test(last)) {
          const code = Number(last.slice(0, 3))
          const full = complete.join('\n')
          buffer = ''
          if (waiter) {
            const w = waiter
            waiter = null
            w.resolve({ code, text: full })
          }
        }
      })
      sock.on('error', (err) => finish(new Error(`SMTP 连接失败：${err.message}`)))
      sock.on('close', () => {
        if (!settled && waiter) {
          const w = waiter
          waiter = null
          w.reject(new Error('SMTP 连接被服务器提前关闭。'))
        }
      })
    }

    const readReply = () =>
      new Promise((res, rej) => {
        waiter = { resolve: res, reject: rej }
      })

    const cmd = async (line, expectCodes) => {
      const p = readReply()
      socket.write(line + '\r\n')
      const reply = await p
      if (!expectCodes.includes(reply.code)) {
        awaitingAcceptance = false
        throw new Error(`SMTP 错误 (${reply.code})：${reply.text.split('\n')[0]}`)
      }
      return reply
    }

    const runSession = async () => {
      try {
        const greet = await readReply()
        if (greet.code !== 220) throw new Error(`SMTP 握手失败 (${greet.code})`)
        let ehlo = await cmd('EHLO soulstack.local', [250])

        if (!secure && /STARTTLS/i.test(ehlo.text)) {
          await cmd('STARTTLS', [220])
          const tlsSock = tls.connect({ socket, servername: host })
          await new Promise((res, rej) => {
            tlsSock.once('secureConnect', res)
            tlsSock.once('error', rej)
          })
          attachSocket(tlsSock)
          ehlo = await cmd('EHLO soulstack.local', [250])
        }

        if (/AUTH[^\n]*PLAIN/i.test(ehlo.text)) {
          const b64 = Buffer.from(`\u0000${username}\u0000${password}`, 'utf8').toString('base64')
          await cmd(`AUTH PLAIN ${b64}`, [235])
        } else {
          await cmd('AUTH LOGIN', [334])
          await cmd(Buffer.from(username, 'utf8').toString('base64'), [334])
          await cmd(Buffer.from(password, 'utf8').toString('base64'), [235])
        }

        await cmd(`MAIL FROM:<${username}>`, [250])
        for (const rcpt of recipients) {
          await cmd(`RCPT TO:<${rcpt}>`, [250, 251])
        }
        await cmd('DATA', [354])
        awaitingAcceptance = true
        await cmd(dotStuff(mimeMessage) + '\r\n.', [250])
        awaitingAcceptance = false
        // DATA was accepted. A slow or missing QUIT acknowledgement cannot undo delivery.
        // Give the peer time to send 221 and close gracefully, without blocking the caller.
        socket.setTimeout(1500, () => socket.destroy())
        socket.unref()
        socket.end('QUIT\r\n')
        finish(null, { detail: `已发送邮件至 ${recipients.join(', ')}` })
      } catch (err) {
        finish(err)
      }
    }

    const initialSock = secure
      ? tls.connect({ host, port: numericPort, servername: host })
      : net.connect({ host, port: numericPort })
    attachSocket(initialSock)
    runSession()
  })
}

async function sendEmail(config, msg, smtpSendImpl) {
  const tag = scenarioLabel(msg.scenario)
  const subject = `【Soul Stack · ${tag}】${msg.title}`
  const text = `${msg.title}\n\n${msg.body}${msg.url ? '\n\n查看详情：' + msg.url : ''}`
  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#f7f8fc;border-radius:14px;">
      <div style="background:#fff;border:1px solid #e6e8f2;border-left:4px solid #5b9bd5;border-radius:12px;padding:20px 22px;">
        <div style="font-size:12px;color:#5b9bd5;font-weight:600;margin-bottom:6px;">Soul Stack · ${escapeHtml(tag)}</div>
        <h2 style="margin:0 0 12px;font-size:18px;color:#252739;">${escapeHtml(msg.title)}</h2>
        <p style="margin:0 0 14px;font-size:14px;line-height:1.7;color:#4a4d62;white-space:pre-wrap;">${escapeHtml(msg.body)}</p>
        ${msg.url ? `<div style="font-size:12px;color:#6653df;">本机链接：${escapeHtml(msg.url)}</div>` : ''}
      </div>
    </div>
  `.trim()
  const sender = smtpSendImpl || sendSmtpMail
  return sender({
    host: String(config.host || '').trim(),
    port: Number(config.port) || (config.secure !== false ? 465 : 587),
    secure: config.secure !== false,
    username: String(config.username || '').trim(),
    password: String(config.password || ''),
    from: config.from || '',
    to: config.to || '',
    subject,
    text,
    html,
  })
}

// ==================== 6. Bark / Telegram / Slack-Discord / Custom Webhook ====================

async function sendBark(config, msg, fetchImpl) {
  const base = assertHttpUrl(config.serverUrl || 'https://api.day.app', 'Bark 服务器')
    .toString()
    .replace(/\/+$/, '')
  const key = String(config.deviceKey || '').trim()
  if (!key) throw new Error('Bark 缺少设备 Key。')
  const tag = scenarioLabel(msg.scenario)
  const { data } = await fetchJson(
    fetchImpl,
    `${base}/${encodeURIComponent(key)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: `${tag} · ${msg.title}`,
        body: msg.body,
        group: config.group || 'SoulStack',
        level: config.level || 'active',
        ...(msg.url ? { url: msg.url } : {}),
      }),
    },
    'Bark 推送',
  )
  if (replyCode(data?.code) !== 200) {
    throw new Error(`Bark 推送失败：${data.message || data.code}`)
  }
  return { detail: '已通过 Bark 推送至苹果设备' }
}

async function sendTelegram(config, msg, fetchImpl) {
  const token = String(config.botToken || '').trim()
  const chatId = String(config.chatId || '').trim()
  if (!token || !chatId) throw new Error('Telegram 缺少 Bot Token 或 Chat ID。')
  const base = assertHttpUrl(config.apiBase || 'https://api.telegram.org', 'Telegram API')
    .toString()
    .replace(/\/+$/, '')
  const tag = scenarioLabel(msg.scenario)
  const { data } = await fetchJson(
    fetchImpl,
    `${base}/bot${encodeURIComponent(token)}/sendMessage`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: `【Soul Stack · ${tag}】\n${msg.title}\n\n${msg.body}${msg.url ? '\n' + msg.url : ''}`,
      }),
    },
    'Telegram Bot',
  )
  if (typeof data?.ok !== 'boolean') throw uncertain()
  if (!data.ok) {
    throw new Error(`Telegram 发送失败：${data.description || '未知错误'}`)
  }
  return { detail: `已通过 Telegram 发送至 ${chatId}` }
}

async function sendSlackDiscord(config, msg, fetchImpl) {
  const url = assertHttpUrl(config.webhookUrl, 'Slack/Discord Webhook').toString()
  const platform = config.platform || (url.includes('discord.com') ? 'discord' : 'slack')
  const tag = scenarioLabel(msg.scenario)
  const payload =
    platform === 'discord'
      ? {
          content: `**【Soul Stack · ${tag}】${msg.title}**\n${msg.body}${msg.url ? '\n' + msg.url : ''}`,
        }
      : {
          text: `【Soul Stack · ${tag}】${msg.title}\n${msg.body}${msg.url ? '\n' + msg.url : ''}`,
        }
  await fetchJson(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    platform === 'discord' ? 'Discord Webhook' : 'Slack Webhook',
  )
  return { detail: `已发送至 ${platform === 'discord' ? 'Discord' : 'Slack'}` }
}

async function sendCustomWebhook(config, msg, fetchImpl) {
  const url = assertHttpUrl(config.url, '自定义 Webhook').toString()
  const method = config.method === 'PUT' ? 'PUT' : 'POST'
  const headers = { 'Content-Type': 'application/json' }
  if (config.authHeaderName && config.authHeaderValue) {
    headers[String(config.authHeaderName).trim()] = String(config.authHeaderValue)
  }
  await fetchJson(
    fetchImpl,
    url,
    {
      method,
      headers,
      body: JSON.stringify({
        id: String(msg.id || ''),
        scenario: msg.scenario || 'task',
        scenarioLabel: scenarioLabel(msg.scenario),
        title: msg.title,
        body: msg.body,
        url: msg.url || '',
        timestamp: new Date().toISOString(),
        source: 'Soul Stack',
      }),
    },
    '自定义 Webhook',
  )
  return { detail: `已回调自定义 Webhook (${new URL(url).host})` }
}

// ==================== Unified Provider Dispatch ====================

export async function deliverToChannel(
  channel,
  msg,
  { macosSend = macosNotify, fetchImpl = fetch, smtpSend = null } = {},
) {
  const cfg = channel.config || {}
  switch (channel.provider) {
    case 'macos': {
      const res = await macosSend({
        id: msg.id,
        title: msg.title,
        body: msg.body,
        scenario: msg.scenario,
        ...(msg.url ? { url: msg.url } : {}),
      })
      return { detail: res?.detail || '已送达 macOS 通知中心' }
    }
    case 'wechat_push':
      return sendWechatPush(cfg, msg, fetchImpl)
    case 'wecom_webhook':
      return sendWecomWebhook(cfg, msg, fetchImpl)
    case 'wecom_app':
      return sendWecomApp(cfg, msg, fetchImpl)
    case 'feishu_webhook':
      return sendFeishuWebhook(cfg, msg, fetchImpl)
    case 'feishu_app':
      return sendFeishuApp(cfg, msg, fetchImpl)
    case 'dingtalk_webhook':
      return sendDingtalkWebhook(cfg, msg, fetchImpl)
    case 'email_smtp':
      return sendEmail(cfg, msg, smtpSend)
    case 'bark':
      return sendBark(cfg, msg, fetchImpl)
    case 'telegram':
      return sendTelegram(cfg, msg, fetchImpl)
    case 'slack_discord':
      return sendSlackDiscord(cfg, msg, fetchImpl)
    case 'custom_webhook':
      return sendCustomWebhook(cfg, msg, fetchImpl)
    default:
      throw new Error(`不支持的通知通道类型：${channel.provider}`)
  }
}

export function clearTokenCache() {
  tokenCache.clear()
}
