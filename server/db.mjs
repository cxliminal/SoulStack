import pg from 'pg'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { DateTime } from 'luxon'

export const zone = 'Asia/Shanghai'
export const local = () => DateTime.now().setZone(zone)
pg.types.setTypeParser(1082, (value) => value)
pg.types.setTypeParser(1184, (value) => new Date(value).toISOString())

export function connect(database = 'soul_stack') {
  const pool = new pg.Pool({
    host: process.env.SOUL_HOME || join(homedir(), '.local/share/soulstack'),
    port: 54836,
    database,
    user: 'soulstack',
    max: 6,
    connectionTimeoutMillis: 3000,
  })
  pool.on('error', (e) => console.error('PostgreSQL', e.code))
  return pool
}
export async function migrate(pool) {
  await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
  const { backfillAutoReminders } = await import('./auto-reminders.mjs')
  await tx(pool, backfillAutoReminders)
}

// Files referenced by database rows must survive a rolled-back deletion.
const commitHooks = new WeakMap()
export function afterCommit(db, callback) {
  const hooks = commitHooks.get(db)
  check(hooks, '需要在写入事务中安排文件清理。', 500)
  hooks.push(callback)
}

// Single-user app. All writes share one short transaction lock, never held during model inference.
export async function tx(pool, callback, write = true, stageLocal = null) {
  const db = await pool.connect()
  const hooks = []
  if (write) commitHooks.set(db, hooks)
  let committed = false
  try {
    await db.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    // Only populate transaction-local temp tables here. Slow filesystem reads
    // must not hold the application write lock. Recheck grants after locking.
    if (stageLocal) await stageLocal(db)
    if (write) await db.query('SELECT pg_advisory_xact_lock(413721)')
    const result = await callback(db)
    await db.query('COMMIT')
    committed = true
    return result
  } catch (e) {
    await db.query('ROLLBACK')
    throw e
  } finally {
    commitHooks.delete(db)
    db.release()
    if (committed) {
      for (const fn of hooks) {
        try {
          await fn()
        } catch (error) {
          console.error('提交后的文件清理未完成', error.code || error.name)
        }
      }
    }
  }
}
export async function one(db, sql, args = []) {
  return (await db.query(sql, args)).rows[0]
}
export function check(value, message, status = 400) {
  if (!value) throw Object.assign(new Error(message), { status })
}
