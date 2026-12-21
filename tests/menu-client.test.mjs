import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'

const run = promisify(execFile)

test(
  '菜单栏客户端读写隔离工作区，识别过期任务、专注冲突和 HTTP 200 中的对话失败',
  {
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'soulstack-quick-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const binary = join(dir, 'check')
    await run(
      '/usr/bin/xcrun',
      [
        'swiftc',
        '-parse-as-library',
        'native/QuickClient.swift',
        'tests/MenuClientChecks.swift',
        '-o',
        binary,
      ],
      {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        timeout: 90_000,
      },
    )
    const { pool, close } = await fixture()
    let calls = 0
    const server = appFor(pool, {
      listModels: async () => [],
      model: async () => {
        if (++calls === 2) throw Object.assign(new Error('模型暂时不可用'), { status: 503 })
        return { summary: '为你查好了', actions: [] }
      },
    }).listen(0, '127.0.0.1')
    t.after(async () => {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      await close()
    })
    await once(server, 'listening')
    const { stdout } = await run(binary, [], {
      env: {
        ...process.env,
        SOUL_STACK_URL: `http://127.0.0.1:${server.address().port}/`,
        TZ: 'America/Los_Angeles',
      },
      cwd: dir,
      timeout: 30_000,
    })
    assert.match(stdout, /PASS/)
    assert.equal(calls, 2)
    const { rows: notes } = await pool.query('SELECT path,markdown,"agentAllowed" FROM note_pages')
    assert.equal(notes.length, 1)
    assert.match(notes[0].path, /^速记\//)
    assert.equal(notes[0].markdown, '记下思路\n[[研发/回顾]] #随记\n\n续写第二段')
    assert.equal(notes[0].agentAllowed, false)
    assert.equal((await pool.query('SELECT id FROM tasks')).rowCount, 1)
  },
)
