import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { appFor } from '../server/app.mjs'
import { fixture } from '../tests/fixture.mjs'

const binary = process.argv[2]
assert.ok(binary?.endsWith('/SoulStackQA.app/Contents/MacOS/SoulStack'), '仅运行独立测试版本')
const root = process.argv[3] || (await mkdtemp(join(tmpdir(), 'soulstack-window-')))
const home = join(root, 'desktop-fixture')
await mkdir(home, { recursive: true, mode: 0o700 })
const { pool, close } = await fixture()
const app = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  model: async ({text}) => {
    if (process.env.DESKTOP_TEST_AUDIO && text.includes('会议')) {
      return {summary:'已收到会议问题。',actions:[]}
    }
    throw Error('未配置测试模型')
  },
})
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const task = spawn(binary, [], {
    env: {
      ...process.env,
      DESKTOP_TEST_PORT: String(server.address().port),
      DESKTOP_TEST_HOME: home,
      DESKTOP_TEST_COLD: '0',
    },
    stdio: 'inherit',
    timeout: process.env.SOULSTACK_DESKTOP_TURNS ? 260000 : 110000,
    killSignal: 'SIGKILL',
  })
  const [code, signal] = await once(task, 'exit')
  assert.equal(code, 0, signal || 'macOS 窗口检查失败')
  const notes = (await pool.query('SELECT path, markdown FROM note_pages')).rows
  assert.equal(notes.length, 1)
  assert.ok(notes[0].markdown.includes('这段文字'))
  const { navigation } = await (
    await fetch('http://127.0.0.1:' + server.address().port + '/api/state')
  ).json()
  assert.deepEqual(navigation.items[0], { key: 'notes', label: '随手记', icon: 'bookmark' })
  console.log('独立窗口与网页共用数据已验证')
} finally {
  await app.locals.closeAgents()
  server.closeAllConnections()
  await server[Symbol.asyncDispose]()
  await close()
  if (!process.argv[3]) await rm(root, { recursive: true, force: true })
}
