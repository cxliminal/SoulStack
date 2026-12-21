import { connect, migrate } from '../server/db.mjs'
import { randomUUID } from 'node:crypto'
export async function fixture() {
  const name = 'ss_test_' + randomUUID().replaceAll('-', '')
  const admin = connect('postgres')
  await admin.query('CREATE DATABASE ' + name)
  const pool = connect(name)
  const close = async () => {
    await pool.end()
    await admin.query('DROP DATABASE ' + name + ' WITH (FORCE)')
    await admin.end()
  }
  try {
    await migrate(pool)
  } catch (e) {
    await close()
    throw e
  }
  return { pool, close }
}
