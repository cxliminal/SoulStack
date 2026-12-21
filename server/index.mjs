import { connect } from './db.mjs'
import { startService } from './service.mjs'
import { closeAllDbStudioPools } from './dbstudio-drivers.mjs'

const pool = connect()
pool.on('error', () => process.exit(1))
const service = await startService(pool)
console.log('Soul Stack http://127.0.0.1:4761')
let closing
const close = () =>
  (closing ??= (async () => {
    await service.close()
    await closeAllDbStudioPools().catch(() => {})
    await pool.end()
  })())
process.once('SIGTERM', close)
process.once('SIGINT', close)
