import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { appFor } from '../server/app.mjs'
import { fixture } from './fixture.mjs'

const execFile = promisify(execFileCallback)

test('Codex 工作区的 Git 状态和提交接口真实落盘', async (t) => {
  const { pool, close } = await fixture()
  const root = await mkdtemp(join(tmpdir(), 'soulstack-native-git-'))
  await execFile('git', ['init', '-q', root])
  await execFile('git', ['-C', root, 'config', 'user.email', 'soulstack@example.invalid'])
  await execFile('git', ['-C', root, 'config', 'user.name', 'SoulStack Test'])
  await writeFile(join(root, 'README.md'), '# initial\n')
  await execFile('git', ['-C', root, 'add', 'README.md'])
  await execFile('git', ['-C', root, 'commit', '-qm', 'initial'])
  const branch = (await execFile('git', ['-C', root, 'branch', '--show-current'])).stdout.trim()
  const api = appFor(pool, { listModels: async () => [] })
  const server = express().use(api).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const request = async (path, body, expected = 200) => {
    const response = await fetch(origin + '/api/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Soul-Stack': 'local' },
      body: JSON.stringify(body),
    })
    const value = await response.json()
    assert.equal(response.status, expected, path + ' · ' + JSON.stringify(value))
    return value
  }
  t.after(async () => {
    await api.locals.closeAgents()
    await server[Symbol.asyncDispose]()
    await close()
    await rm(root, { recursive: true, force: true })
  })

  const workspace = await request('workspaces', { op: 'add', path: root, label: 'Git test', isDefault: false })
  const dir = workspace.item
  const thread = await request('threads', { agentMode: 'native', workspaceDirIds: [dir.id] })
  const location = { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId: dir.id }
  let status = await request('agent/native/git/status', location)
  assert.equal(status.isGit, true)
  assert.equal(status.hasChanges, false)
  await writeFile(join(root, 'README.md'), '# changed\n')
  await writeFile(join(root, 'new.txt'), 'new\n')
  status = await request('agent/native/git/status', location)
  assert.equal(status.files.length, 2)
  assert.equal(status.hasChanges, true)
  const committed = await request('agent/native/git/commit', { ...location, message: 'Update workspace files' })
  assert.equal(committed.ok, true)
  assert.match(committed.sha, /^[0-9a-f]+$/)
  assert.equal(committed.hasChanges, false)
  const log = await execFile('git', ['-C', root, 'log', '-1', '--pretty=%s'])
  assert.equal(log.stdout.trim(), 'Update workspace files')
})

test('Codex 工作区支持分阶段提交、Push 和 PR 创建', async (t) => {
  const { pool, close } = await fixture()
  const root = await mkdtemp(join(tmpdir(), 'soulstack-native-git-flow-'))
  const bare = await mkdtemp(join(tmpdir(), 'soulstack-native-git-origin-'))
  const gh = join(root, 'gh-fake')
  await execFile('git', ['init', '-q', root])
  await execFile('git', ['init', '--bare', '-q', bare])
  await execFile('git', ['-C', root, 'config', 'user.email', 'soulstack@example.invalid'])
  await execFile('git', ['-C', root, 'config', 'user.name', 'SoulStack Test'])
  await writeFile(join(root, 'one.txt'), 'one\n')
  await writeFile(join(root, 'two.txt'), 'two\n')
  await execFile('git', ['-C', root, 'add', '.'])
  await execFile('git', ['-C', root, 'commit', '-qm', 'initial'])
  const branch = (await execFile('git', ['-C', root, 'branch', '--show-current'])).stdout.trim()
  await execFile('git', ['-C', root, 'remote', 'add', 'origin', bare])
  await writeFile(gh, '#!/bin/sh\nprintf "https://github.com/example/project/pull/7\\n"\n')
  await chmod(gh, 0o700)
  const previousGh = process.env.GH_BIN
  process.env.GH_BIN = gh
  const api = appFor(pool, { listModels: async () => [] })
  const server = express().use(api).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const request = async (path, body, expected = 200) => {
    const response = await fetch(origin + '/api/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Soul-Stack': 'local' }, body: JSON.stringify(body),
    })
    const value = await response.json()
    assert.equal(response.status, expected, path + ' · ' + JSON.stringify(value))
    return value
  }
  t.after(async () => {
    await api.locals.closeAgents()
    await server[Symbol.asyncDispose]()
    await close()
    await rm(root, { recursive: true, force: true })
    await rm(bare, { recursive: true, force: true })
    if (previousGh === undefined) delete process.env.GH_BIN
    else process.env.GH_BIN = previousGh
  })

  const workspace = await request('workspaces', { op: 'add', path: root, label: 'Git flow test', isDefault: false })
  const dir = workspace.item
  const thread = await request('threads', { agentMode: 'native', workspaceDirIds: [dir.id] })
  const location = { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId: dir.id }
  await writeFile(join(root, 'one.txt'), 'one changed\n')
  await writeFile(join(root, 'two.txt'), 'two changed\n')
  let status = await request('agent/native/git/status', location)
  assert.equal(status.hasStagedChanges, false)
  status = await request('agent/native/git/stage', { ...location, paths: ['one.txt'] })
  assert.deepEqual(status.stagedFiles, ['one.txt'])
  status = await request('agent/native/git/unstage', { ...location, paths: ['one.txt'] })
  assert.equal(status.hasStagedChanges, false)
  const committed = await request('agent/native/git/commit', { ...location, message: 'Stage only one file', paths: ['one.txt'] })
  assert.equal(committed.hasChanges, true)
  assert.equal((await execFile('git', ['-C', root, 'show', '--pretty=', '--name-only', 'HEAD'])).stdout.trim(), 'one.txt')
  const pushed = await request('agent/native/git/push', location)
  assert.equal(pushed.ok, true)
  assert.equal((await execFile('git', ['--git-dir', bare, 'branch', '--show-current'])).stdout.trim(), branch)
  const pr = await request('agent/native/git/pr', { ...location, title: 'Stage flow', body: 'Test body', base: branch })
  assert.equal(pr.url, 'https://github.com/example/project/pull/7')
})
