import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { appFor } from '../server/app.mjs'
import { meetingDetail } from '../server/meetings.mjs'
import { fixture } from '../tests/fixture.mjs'

const binary = process.argv[2]
assert.ok(binary?.endsWith('/SoulStackQA.app/Contents/MacOS/SoulStack'), '仅运行独立测试版本')
const root = process.argv[3] || (await mkdtemp(join(tmpdir(), 'soulstack-window-')))
const home = join(root, 'desktop-fixture')
await mkdir(home, { recursive: true, mode: 0o700 })
const { pool, close } = await fixture()
const app = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  model: async ({ text }) => {
    if (process.env.DESKTOP_TEST_AUDIO && text.includes('会议')) {
      return { summary: '已收到会议问题。', actions: [] }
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
  const notes = (await pool.query('SELECT id, markdown, "deletedAt" FROM note_pages')).rows
  const recordings = (await pool.query('SELECT DISTINCT "meetingId" FROM meeting_audios')).rows
  const withAudio = Boolean(process.env.DESKTOP_TEST_AUDIO)
  assert.equal(recordings.length, withAudio ? 1 : 0, '只在语音专项中产生一场录音')
  assert.equal(notes.length, withAudio ? 2 : 1, '每篇手写笔记与自动同步的逐字稿都只保存一次')
  assert.ok(notes.every((note) => !note.deletedAt))
  const handwritten = notes.filter((note) => note.markdown.includes('这段文字'))
  assert.equal(handwritten.length, 1)
  assert.doesNotMatch(handwritten[0].markdown, /<!-- soulstack:meeting:/)
  if (withAudio) {
    const { linkedNote, segments } = await meetingDetail(pool, recordings[0].meetingId)
    const transcript = notes.find((note) => note.id === linkedNote?.id)
    assert.ok(transcript && transcript.id !== handwritten[0].id, '逐字稿需要独立且正确关联的笔记')
    assert.match(transcript.markdown, /## 逐字稿/)
    assert.ok(segments.some((segment) => segment.text.includes('会议')))
    for (const segment of segments) assert.ok(transcript.markdown.includes(segment.text))
    console.log('会议笔记与离线转写逐段一致，手写笔记不受影响')
  }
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
