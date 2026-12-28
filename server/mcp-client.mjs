import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { z } from 'zod'
import { MCP_PROTOCOL_VERSION } from '../shared/mcp.mjs'
import { check, one, tx } from './db.mjs'
import { containsCredential } from './attachment-privacy.mjs'
import { mcpState } from './mcp-core.mjs'

const MAX_BYTES = 4 * 1024 * 1024
const MAX_TOOLS = 2000

function validate(message, id) {
  check(message?.jsonrpc === '2.0' && message.id === id, '服务返回了不匹配的 MCP 响应。')
  check(!message.error, `服务拒绝了 ${id === 1 ? 'initialize' : 'tools/list'} 请求。`)
  check(message.result && typeof message.result === 'object', '服务没有返回有效的 MCP 结果。')
  return message.result
}

// Keep one session throughout the handshake, including paginated tools/list requests.
async function exchange(rpc, call) {
  const init = validate(
    await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: call ? 'soul-stack-work' : 'soul-stack-probe', version: '0.2.0' },
      },
    }),
    1,
  )
  await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })
  if (call) {
    const reply = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: call })
    check(reply?.id === 2 && reply.jsonrpc === '2.0' && !reply.error && reply.result && !reply.result.isError,
      '外部工具未返回成功结果，请核对服务状态后再操作。', 502)
    const result = reply.result.structuredContent ?? reply.result.content?.filter((item) => item.type === 'text').map((item) => item.text)
    const text = JSON.stringify(result || [])
    return containsCredential(text) ? '结果可能含有凭据，已在本机拦截。' : text.slice(0, 16000)
  }
  const tools = []
  const cursors = new Set()
  let cursor
  let id = 2
  do {
    const page = validate(
      await rpc({ jsonrpc: '2.0', id, method: 'tools/list', params: cursor ? { cursor } : {} }),
      id++,
    )
    check(Array.isArray(page.tools), '工具列表格式无效。')
    for (const tool of page.tools) {
      check(
        typeof tool?.name === 'string' && tool.name.trim() && tool.name.length <= 512,
        '服务返回了无效的工具名称。',
      )
      check(tools.length < MAX_TOOLS, '工具数量超出单次探测上限。')
      const spec = tool.inputSchema && JSON.stringify(tool.inputSchema).length <= 4096 ? tool.inputSchema : undefined
      tools.push({ name: tool.name, description: String(tool.description || '').slice(0, 200), ...(spec ? { inputSchema: spec } : {}) })
    }
    cursor = page.nextCursor
    if (cursor) {
      check(
        typeof cursor === 'string' && !cursors.has(cursor) && cursors.size < 100,
        '服务返回了无效或重复的工具分页标记。',
      )
      cursors.add(cursor)
    }
  } while (cursor)
  return { serverInfo: init.serverInfo, tools }
}

async function stdio(server, call, signal) {
  const env = { HOME: process.env.HOME || homedir(), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }
  for (const key of server.envKeys || []) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  const child = spawn(server.command, server.args || [], { env, stdio: ['pipe', 'pipe', 'ignore'], signal })
  const stopped = Promise.withResolvers()
  const timer = setTimeout(
    () => stopped.reject(new Error('连接外部 Stdio MCP 服务超时（8 秒），请检查启动命令与参数。')),
    call ? 60000 : 8000,
  )
  child.on('error', (err) =>
    stopped.reject(new Error(err.code === 'ENOENT' ? '找不到指定的启动命令。' : '无法启动外部 MCP 进程。')),
  )
  child.stdin.on('error', () => stopped.reject(new Error('外部 MCP 进程已断开连接。')))
  child.stdout.setEncoding('utf8')
  const chunks = child.stdout[Symbol.asyncIterator]()
  let buffer = ''
  let total = 0
  async function rpc(payload) {
    child.stdin.write(JSON.stringify(payload) + '\n')
    if (payload.id === undefined) return
    while (true) {
      const nl = buffer.indexOf('\n')
      if (nl === -1) {
        const next = await chunks.next()
        check(!next.done, '外部 MCP 进程提前退出，请检查命令和参数。')
        total += Buffer.byteLength(next.value)
        check(total <= MAX_BYTES, '外部 MCP 响应过大。')
        buffer += next.value
        continue
      }
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line.startsWith('{')) continue
      const reply = JSON.parse(line)
      if (reply.id === payload.id) return reply
    }
  }
  try {
    return await Promise.race([exchange(rpc, call), stopped.promise])
  } finally {
    clearTimeout(timer)
    child.stdin.destroy()
    if (child.exitCode === null) child.kill('SIGKILL')
  }
}

// A Streamable HTTP server may leave SSE open after sending the matching response.
async function readResponse(res, id) {
  check(res.body, '服务未返回响应内容。')
  const streaming = res.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
  const decoder = new TextDecoder()
  let text = '',
    bytes = 0
  for await (const chunk of res.body) {
    bytes += chunk.byteLength
    check(bytes <= MAX_BYTES, '外部 MCP 响应过大。')
    text += decoder.decode(chunk, { stream: true })
    if (!streaming) continue
    const events = text.split(/\r?\n\r?\n/)
    text = events.pop()
    for (const event of events) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n')
      if (!data) continue
      const message = JSON.parse(data)
      if (message?.id === id) return message
    }
  }
  check(!streaming, '事件流结束，未收到对应的工具响应。')
  return JSON.parse(text + decoder.decode())
}

async function http(server, call, cancellation) {
  const signal = cancellation ? AbortSignal.any([AbortSignal.timeout(60000), cancellation]) : AbortSignal.timeout(8000)
  const headers = new Headers(server.headers)
  headers.set('Content-Type', 'application/json')
  headers.set('Accept', 'application/json, text/event-stream')
  async function rpc(payload) {
    const res = await fetch(server.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
      redirect: 'manual',
    })
    if (!res.ok || payload.id === undefined) {
      await res.body?.cancel()
      check(
        res.ok,
        `外部 MCP 服务返回 HTTP ${res.status}。${res.status >= 300 && res.status < 400 ? '请改用最终地址。' : ''}`,
      )
      return
    }
    const msg = await readResponse(res, payload.id)
    if (payload.method === 'initialize') {
      const session = res.headers.get('mcp-session-id')
      if (session) headers.set('Mcp-Session-Id', session)
      headers.set('MCP-Protocol-Version', msg.result?.protocolVersion || MCP_PROTOCOL_VERSION)
    }
    return msg
  }
  try {
    return await exchange(rpc, call)
  } catch (err) {
    if (signal.aborted) throw new Error('连接外部 HTTP MCP 服务超时（8 秒）。')
    if (err instanceof TypeError) throw new Error('无法连接外部 MCP 服务，请检查地址、网络和请求头。')
    throw err
  }
}

export async function probeExternalMcpServer(pool, id) {
  check(z.uuid().safeParse(id).success, '外部 MCP 服务编号无效。')
  const server = await one(pool, 'SELECT *, "updatedAt"::text AS revision FROM mcp_servers WHERE id=$1', [id])
  check(server, '未找到该外部 MCP 服务。', 404)
  let tools = [],
    error = null
  try {
    const discovery = server.transport === 'stdio' ? await stdio(server) : await http(server)
    tools = discovery.tools
  } catch (err) {
    error =
      err instanceof SyntaxError
        ? '外部 MCP 响应不是有效的 JSON。'
        : String(err.message || '探测失败').slice(0, 300)
  }
  // Network I/O and child processes never hold the workspace write lock.
  return tx(pool, async (db) => {
    const updated = await db.query(
      `UPDATE mcp_servers
      SET "lastCheckedAt"=now(),"lastStatus"=$1,"lastError"=$2,"discoveredTools"=$3::jsonb,"updatedAt"=now()
      WHERE id=$4 AND "updatedAt"=$5::timestamptz AND EXISTS (SELECT 1 FROM installed_modules WHERE "moduleId"='mcp')`,
      [error ? 'error' : 'online', error, JSON.stringify(tools), id, server.revision],
    )
    check(updated.rowCount === 1, '探测期间配置已变化，已丢弃旧结果，请按最新配置重新探测。', 409)
    const state = await mcpState(db)
    return error ? { ok: false, error, state } : { ok: true, toolCount: tools.length, tools, state }
  })
}

// Work mode never sends connection settings to the model. Tool names come
// from the user's most recent probe, never from a model-supplied endpoint.
const enabled = `enabled AND "lastStatus"='online'
  AND EXISTS (SELECT 1 FROM installed_modules WHERE "moduleId"='mcp')`
const availableTool = (tool) =>
  !/^soul[_-]?stack/i.test(tool.name) && !containsCredential(JSON.stringify(tool))

export async function listWorkTools(pool, query) {
  const { rows } = await pool.query(`SELECT id,name,"discoveredTools" FROM mcp_servers WHERE ${enabled}`)
  const result = []
  let total = 0
  for (const server of rows) {
    for (const tool of server.discoveredTools || []) {
      if (!availableTool(tool)) continue
      if (
        ![server.name, tool.name, tool.description]
          .join(' ')
          .toLowerCase()
          .includes(query.trim().toLowerCase())
      )
        continue
      const item = { server: server.name, target: server.id + '/' + tool.name, ...tool }
      total += JSON.stringify(item).length
      if (result.length >= 80 || total > 20000) return result
      result.push(item)
    }
  }
  return result
}

export async function planMcp(pool, target, input) {
  const id = target.slice(0, 36)
  const name = target.slice(37)
  check(z.uuid().safeParse(id).success && target[36] === '/' && name, '请从已探测的外部工具中选择。')
  const load = () =>
    one(pool, `SELECT *, "updatedAt"::text AS revision FROM mcp_servers WHERE id=$1 AND ${enabled}`, [id])
  const server = await load()
  check(
    server?.discoveredTools?.some((item) => item.name === name && availableTool(item)),
    '该 MCP 工具不可用，请启用并重新探测服务。',
  )
  let args
  try {
    args = JSON.parse(input || '{}')
  } catch {}
  check(
    args && typeof args === 'object' && !Array.isArray(args) && !containsCredential(input),
    '请使用不含凭据的 JSON 对象作为工具参数。',
  )
  const destination = server.transport === 'http' ? new URL(server.url).origin : server.command
  return {
    label: server.name + ' · ' + name,
    preview: { name, destination, transport: server.transport, arguments: args },
    async execute(signal) {
      const current = await load()
      check(current?.revision === server.revision, '外部工具配置已变化，本次未调用。', 409)
      signal.throwIfAborted()
      try {
        const call = { name, arguments: args }
        return await (server.transport === 'stdio' ? stdio : http)(current, call, signal)
      } catch {
        check(false, '未能确认外部工具结果，请检查服务后再试。操作可能已经生效。', 502)
      }
    },
  }
}
