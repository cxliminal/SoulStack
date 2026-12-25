import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { check } from '../db.mjs'
import { located, parse, workspace } from './workspace.mjs'

const execFile = promisify(execFileCallback)
const gitTarget = z.enum(['finder', 'terminal', 'vscode', 'cursor', 'zed', 'ghostty', 'iterm', 'warp'])
const pathSchema = z.string().trim().min(1).max(3000).refine(value => !value.includes('\0') && !value.startsWith('/') && !/^(?:\.\.?)(?:\/|$)/.test(value) && !value.includes('/../'), '文件路径无效。')
const pathsSchema = z.array(pathSchema).max(500).default([])
const commitBody = located.extend({ message: z.string().trim().min(1).max(200), paths: pathsSchema.optional() })
const mutationBody = located.extend({ paths: pathsSchema })
const pushBody = located.extend({ remote: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).default('origin'), branch: z.string().trim().min(1).max(200).refine(value => !value.startsWith('-') && !value.includes('..'), '分支名无效。').optional() })
const prBody = pushBody.extend({ title: z.string().trim().min(1).max(200), body: z.string().max(12000).default(''), base: z.string().trim().min(1).max(200).optional() })

async function runCommand(command, args, cwd, options = {}) {
  try {
    const result = await execFile(command, args, {
      cwd,
      encoding: 'utf8',
      timeout: options.timeout || 15_000,
      maxBuffer: options.maxBuffer || 2 * 1024 * 1024,
      env: options.env,
    })
    return { stdout: String(result.stdout || ''), stderr: String(result.stderr || '') }
  } catch (error) {
    const detail = String(error.stderr || error.stdout || error.message || '')
    const failure = new Error(detail.trim() || '命令执行失败。')
    failure.code = error.code
    failure.status = error.status
    throw failure
  }
}

async function runGit(cwd, args, options = {}) {
  try {
    const result = await execFile('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      timeout: options.timeout || 15_000,
      maxBuffer: options.maxBuffer || 2 * 1024 * 1024,
    })
    return String(result.stdout || '')
  } catch (error) {
    const detail = String(error.stderr || error.stdout || error.message || '')
    const failure = new Error(detail.trim() || 'Git 操作失败。')
    failure.code = error.code
    failure.status = error.status
    throw failure
  }
}

async function repository(cwd) {
  try {
    const root = (await runGit(cwd, ['rev-parse', '--show-toplevel'], { timeout: 5000 })).trim()
    return root || null
  } catch {
    return null
  }
}

function parseStatus(raw) {
  return raw.split('\n').map(line => line.trimEnd()).filter(Boolean).map((line) => {
    const xy = line.slice(0, 2)
    let path = line.slice(3).trim()
    let previousPath = null
    const rename = path.match(/^(.*)\s+->\s+(.*)$/)
    if (rename) {
      previousPath = rename[1]
      path = rename[2]
    }
    return {
      path,
      previousPath,
      index: xy[0] || ' ',
      worktree: xy[1] || ' ',
      staged: xy[0] !== ' ' && xy[0] !== '?',
      untracked: xy === '??',
      status: xy,
    }
  }).filter(entry => entry.path)
}

function parseNumstat(raw) {
  const stats = new Map()
  for (const line of raw.split('\n')) {
    const [added, removed, ...rest] = line.split('\t')
    if (!rest.length || !/^\d+$/.test(added) || !/^\d+$/.test(removed)) continue
    stats.set(rest.join('\t'), { added: Number(added), removed: Number(removed) })
  }
  return stats
}

function commandOutput(result) {
  return [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
}

async function hasStaged(cwd) {
  try {
    await execFile('git', ['-C', cwd, 'diff', '--cached', '--quiet'], { encoding: 'utf8', timeout: 5000 })
    return false
  } catch (error) {
    if (error.code === 1) return true
    throw error
  }
}

async function remoteInfo(cwd, remote = 'origin') {
  try {
    const url = (await runGit(cwd, ['remote', 'get-url', remote], { timeout: 5000 })).trim()
    return { remote, url }
  } catch { return { remote, url: '' } }
}

async function defaultBranch(cwd, remote = 'origin', fallback = '') {
  try {
    const head = (await runGit(cwd, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`], { timeout: 5000 })).trim()
    if (head.startsWith(remote + '/')) return head.slice(remote.length + 1)
  } catch {}
  try {
    const refs = (await runGit(cwd, ['for-each-ref', '--format=%(refname:short)', `refs/remotes/${remote}`], { timeout: 5000 }))
      .split('\n').map(value => value.trim()).filter(value => value.startsWith(remote + '/'))
      .map(value => value.slice(remote.length + 1)).filter(value => value && value !== 'HEAD')
    return refs.find(value => ['main', 'master', 'develop', 'trunk'].includes(value)) || refs[0] || fallback
  } catch { return fallback }
}

async function ghAvailable() {
  const gh = process.env.GH_BIN || 'gh'
  try {
    await execFile(gh, ['--version'], { encoding: 'utf8', timeout: 3000, maxBuffer: 64 * 1024 })
    return true
  } catch { return false }
}

async function withStatus(db, location, cwd, root) {
  const [branch, rawStatus, rawStats, rawStagedStats, remote, gh] = await Promise.all([
    runGit(cwd, ['branch', '--show-current']),
    runGit(cwd, ['status', '--porcelain=v1', '--untracked-files=all']),
    runGit(cwd, ['diff', 'HEAD', '--numstat']).catch(() => ''),
    runGit(cwd, ['diff', '--cached', '--numstat']).catch(() => ''),
    remoteInfo(cwd),
    ghAvailable(),
  ])
  const stats = parseNumstat(rawStats)
  const stagedStats = parseNumstat(rawStagedStats)
  const files = parseStatus(rawStatus).map(file => ({
    ...file,
    ...(stats.get(file.path) || { added: 0, removed: 0 }),
    stagedAdded: stagedStats.get(file.path)?.added || 0,
    stagedRemoved: stagedStats.get(file.path)?.removed || 0,
  }))
  const stagedFiles = files.filter(file => file.staged)
  const currentBranch = branch.trim()
  const baseBranch = await defaultBranch(cwd, remote.remote, currentBranch)
  return {
    isGit: true,
    cwd,
    root,
    branch: currentBranch || 'HEAD',
    defaultBranch: baseBranch || 'main',
    remote: remote.remote,
    remoteUrl: remote.url,
    ghAvailable: gh,
    canPush: !!remote.url && branch.trim() !== '',
    canCreatePr: !!remote.url && branch.trim() !== '' && gh,
    files,
    stagedFiles: stagedFiles.map(file => file.path),
    hasChanges: files.length > 0,
    hasStagedChanges: stagedFiles.length > 0,
    additions: files.reduce((sum, file) => sum + file.added, 0),
    removals: files.reduce((sum, file) => sum + file.removed, 0),
    stagedAdditions: stagedFiles.reduce((sum, file) => sum + file.stagedAdded, 0),
    stagedRemovals: stagedFiles.reduce((sum, file) => sum + file.stagedRemoved, 0),
  }
}

export async function status(db, data) {
  const body = parse(located, data)
  const { cwd } = await workspace(db, body)
  check(cwd, '当前对话没有可用的工作目录。', 404)
  const root = await repository(cwd)
  if (!root) return { isGit: false, cwd, files: [], hasChanges: false, hasStagedChanges: false }
  return withStatus(db, { threadId: body.threadId, agentEpoch: body.agentEpoch, dirId: body.dirId }, cwd, root)
}

async function mutateStage(db, data, mode) {
  const body = parse(mutationBody, data)
  const { cwd } = await workspace(db, body)
  const root = await repository(cwd)
  check(root, '当前工作目录不是 Git 仓库。', 409)
  check(body.paths.length, '请选择至少一个文件。', 400)
  const args = mode === 'stage' ? ['add', '--', ...body.paths] : ['restore', '--staged', '--', ...body.paths]
  await runGit(cwd, args, { timeout: 30_000 })
  return status(db, { threadId: body.threadId, agentEpoch: body.agentEpoch, dirId: body.dirId })
}

export async function stage(db, data) { return mutateStage(db, data, 'stage') }
export async function unstage(db, data) { return mutateStage(db, data, 'unstage') }

export async function commit(db, data) {
  const body = parse(commitBody, data)
  const { cwd } = await workspace(db, body)
  check(cwd, '当前对话没有可用的工作目录。', 404)
  const root = await repository(cwd)
  check(root, '当前工作目录不是 Git 仓库，无法提交。', 409)
  const location = { threadId: body.threadId, agentEpoch: body.agentEpoch, dirId: body.dirId }
  const before = await status(db, location)
  check(before.hasChanges, '当前没有未提交的变更。', 409)
  if (body.paths?.length) await runGit(cwd, ['add', '--', ...body.paths], { timeout: 30_000 })
  else if (!before.hasStagedChanges) await runGit(cwd, ['add', '--all'], { timeout: 30_000 })
  check(await hasStaged(cwd), '请先暂存要提交的文件。', 409)
  try {
    await runGit(cwd, ['commit', '-m', body.message], { timeout: 60_000 })
  } catch (error) {
    throw error
  }
  const sha = (await runGit(cwd, ['rev-parse', '--short', 'HEAD'])).trim()
  return { ok: true, sha, message: body.message, ...await status(db, location) }
}

export async function push(db, data) {
  const body = parse(pushBody, data)
  const { cwd } = await workspace(db, body)
  const root = await repository(cwd)
  check(root, '当前工作目录不是 Git 仓库，无法 Push。', 409)
  const branch = body.branch || (await runGit(cwd, ['branch', '--show-current'])).trim()
  check(branch, '当前处于 detached HEAD，无法 Push。', 409)
  const remote = await remoteInfo(cwd, body.remote)
  check(remote.url, `没有配置 ${body.remote} 远端。`, 409)
  const result = await runCommand('git', ['push', '--set-upstream', body.remote, branch], cwd, { timeout: 120_000 })
  return { ok: true, remote: body.remote, branch, output: commandOutput(result), ...await status(db, { threadId: body.threadId, agentEpoch: body.agentEpoch, dirId: body.dirId }) }
}

export async function createPr(db, data) {
  const body = parse(prBody, data)
  const { cwd } = await workspace(db, body)
  const root = await repository(cwd)
  check(root, '当前工作目录不是 Git 仓库，无法创建 PR。', 409)
  const gh = process.env.GH_BIN || 'gh'
  check(await ghAvailable(), '未找到 GitHub CLI（gh），请先安装并登录后再创建 PR。', 409)
  const branch = body.branch || (await runGit(cwd, ['branch', '--show-current'])).trim()
  check(branch, '当前处于 detached HEAD，无法创建 PR。', 409)
  const remote = await remoteInfo(cwd, body.remote)
  check(remote.url, `没有配置 ${body.remote} 远端。`, 409)
  await runCommand('git', ['push', '--set-upstream', body.remote, branch], cwd, { timeout: 120_000 })
  const base = body.base || await defaultBranch(cwd, body.remote, branch) || 'main'
  const args = ['pr', 'create', '--title', body.title, '--body', body.body, '--base', base, '--head', branch]
  const result = await runCommand(gh, args, cwd, { timeout: 120_000, maxBuffer: 512 * 1024 })
  const output = commandOutput(result)
  const url = output.split(/\s+/).find(value => /^https?:\/\//.test(value)) || ''
  return { ok: true, remote: body.remote, branch, base, title: body.title, url, output, ...await status(db, { threadId: body.threadId, agentEpoch: body.agentEpoch, dirId: body.dirId }) }
}

export async function open(db, data) {
  const body = parse(located.extend({ target: gitTarget }), data)
  const { cwd } = await workspace(db, body)
  check(cwd, '当前对话没有可用的工作目录。', 404)
  const macApps = {
    terminal: 'Terminal', vscode: 'Visual Studio Code', cursor: 'Cursor', zed: 'Zed',
    ghostty: 'Ghostty', iterm: 'iTerm', warp: 'Warp',
  }
  const args = body.target === 'finder' ? ['-R', cwd] : ['-a', macApps[body.target], cwd]
  const command = process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open'
  const commandArgs = process.platform === 'darwin' ? args : [cwd]
  try {
    await execFile(command, commandArgs, { timeout: 10_000, maxBuffer: 128 * 1024 })
  } catch (error) {
    const detail = String(error.stderr || error.stdout || error.message || '')
    const failure = new Error(detail.trim() || '无法打开工作目录。')
    failure.status = 409
    throw failure
  }
  return { ok: true, target: body.target, cwd }
}
