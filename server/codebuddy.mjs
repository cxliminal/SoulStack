import { modelOutputError } from './proposal-validation.mjs'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildStructuredPrompt,
  extractStructuredJson,
  isAllowedWorkspacePath,
  isolatedEnv,
  normalizeWorkspaceDirs,
  sortEfforts,
  stageImages,
  timeoutFor,
  validateSessionId,
} from './cli-common.mjs'

export const codebuddyMessages = {
  missing: '找不到 CodeBuddy CLI（codebuddy），请检查安装路径。',
  login: 'CodeBuddy CLI 未登录，请先在本机终端运行 codebuddy 完成登录。',
  timeout: 'CodeBuddy CLI 响应超时，请稍后重试。',
  quota: 'CodeBuddy 用量已达上限或请求过于频繁，请稍后重试。',
  offline: '无法连接 CodeBuddy 在线服务，请检查网络。',
  catalog: '无法读取本机 CodeBuddy 模型列表，请检查安装和 CLI 版本。',
  selection: '模型或推理强度不可用，请刷新模型列表后重新选择。',
  session: '当前对话的 CodeBuddy 会话已失效，请重置会话或新建对话。',
  attachment: '无法处理附件，请检查文件名、图片格式和数量，图片最多 8 张。',
  invalid: 'CodeBuddy 返回的数据不符合提案格式，请重试或手动操作。',
  failed: 'CodeBuddy CLI 调用失败，请检查本机 CLI 版本和配置。',
}

export function classifyCodebuddy(error, diagnostic = '') {
  if (error?.code === 'ENOENT') return 'missing'
  if (error?.killed || error?.code === 'ETIMEDOUT' || /timed?\s*out|deadline/i.test(diagnostic)) return 'timeout'
  if (/not logged in|sign in|unauthorized|authentication|please log in|401\b|unauthenticated|未登录/i.test(diagnostic))
    return 'login'
  if (/quota|usage.limit|rate.limit|too many requests|429\b|credit.*exhausted/i.test(diagnostic)) return 'quota'
  if (/invalid image|image.*(decode|invalid|not supported)|failed to (load|read|decode) image/i.test(diagnostic))
    return 'attachment'
  if (/session.*not found|invalid session|no conversation found|resume.*not found/i.test(diagnostic)) return 'session'
  if (
    /reasoning[ ._-]effort|model.*(unsupported|not supported|not available|does not exist|not[ _]found)|invalid model|unknown model|unsupported model/i.test(
      diagnostic,
    )
  )
    return 'selection'
  if (/network|connection|ECONNREFUSED|ENOTFOUND|dns|offline|error sending request/i.test(diagnostic)) return 'offline'
  return 'failed'
}

function codebuddyEnv() {
  return isolatedEnv({
    home: process.env.CODEBUDDY_HOME || process.env.HOME || homedir(),
  })
}

function invokeCodebuddy(cwd, args, input = '', timeout = 15_000, createError, signal) {
  return new Promise((resolvePromise, rejectPromise) => {
    const configured = Number(process.env.CODEBUDDY_TIMEOUT_MS)
    if (Number.isSafeInteger(configured) && configured > 0 && configured <= 2_147_483_647) {
      timeout = args.includes('--help') ? Math.min(configured, timeout) : configured
    }
    const child = execFile(
      process.env.CODEBUDDY_BIN || 'codebuddy',
      args,
      {
        cwd,
        env: codebuddyEnv(),
        timeout,
        signal,
        killSignal: 'SIGKILL',
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) return rejectPromise(createError(classifyCodebuddy(error, stderr + '\n' + stdout)))
        resolvePromise(stdout)
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

function formatCodebuddyModelLabel(id) {
  return id
    .replace(/^hy4std$/i, 'Hunyuan 4 Std')
    .replace(/^hy4flash-free$/i, 'Hunyuan 4 Flash (Free)')
    .replace(/^hy4flash$/i, 'Hunyuan 4 Flash')
    .replace(/^deepseek-/i, 'DeepSeek-')
    .replace(/^minimax-/i, 'MiniMax-')
    .replace(/^kimi-/i, 'Kimi-')
    .replace(/^glm-/i, 'GLM-')
    .replace(/^mimo-/i, 'MiMo-')
    .replace(/^step-/i, 'Step-')
    .replace(/^space-bunny$/i, 'Space Bunny')
    .replace(/-([a-z])/g, (s) => s.toUpperCase())
}

export function parseCodebuddyHelpCatalog(raw, modelId, effortId, createError) {
  const text = String(raw || '')
  const modelMatch = /--model\s+<[^>]+>[\s\S]*?Currently supported:\s*\(([^)]+)\)/i.exec(text)
  if (!modelMatch) throw createError('catalog')

  const effortMatch = /--effort\s+<[^>]+>[^\n]*\(([^)]+)\)/i.exec(text)
  const rawEfforts = effortMatch
    ? effortMatch[1]
        .split(/[,\s]+/)
        .map((s) => s.trim().toLowerCase())
        .filter((e) => effortId.safeParse(e).success)
    : []
  const efforts = sortEfforts(rawEfforts)

  const seen = new Set()
  const models = []
  for (const token of modelMatch[1].split(',')) {
    const id = token.trim()
    if (!id || seen.has(id) || !modelId.safeParse(id).success) continue
    seen.add(id)
    models.push({ id, label: formatCodebuddyModelLabel(id), efforts, defaultEffort: null })
  }
  if (!models.length) throw createError('catalog')
  return models
}

export async function listCodebuddyModels(modelId, effortId, createError) {
  const cwd = await mkdtemp(join(tmpdir(), 'soulstack-codebuddy-models-'))
  try {
    const raw = await invokeCodebuddy(cwd, ['--help'], '', 10_000, createError)
    return parseCodebuddyHelpCatalog(raw, modelId, effortId, createError)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

const READ_ONLY_CODEBUDDY_TOOLS = new Set(['read', 'read_file', 'view_file', 'glob', 'grep', 'ls', 'list_dir'])

async function isAllowedCodebuddyCall(toolObj, workDir, allowedImagePaths, workspaceDirs) {
  const name = String(toolObj.name || toolObj.tool_name || '').toLowerCase()
  const allowed = workspaceDirs.length ? READ_ONLY_CODEBUDDY_TOOLS : new Set(['read', 'read_file', 'view_file'])
  if (!allowed.has(name)) return false
  const input = toolObj.input || toolObj.arguments || {}
  const rawPath = input.file_path || input.path || input.filePath || input.Path || input.directory || ''
  return isAllowedWorkspacePath(rawPath, workDir, allowedImagePaths, workspaceDirs)
}

async function verifyCodebuddyEvents(events, workDir, allowedImagePaths, workspaceDirs = []) {
  for (const item of events) {
    if (!item || typeof item !== 'object') continue
    const blocks = Array.isArray(item.content) ? item.content : []
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue
      if (['tool_use', 'function_call', 'tool_call'].includes(block.type)) {
        if (!(await isAllowedCodebuddyCall(block, workDir, allowedImagePaths, workspaceDirs))) return false
      }
    }
    if (['tool_use', 'function_call', 'tool_call'].includes(item.type)) {
      if (!(await isAllowedCodebuddyCall(item, workDir, allowedImagePaths, workspaceDirs))) return false
    }
  }
  return true
}

export async function runCodebuddy(
  schema,
  prompt,
  data,
  { model, effort },
  images,
  createError,
  { sessionId = null, workspaceDirs = [], signal } = {},
) {
  validateSessionId(sessionId, createError)
  const dirs = await normalizeWorkspaceDirs(workspaceDirs)
  const timeout = timeoutFor(effort, 'CODEBUDDY_TIMEOUT_MS', dirs.length && effort === 'low' ? 90_000 : null)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-codebuddy-')))
  const workDir = join(root, 'work')
  try {
    await mkdir(workDir, { mode: 0o700 })
    const { imageNames, allowedImagePaths } = await stageImages(workDir, images)

    const content = buildStructuredPrompt({
      schema,
      prompt,
      data,
      sessionId,
      imageNames,
      workspaceDirs: dirs,
      readToolName: 'Read',
    })

    const execCwd = !images.length && dirs.length ? dirs[0].path : workDir
    const args = [
      '-p',
      '--output-format',
      'json',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--setting-sources',
      '',
      ...dirs.flatMap((dir) => ['--add-dir', dir.path]),
      '--tools',
      dirs.length ? 'Read,Glob,Grep' : images.length ? 'Read' : '',
      '--max-turns',
      String(dirs.length ? 12 : images.length ? 4 : 1),
      ...(sessionId ? ['--resume', sessionId] : []),
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
    ]

    const raw = await invokeCodebuddy(execCwd, args, content, timeout, createError, signal)
    let parsed
    try {
      parsed = JSON.parse(raw.trim())
    } catch {
      throw createError('invalid')
    }

    const events = Array.isArray(parsed) ? parsed : [parsed]
    if (!(await verifyCodebuddyEvents(events, execCwd, allowedImagePaths, dirs))) throw createError('invalid')

    const terminal = events.filter((e) => e?.type === 'result').at(-1)
    if (!terminal) throw createError('invalid')
    if (terminal.is_error || terminal.subtype === 'error') {
      const diag = typeof terminal.result === 'string' ? terminal.result : JSON.stringify(terminal.error || '')
      const reason = classifyCodebuddy(null, diag)
      throw createError(reason === 'failed' ? 'invalid' : reason)
    }

    const returnedSessionId =
      (typeof terminal.session_id === 'string' && terminal.session_id) ||
      events.find((e) => typeof e?.sessionId === 'string')?.sessionId ||
      sessionId ||
      null

    let text = typeof terminal.result === 'string' ? terminal.result : ''
    if (!text.trim()) {
      const lastAssistant = events.filter((e) => e?.type === 'message' && e?.role === 'assistant').at(-1)
      if (Array.isArray(lastAssistant?.content)) {
        text = lastAssistant.content.map((b) => b?.text || '').join('\n')
      }
    }

    const payload = extractStructuredJson(text)
    try {
      return { data: schema.parse(payload), sessionId: returnedSessionId }
    } catch (cause) {
      throw modelOutputError(schema, createError('invalid'), cause)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
