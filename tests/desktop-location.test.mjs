import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const run = promisify(execFile)

test(
  'Mac 定位合并并发请求，处理首次授权、权限变化、超时和迟到的回调',
  {
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'soulstack-location-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const binary = join(dir, 'check')
    await run(
      '/usr/bin/xcrun',
      [
        'swiftc',
        '-parse-as-library',
        'native/desktop/LocationBridge.swift',
        'tests/LocationBridgeChecks.swift',
        '-o',
        binary,
      ],
      { timeout: 90_000 },
    )
    const { stdout } = await run(binary, [], { timeout: 10_000 })
    assert.match(stdout, /PASS/)
  },
)
