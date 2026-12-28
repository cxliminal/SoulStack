import { connect, migrate } from '../server/db.mjs'
import { randomUUID } from 'node:crypto'
export async function fixture() {
  const name = 'ss_test_' + randomUUID().replaceAll('-', '')
  const admin = connect('postgres')
  await admin.query('CREATE DATABASE ' + name)
  const pool = connect(name)
  // pg-pool can resolve end() when the last idle client leaves the pool,
  // before its socket finishes closing. Dropping the database at that point
  // can terminate a healthy client and emit 57P01 during the next test.
  const connections = new Set()
  pool.on('connect', (client) => {
    const closed = new Promise((resolve) => client.once('end', resolve))
    connections.add(closed)
    closed.then(() => connections.delete(closed))
  })
  const close = async () => {
    try {
      await pool.end()
      await Promise.all(connections)
      await admin.query('DROP DATABASE ' + name + ' WITH (FORCE)')
    } finally {
      await admin.end()
    }
  }
  try {
    await migrate(pool)
  } catch (e) {
    await close()
    throw e
  }
  return { pool, close }
}
