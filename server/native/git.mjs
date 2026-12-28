import { execFile as execFileCallback } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { z } from 'zod'
import { check } from '../db.mjs'
import { located, parse, workspace } from './workspace.mjs'

const execFile = promisify(execFileCallback)
const gitTarget = z.enum(['finder', 'terminal', 'vscode', 'cursor', 'zed', 'ghostty', 'iterm', 'warp'])
// A space is part of the filename. Never trim the user's selection.
const pathSchema = z.string().min(1).max(3000).refine(
  value => !value.includes('\0') && !value.split('/').some(part => !part || part === '.' || part === '..'),
  '文件路径无效。',
)
const pathsSchema = z.array(pathSchema).max(500)
const review = located.extend({ expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional() })
const commitBody = review.extend({
  message: z.string().trim().min(1).max(200),
  paths: pathsSchema.min(1).optional(),
  expectedStaged: pathsSchema.optional(),
  expectedBranch: z.string().min(1).max(1024).optional(),
})
const mutationBody = review.extend({ paths: pathsSchema.min(1) })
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
    const root = (await runGit(cwd, ['rev-parse', '--show-toplevel'], { timeout: 5000 })).replace(/\n$/, '')
    return root || null
  } catch {
    return null
  }
}

// Porcelain v2 gives us the current commit and the staged object IDs in
// the same call. Never hash file contents or include unstaged edits in the
// index revision: a partially staged file must keep its separate worktree.
async function readChanges(root, untracked = 'all') {
  const raw = await runGit(root, [
    '--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--no-ahead-behind',
    '-z', '--untracked-files=' + untracked,
  ], { maxBuffer: 8 * 1024 * 1024 })
  const entries = raw.split('\0')
  const files = []
  const revision = createHash('sha256')
  let branch, head
  for (let i = 0; i < entries.length; i++) {
    const line = entries[i]
    if (!line) continue
    if (line.startsWith('# ')) {
      if (line.startsWith('# branch.head ')) branch = line.slice('# branch.head '.length)
      if (line.startsWith('# branch.oid ')) head = line.slice('# branch.oid '.length)
      continue
    }
    const kind = line[0]
    if (kind === '?') {
      files.push({
        path: line.slice(2),
        previousPath: null,
        index: '?',
        worktree: '?',
        staged: false,
        untracked: true,
        status: '??',
      })
      continue
    }
    // Ordinary, renamed/copied and conflicted records have 8, 9 and 10
    // fields before the path. Rejoin only that suffix to preserve spaces.
    const fields = line.split(' ')
    const offset = { 1: 8, 2: 9, u: 10 }[kind]
    check(offset && fields.length > offset, '无法识别 Git 状态，请刷新后重试。', 409)
    const path = fields.slice(offset).join(' ')
    const previousPath = kind === '2' ? entries[++i] : null
    const status = fields[1].replaceAll('.', ' ')
    const [index, worktree] = status
    const conflicted = kind === 'u'
    const staged = !conflicted && index !== ' '
    if (staged || conflicted) {
      // Index mode and object ID, or the three sides of an unresolved merge.
      const version = conflicted ? fields.slice(3, 10) : [fields[4], fields[7]]
      revision.update(JSON.stringify([index, path, previousPath, version]))
    }
    files.push({ path, previousPath, index, worktree, staged, conflicted, untracked: false, status })
  }
  check(branch && head, '无法读取当前 Git 分支，请刷新后重试。', 409)
  const commitRevision = revision.update(JSON.stringify([head, branch])).digest('hex')
  return {
    files,
    branch: branch === '(detached)' ? '' : branch,
    head,
    commitRevision,
    hasConflicts: files.some(file => file.conflicted),
  }
}

function parseNumstat(raw) {
  const stats = new Map()
  const entries = raw.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const parts = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(entries[i])
    if (!parts) continue
    const [, added, removed, filename] = parts
    if (!filename) i += 2
    const path = filename || entries[i]
    if (path && added !== '-' && removed !== '-') stats.set(path, { added: Number(added), removed: Number(removed) })
  }
  return stats
}

function commandOutput(result) {
  return [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
}

function checkRevision(current, expected) {
  if (expected !== undefined)
    check(expected === current.commitRevision, '暂存内容或最新提交已变化，请核对后重试。', 409)
}

function checkConflicts(current) {
  check(!current.hasConflicts, '仓库中有冲突，请解决后重新暂存。', 409)
}

function stagedPaths(files) {
  const paths = new Set()
  for (const file of files) {
    if (!file.staged) continue
    paths.add(file.path)
    if (file.index === 'R') paths.add(file.previousPath)
  }
  return paths
}

async function checkStaged(before, paths) {
  // Git clients share the index. Recheck after git add and count both
  // sides of a rename, including any paths outside a mounted directory.
  const current = await readChanges(before.root, 'no')
  checkConflicts(current)
  const allowed = stagedPaths(before.files)
  for (const path of paths) allowed.add(path)
  const staged = stagedPaths(current.files)
  check(staged.size, '请先暂存要提交的文件。', 409)
  check(staged.size === allowed.size && [...staged].every(path => allowed.has(path)),
    '暂存文件已变化，请核对后再提交。', 409)
  check(before.head === current.head && before.branch === (current.branch || 'HEAD'),
    '分支或最新提交已变化，请核对后再提交。', 409)
  if (!paths.length) checkRevision(current, before.commitRevision)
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

async function withStatus(cwd, root) {
  const [changes, rawStats, rawStagedStats, remote, gh, rawPrefix] = await Promise.all([
    readChanges(root),
    runGit(root, ['diff', 'HEAD', '--numstat', '-z']).catch(() => ''),
    runGit(root, ['diff', '--cached', '--numstat', '-z']).catch(() => ''),
    remoteInfo(cwd),
    ghAvailable(),
    cwd === root ? '' : runGit(cwd, ['rev-parse', '--show-prefix']),
  ])
  // Porcelain paths are relative to the repository, even for a mounted
  // subdirectory. Keep those exact names for the UI and every pathspec.
  const prefix = rawPrefix.replace(/\n$/, '')
  check(cwd === root || prefix.endsWith('/'), '工作目录已变化，请重新核对。', 409)
  const { files: entries, branch, head, commitRevision } = changes
  const inWorkspace = file => file.path.startsWith(prefix) && (!file.previousPath || file.previousPath.startsWith(prefix))
  const stats = parseNumstat(rawStats)
  const stagedStats = parseNumstat(rawStagedStats)
  const files = entries.filter(inWorkspace).map(file => ({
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
    head,
    commitRevision,
    hasConflicts: changes.hasConflicts,
    defaultBranch: baseBranch || 'main',
    remote: remote.remote,
    remoteUrl: remote.url,
    ghAvailable: gh,
    canPush: !!remote.url && branch.trim() !== '',
    canCreatePr: !!remote.url && branch.trim() !== '' && gh,
    files,
    hasStagedOutside: entries.some(file => file.staged && !inWorkspace(file)),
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
  return withStatus(cwd, root)
}

async function mutateStage(db, data, mode) {
  const body = parse(mutationBody, data)
  const { cwd } = await workspace(db, body)
  const root = await repository(cwd)
  check(root, '当前工作目录不是 Git 仓库。', 409)
  const { paths, expectedRevision, ...location } = body
  const current = await withStatus(cwd, root)
  checkRevision(current, expectedRevision)
  const files = new Map(current.files.map(file => [file.path, file]))
  check(paths.every(path => files.has(path)), '文件列表已变化，请刷新后重试。', 409)
  const args = mode === 'stage'
    ? ['add', '--', ...paths]
    // Path-limited reset changes the index only, including before the
    // first commit when restore --staged cannot resolve HEAD.
    : ['reset', '--quiet', '--', ...paths.flatMap(path => {
        const file = files.get(path)
        return file.index === 'R' && file.previousPath ? [path, file.previousPath] : [path]
      })]
  await runGit(root, ['--literal-pathspecs', ...args], { timeout: 30_000 })
  return status(db, location)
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
  const before = await withStatus(cwd, root)
  checkConflicts(before)
  check(!before.hasStagedOutside, '工作目录外有已暂存的变更，请先在仓库中核对。', 409)
  check(before.hasChanges, '当前没有未提交的变更。', 409)
  if (body.expectedBranch !== undefined)
    check(before.branch === body.expectedBranch, '当前分支已变化，请核对后再提交。', 409)
  if (body.expectedStaged) {
    const expected = new Set(body.expectedStaged)
    check(before.stagedFiles.length === expected.size && before.stagedFiles.every(path => expected.has(path)),
      '暂存文件已变化，请核对后再提交。', 409)
    check(before.hasStagedChanges || body.paths?.length, '请选择至少一个文件。')
  }
  checkRevision(before, body.expectedRevision)
  if (body.paths) {
    const available = new Set(before.files.map(file => file.path))
    check(body.paths.every(path => available.has(path)), '文件列表已变化，请核对后再提交。', 409)
    await runGit(root, ['--literal-pathspecs', 'add', '--', ...body.paths], { timeout: 30_000 })
  } else if (!before.hasStagedChanges) {
    // Preserve the original message-only API. The review dialog always
    // includes expectedStaged, even when the user has cleared the index.
    await runGit(cwd, ['add', '--all', '--', '.'], { timeout: 30_000 })
  }
  await checkStaged(before, body.paths || (before.hasStagedChanges ? [] : before.files.map(file => file.path)))
  await runGit(cwd, ['commit', '-m', body.message], { timeout: 60_000 })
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
