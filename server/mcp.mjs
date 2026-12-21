#!/usr/bin/env node
import { connect, migrate } from './db.mjs'
import { handleMcpRequest } from './mcp-core.mjs'

// Keep the CLI independent of unrelated PGDATABASE settings. Tests opt into a disposable fixture.
const fixture = process.env.SOULSTACK_MCP_TEST_DB
if (fixture !== undefined && !/^ss_test_[a-f0-9]{32}$/.test(fixture))
  throw new Error('测试数据库名称不正确。')
const pool = connect(fixture)
await migrate(pool)

let clientName = 'stdio-client'
let buffer = Buffer.alloc(0)
let closing = false
let queue = Promise.resolve()

function writeMessage(payload) {
  if (!payload) return
  process.stdout.write(JSON.stringify(payload) + '\n')
}

function enqueue(rawJson) {
  queue = queue.then(async () => {
    let msg
    try {
      msg = JSON.parse(rawJson)
    } catch {
      writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    if (msg?.method === 'initialize' && msg?.params?.clientInfo?.name) {
      clientName = String(msg.params.clientInfo.name)
    }
    try {
      writeMessage(await handleMcpRequest(pool, msg, { transport: 'stdio', clientName }))
    } catch {
      if (msg?.id !== undefined)
        writeMessage({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32603, message: '本机服务暂时不可用，请稍后重试。' },
        })
    }
  })
}

function drain() {
  while (buffer.length > 0) {
    // Support both LSP-style Content-Length framing and standard MCP NDJSON lines.
    const prefix = buffer.subarray(0, 32).toString('utf8')
    if (/^Content-Length:/i.test(prefix)) {
      const headerEnd = buffer.indexOf('\r\n\r\n')
      if (headerEnd === -1) return
      const headers = buffer.subarray(0, headerEnd).toString('utf8')
      const match = /Content-Length:\s*(\d+)/i.exec(headers)
      if (!match) {
        buffer = buffer.subarray(headerEnd + 4)
        continue
      }
      const len = Number(match[1])
      const total = headerEnd + 4 + len
      if (buffer.length < total) return
      const body = buffer.subarray(headerEnd + 4, total).toString('utf8')
      buffer = buffer.subarray(total)
      enqueue(body)
      continue
    }
    const nl = buffer.indexOf(0x0a)
    if (nl === -1) return
    const line = buffer.subarray(0, nl).toString('utf8').trim()
    buffer = buffer.subarray(nl + 1)
    if (line) enqueue(line)
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  drain()
})

async function shutdown() {
  if (closing) return
  closing = true
  process.stdin.pause()
  const last = buffer.toString('utf8').trim()
  if (last) enqueue(last)
  await queue
  await pool.end()
}

process.stdin.on('end', shutdown)
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
