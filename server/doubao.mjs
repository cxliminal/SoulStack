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

export const doubaoMessages = {
  missing: '找不到豆包 CLI（doubao），请检查安装路径。',
  login: '豆包 CLI 未登录或会话已失效，请先在本机终端运行 doubao login 完成登录。',
  timeout: '豆包 CLI 响应超时，请稍后重试。',
  quota: '豆包用量已达上限或请求过于频繁，请稍后重试。',
  offline: '无法连接豆包在线服务，请检查网络。',
  catalog: '无法读取本机豆包模型列表，请检查登录状态和 CLI 版本。',
  selection: '模型或推理强度不可用，请刷新模型列表后重新选择。',
  session: '当前对话的豆包会话已失效，请重置会话或新建对话。',
  attachment: '无法处理附件，请检查文件名、图片格式和数量，图片最多 8 张。',
  invalid: '豆包返回的数据不符合提案格式，请重试或手动操作。',
  failed: '豆包 CLI 调用失败，请检查本机 CLI 版本和配置。',
}

export function classifyDoubao(error, diagnostic = '') {
  if (error?.code === 'ENOENT') return 'missing'
  if (error?.killed || error?.code === 'ETIMEDOUT' || /timed?\s*out|deadline/i.test(diagnostic)) return 'timeout'
  if (
    /doubao login|auth_unavailable|not logged in|unauthorized|authentication|please log in|401\b|未登录|登录已过期/i.test(
      diagnostic,
    )
  )
    return 'login'
  if (/quota|usage.limit|rate.limit|too many requests|429\b|额度|频率限制/i.test(diagnostic)) return 'quota'
  if (/invalid image|image.*(decode|invalid|not supported)|failed to (load|read|decode) image/i.test(diagnostic))
    return 'attachment'
  if (/session.*not found|会话不存在|未找到会话|invalid session/i.test(diagnostic)) return 'session'
  if (
    /reasoning[ ._-]effort|model.*(unsupported|not supported|not available|does not exist|not[ _]found)|invalid model|unknown model|不支持的推理强度|未找到模型/i.test(
      diagnostic,
    )
  )
    return 'selection'
  if (/network|connection|ECONNREFUSED|ENOTFOUND|dns|offline|无法连接/i.test(diagnostic)) return 'offline'
  return 'failed'
}

function doubaoEnv() {
  return isolatedEnv({
    home: process.env.DOUBAO_HOME || process.env.HOME || homedir(),
    extra: {
      CI: '1',
    },
  })
}

function invokeDoubao(cwd, args, input = '', timeout = 15_000, createError, signal) {
  return new Promise((resolvePromise, rejectPromise) => {
    const configured = Number(process.env.DOUBAO_TIMEOUT_MS)
    if (Number.isSafeInteger(configured) && configured > 0 && configured <= 2_147_483_647) {
      timeout = args[0] === 'model' ? Math.min(configured, timeout) : configured
    }
    const child = execFile(
      process.env.DOUBAO_BIN || 'doubao',
      args,
      {
        cwd,
        env: doubaoEnv(),
        timeout,
        signal,
        killSignal: 'SIGKILL',
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) return rejectPromise(createError(classifyDoubao(error, stderr + '\n' + stdout)))
        resolvePromise(stdout)
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

function findResultObject(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return null
  try {
    const parsed = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object') return parsed
  } catch {}
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim())
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (!line.startsWith('{')) continue
    try {
      const obj = JSON.parse(line)
      if (obj?.type === 'result') return obj
    } catch {}
  }
  return null
}

export function parseDoubaoCatalog(raw, modelId, effortId, createError) {
  const envelope = findResultObject(raw)
  const list = envelope?.result?.models
  if (!envelope || envelope.is_error || !Array.isArray(list)) throw createError('catalog')
  const byId = new Map()
  for (const item of list) {
    const id = String(item?.id ?? '').trim()
    if (!id || !modelId.safeParse(id).success) continue
    const label = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id
    const efforts = sortEfforts(
      (Array.isArray(item.efforts) ? item.efforts : []).filter((e) => effortId.safeParse(e).success),
    )
    const defaultEffort = efforts.includes(item.default_effort) ? item.default_effort : null
    byId.set(id, { id, label, efforts, defaultEffort })
  }
  const models = [...byId.values()]
  if (!models.length) throw createError('catalog')
  return models
}

export async function listDoubaoModels(modelId, effortId, createError) {
  const cwd = await mkdtemp(join(tmpdir(), 'soulstack-doubao-models-'))
  try {
    const raw = await invokeDoubao(cwd, ['model', 'list', '--json'], '', 20_000, createError)
    return parseDoubaoCatalog(raw, modelId, effortId, createError)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

const READ_ONLY_DOUBAO_TOOLS = new Set([
  'read',
  'read_file',
  'view_file',
  'view_image',
  'list_dir',
  'glob',
  'grep',
  'search',
  'find',
  'ls',
])

async function allowedDoubaoToolCall(call, workDir, allowedImagePaths, workspaceDirs = []) {
  const name = String(call?.name || call?.tool || call?.tool_name || '').toLowerCase()
  const allowed = workspaceDirs.length
    ? READ_ONLY_DOUBAO_TOOLS
    : new Set(['read', 'read_file', 'view_file', 'view_image'])
  if (!allowed.has(name)) return false
  const params = call?.arguments || call?.args || call?.input || {}
  const rawPath = params.path || params.file_path || params.filePath || params.Path || params.directory || ''
  return isAllowedWorkspacePath(rawPath, workDir, allowedImagePaths, workspaceDirs)
}

export async function runDoubao(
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
  const timeout = timeoutFor(effort, 'DOUBAO_TIMEOUT_MS', dirs.length && effort === 'low' ? 90_000 : null)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-doubao-')))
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
      readToolName: 'read_file',
    })

    const execCwd = !images.length && dirs.length ? dirs[0].path : workDir
    const args = [
      '-C',
      execCwd,
      '--output-format',
      'json',
      '--permission-mode',
      'ask_always',
      ...(sessionId ? ['--resume', sessionId] : []),
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
      '-p',
      '-',
    ]

    const raw = await invokeDoubao(execCwd, args, content, timeout, createError, signal)
    const envelope = findResultObject(raw)
    if (!envelope) throw createError('invalid')
    if (envelope.is_error || envelope.subtype === 'error') {
      const diag =
        typeof envelope.error === 'string'
          ? envelope.error
          : JSON.stringify(envelope.error || envelope.result || '')
      const reason = classifyDoubao(null, diag)
      throw createError(reason === 'failed' ? 'invalid' : reason)
    }

    if (Array.isArray(envelope.tool_calls)) {
      for (const call of envelope.tool_calls) {
        if (!(await allowedDoubaoToolCall(call, execCwd, allowedImagePaths, dirs))) throw createError('invalid')
      }
    }

    const returnedSessionId =
      (typeof envelope.session_id === 'string' && envelope.session_id) || sessionId || null
    const text =
      typeof envelope.result === 'string'
        ? envelope.result
        : typeof envelope.result?.content === 'string'
          ? envelope.result.content
          : typeof envelope.result?.text === 'string'
            ? envelope.result.text
            : ''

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
