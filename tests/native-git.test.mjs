import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, rm, writeFile, chmod } from 'node:fs/promises'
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
  await t.test('首次提交前也能取消暂存并保留文件内容', async () => {
    const selection = { ...location, paths: ['README.md'] }
    const staged = await request('agent/native/git/stage', selection)
    assert.deepEqual(staged.stagedFiles, ['README.md'])
    const cleared = await request('agent/native/git/unstage', selection)
    assert.equal(cleared.hasStagedChanges, false)
    assert.equal(cleared.files[0].untracked, true)
    assert.equal(await readFile(join(root, 'README.md'), 'utf8'), '# initial\n')
  })
  await execFile('git', ['-C', root, 'add', 'README.md'])
  await execFile('git', ['-C', root, 'commit', '-qm', 'initial'])
  let status = await request('agent/native/git/status', location)
  assert.equal(status.isGit, true)
  assert.equal(status.hasChanges, false)
  await writeFile(join(root, 'README.md'), '# changed\n')
  await writeFile(join(root, 'new.txt'), 'new\n')
  status = await request('agent/native/git/status', location)
  assert.equal(status.files.length, 2)
  assert.equal(status.hasChanges, true)
  await request('agent/native/git/commit', { ...location, message: 'No selection', paths: [] }, 400)
  assert.equal((await request('agent/native/git/status', location)).hasStagedChanges, false)
  assert.equal((await execFile('git', ['-C', root, 'log', '-1', '--pretty=%s'])).stdout.trim(), 'initial')
  const committed = await request('agent/native/git/commit', { ...location, message: 'Update workspace files' })
  assert.equal(committed.ok, true)
  assert.match(committed.sha, /^[0-9a-f]+$/)
  assert.equal(committed.hasChanges, false)
  const log = await execFile('git', ['-C', root, 'log', '-1', '--pretty=%s'])
  assert.equal(log.stdout.trim(), 'Update workspace files')

  await t.test('同名文件重新暂存或分支向前移动后不能沿用旧确认，未暂存的编辑仍会保留', async () => {
    const git = async (...args) => (await execFile('git', ['-C', root, ...args])).stdout.trim()
    const readStatus = () => request('agent/native/git/status', location)
    const commitReviewed = (review, expected) =>
      request('agent/native/git/commit', {
        ...location,
        expectedRevision: review.commitRevision,
        expectedBranch: review.branch,
        expectedStaged: review.stagedFiles,
        message: 'Reviewed content',
      }, expected)
    const file = join(root, 'README.md')
    const original = await git('rev-parse', 'HEAD')
    await writeFile(file, '# review A\n')
    await git('add', 'README.md')
    const first = await readStatus()
    await writeFile(file, '# review B\n')
    await git('add', 'README.md')
    const second = await readStatus()
    assert.deepEqual(first.files, second.files)
    await commitReviewed(first, 409)
    for (const action of ['stage', 'unstage']) {
      await request('agent/native/git/' + action, {
        ...location, expectedRevision: first.commitRevision, paths: ['README.md'],
      }, 409)
    }
    assert.equal(await git('rev-parse', 'HEAD'), original)
    assert.equal(await git('show', ':README.md'), '# review B')
    assert.notEqual(first.commitRevision, second.commitRevision)

    // Move HEAD without changing the staged paths, modes or objects.
    await git('commit', '--only', '--allow-empty', '-qm', 'External commit')
    const third = await readStatus()
    assert.deepEqual(third.files, second.files)
    await commitReviewed(second, 409)
    assert.equal(await git('log', '-1', '--pretty=%s'), 'External commit')

    // Editing the working tree after staging must leave the index intact.
    await writeFile(file, '# local draft\n')
    const working = await readStatus()
    assert.equal(working.commitRevision, third.commitRevision)
    await commitReviewed(third, 200)
    assert.equal(await git('show', 'HEAD:README.md'), '# review B')
    assert.equal(await readFile(file, 'utf8'), '# local draft\n')
    await writeFile(file, '# review B\n')
  })

  await t.test('未解决的合并冲突会阻止暂存并提交，手动解决后可以继续', async () => {
    const git = async (...args) => (await execFile('git', ['-C', root, ...args])).stdout.trim()
    const original = await git('branch', '--show-current')
    const name = 'README.md'
    const file = join(root, name)
    await git('switch', '-q', '-c', 'review-conflict')
    await writeFile(file, 'incoming\n')
    await git('commit', '-qam', 'Incoming')
    await git('switch', '-q', original)
    await writeFile(file, 'local\n')
    await git('commit', '-qam', 'Local changes')
    await assert.rejects(git('merge', '--no-edit', 'review-conflict'))
    const status = await request('agent/native/git/status', location)
    assert.equal(status.hasConflicts, true)
    assert.equal(status.files[0].conflicted, true)
    assert.equal(status.files[0].staged, false)
    const blocked = await request('agent/native/git/commit', {
      ...location, expectedRevision: status.commitRevision, paths: [name], message: 'Must not resolve by adding',
    }, 409)
    assert.match(blocked.error, /冲突/)
    assert.equal(await git('diff', '--name-only', '--diff-filter=U'), name)
    await writeFile(file, 'resolved\n')
    const resolved = await request('agent/native/git/stage', {
      ...location, expectedRevision: status.commitRevision, paths: [name],
    })
    assert.equal(resolved.hasConflicts, false)
    const result = await request('agent/native/git/commit', {
      ...location, expectedRevision: resolved.commitRevision, expectedStaged: [name], message: 'Merge reviewed',
    })
    assert.equal(result.hasChanges, false)
    assert.equal(await git('show', 'HEAD:' + name), 'resolved')
  })

  await t.test('挂载子目录时仅操作目录内的所选文件，阻止夹带目录外的暂存项', async () => {
    const folder = join(root, 'feature')
    await mkdir(join(folder, 'feature'), { recursive: true })
    const mounted = await request('workspaces', { op: 'add', path: folder, isDefault: false })
    const dirId = mounted.item.id
    const child = await request('threads', { agentMode: 'native', workspaceDirIds: [dirId] })
    const scope = { dirId, threadId: child.id, agentEpoch: child.agentEpoch }
    const git = async (...args) => (await execFile('git', ['-C', root, ...args])).stdout.trim()
    const target = 'feature/notes.md'
    const sibling = 'feature/feature/notes.md'
    const outside = 'notes.md'
    for (const path of [target, sibling, outside]) await writeFile(join(root, path), path + '\n')
    const selection = { ...scope, paths: [target] }
    await request('agent/native/git/stage', selection)
    assert.equal(await git('diff', '--cached', '--name-only'), target)
    const unstaged = await request('agent/native/git/unstage', selection)
    assert.equal(await git('diff', '--cached', '--name-only'), '')
    assert.deepEqual(unstaged.files.map(file => file.path).sort(), [sibling, target])
    await request('agent/native/git/stage', { ...scope, paths: [outside] }, 409)
    await git('add', '--', outside)
    const blocked = await request('agent/native/git/status', scope)
    assert.equal(blocked.hasStagedOutside, true)
    assert.deepEqual(blocked.stagedFiles, [])
    await request('agent/native/git/commit', { ...selection, message: 'Review required' }, 409)
    assert.equal(await git('diff', '--cached', '--name-only'), outside)
    await git('restore', '--staged', '--', outside)
    await request('agent/native/git/commit', { ...selection, message: 'One nested file', expectedStaged: [] })
    assert.equal(await git('show', '--pretty=', '--name-only', 'HEAD'), target)
    await request('agent/native/git/commit', { ...scope, message: 'Remaining files in this workspace' })
    assert.equal(await git('show', '--pretty=', '--name-only', 'HEAD'), sibling)
    assert.equal(await git('status', '--porcelain=v1'), '?? ' + outside)
    await git('mv', '--', target, 'renamed.md')
    const moved = await request('agent/native/git/status', scope)
    assert.equal(moved.hasStagedOutside, true)
    assert.deepEqual(moved.files, [])
    await request('agent/native/git/commit', { ...scope, message: 'Cross-directory rename' }, 409)
  })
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
  await request('agent/native/git/commit', {
    ...location, message: 'Review is outdated', paths: ['two.txt'], expectedStaged: [],
  }, 409)
  assert.deepEqual((await request('agent/native/git/status', location)).stagedFiles, ['one.txt'])
  status = await request('agent/native/git/unstage', { ...location, paths: ['one.txt'] })
  assert.equal(status.hasStagedChanges, false)
  await request('agent/native/git/commit', {
    ...location, message: 'Previously staged files are gone', expectedStaged: ['one.txt'],
  }, 409)
  const committed = await request('agent/native/git/commit', {
    ...location, message: 'Stage only one file', paths: ['one.txt'], expectedStaged: [],
  })
  assert.equal(committed.hasChanges, true)
  assert.equal((await execFile('git', ['-C', root, 'show', '--pretty=', '--name-only', 'HEAD'])).stdout.trim(), 'one.txt')
  const pushed = await request('agent/native/git/push', location)
  assert.equal(pushed.ok, true)
  assert.equal((await execFile('git', ['--git-dir', bare, 'branch', '--show-current'])).stdout.trim(), branch)
  const pr = await request('agent/native/git/pr', { ...location, title: 'Stage flow', body: 'Test body', base: branch })
  assert.equal(pr.url, 'https://github.com/example/project/pull/7')
  // File names are literal, including Chinese, spaces and Git glob syntax.
  const title = ' 材料 [1] -> 新.txt'
  await writeFile(join(root, title), '第一行\n')
  await writeFile(join(root, ' 材料 1 -> 新.txt'), '另一份\n')
  status = await request('agent/native/git/status', location)
  assert.ok(status.files.some((file) => file.path === title && file.previousPath === null))
  status = await request('agent/native/git/stage', { ...location, paths: [title] })
  assert.deepEqual(status.stagedFiles, [title])
  assert.equal(status.files.find((file) => file.path === title).stagedAdded, 1)
  await request('agent/native/git/commit', { ...location, message: '中文版', expectedStaged: [title] })
  const renamed = '第二版\t材料.txt'
  await execFile('git', ['-C', root, 'mv', '--', title, renamed])
  status = await request('agent/native/git/status', location)
  assert.deepEqual(status.stagedFiles, [renamed])
  assert.equal(status.files.find((file) => file.path === renamed).previousPath, title)
  await request('agent/native/git/commit', {
    ...location, message: 'Wrong branch', expectedBranch: branch + '-other', expectedStaged: [renamed],
  }, 409)
  status = await request('agent/native/git/unstage', { ...location, paths: [renamed] })
  assert.equal(status.hasStagedChanges, false)
  assert.ok(status.files.some((file) => file.path === renamed && file.untracked))
})
