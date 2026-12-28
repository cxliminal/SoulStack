import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from './fixture.mjs'

test('临时数据库等最后一个连接真正关闭后再清理', async (t) => {
  const { pool, close } = await fixture()
  const errors = []
  pool.on('error', (error) => errors.push(error.code))
  const events = []
  try {
    const clients = await Promise.all([pool.connect(), pool.connect()])
    for (const [i, client] of clients.entries()) {
      const end = client.end.bind(client)
      // Keep one idle socket open while the other finishes disconnecting.
      if (i === 0) t.mock.method(client, 'end', (...args) => setTimeout(() => end(...args), 120))
      client.once('end', () => events.push(i))
      client.release()
    }
  } finally {
    await close()
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(events.sort(), [0, 1])
})
