import { modelOutputError } from './proposal-validation.mjs'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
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

export const dshMessages = {
  missing: '找不到 DeepSeek Harness CLI（dsh），请检查安装路径。',
  login: 'DeepSeek Harness 尚未配置可用账号或 API Key，请在 DeepSeek Harness 客户端完成登录或配置模型凭据。',
  timeout: 'DeepSeek Harness 响应超时，请稍后重试。',
  quota: 'DeepSeek Harness 账户余额不足或请求过于频繁，请检查额度或切换已配置的其他模型。',
  offline: '无法连接 DeepSeek Harness 模型服务，请检查网络。',
  catalog: '无法读取本机 DeepSeek Harness 模型列表，请检查配置和 CLI 版本。',
  selection: '模型或推理强度不可用，请刷新模型列表后重新选择。',
  session: '当前对话的 DeepSeek Harness 会话已失效，请重置会话或新建对话。',
  attachment: '无法处理附件，请检查文件名、图片格式和数量，图片最多 8 张。',
  invalid: 'DeepSeek Harness 返回的数据不符合提案格式，请重试或手动操作。',
  failed: 'DeepSeek Harness 调用失败，请检查本机 CLI 版本和配置。',
}

export function classifyDsh(error, diagnostic = '') {
  if (error?.code === 'ENOENT') return 'missing'
  if (error?.killed || error?.code === 'ETIMEDOUT' || /timed?\s*out|deadline/i.test(diagnostic)) return 'timeout'
  if (
    /ACCOUNT_QUOTA|insufficient\s*balance|no credits remaining|quota|usage.limit|rate.limit|too many requests|402\b|429\b/i.test(
      diagnostic,
    )
  )
    return 'quota'
  if (
    /MISSING_CREDENTIAL|no API key|not logged in|sign in|unauthorized|authentication|401\b|unauthenticated/i.test(
      diagnostic,
    )
  )
    return 'login'
  if (/invalid image|image.*(decode|invalid|not supported)|failed to (load|read|decode) image/i.test(diagnostic))
    return 'attachment'
  if (/unknown session|session.*not found|invalid session/i.test(diagnostic)) return 'session'
  if (
    /reasoning[ ._-]effort|model.*(unsupported|not supported|not available|does not exist|not[ _]found)|invalid model|unknown model|unknown provider/i.test(
      diagnostic,
    )
  )
    return 'selection'
  if (/network|connection|ECONNREFUSED|ENOTFOUND|dns|offline|socket hang up/i.test(diagnostic)) return 'offline'
  return 'failed'
}

const dshHome = () => process.env.DSH_HOME || join(homedir(), '.dsh')

function dshEnv() {
  return isolatedEnv({
    home: process.env.HOME || homedir(),
    extra: {
      DSH_HOME: dshHome(),
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    },
  })
}

function invokeDsh(cwd, args, input = '', timeout = 15_000, createError, signal) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = execFile(
      process.env.DSH_BIN || 'dsh',
      args,
      {
        cwd,
        env: dshEnv(),
        timeout,
        signal,
        killSignal: 'SIGKILL',
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          // dsh --json writes structured final error events to stdout even on exit code 1.
          const combined = stderr + '\n' + stdout
          return rejectPromise(createError(classifyDsh(error, combined)))
        }
        resolvePromise(stdout)
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

function splitTopLevelBlocks(yamlText) {
  const blocks = []
  let current = null
  for (const line of String(yamlText || '').split(/\r?\n/)) {
    if (/^- id:\s*/.test(line)) {
      if (current) blocks.push(current)
      current = { id: line.replace(/^- id:\s*/, '').trim().replace(/^['"]|['"]$/g, ''), lines: [line] }
    } else if (current) {
      current.lines.push(line)
    }
  }
  if (current) blocks.push(current)
  return blocks
}

export function parseDshProfileConfig(yamlText) {
  const blocks = splitTopLevelBlocks(yamlText)
  const defaultBlock = blocks.find((b) => b.id === 'agent-default-model') || null
  const piAiBlock = blocks.find((b) => b.id === 'llm-pi-ai') || null

  let defaultModel = null
  if (defaultBlock) {
    const text = defaultBlock.lines.join('\n')
    const p = /^\s+provider:\s*['"]?([^'"\s#]+)['"]?/m.exec(text)?.[1]
    const m = /^\s+model:\s*['"]?([^'"\s#]+)['"]?/m.exec(text)?.[1]
    if (p && m) defaultModel = `${p}/${m}`
  }

  const configuredModels = []
  if (piAiBlock) {
    let inProviders = false
    let currentProvider = null
    let inModels = false
    let currentModel = null
    let inEfforts = false

    const flushModel = () => {
      if (currentProvider && currentModel?.id) {
        configuredModels.push({
          provider: currentProvider,
          model: currentModel.id,
          id: `${currentProvider}/${currentModel.id}`,
          label: currentModel.name ? `${currentModel.name} (${currentProvider})` : `${currentModel.id} (${currentProvider})`,
          efforts: sortEfforts(currentModel.efforts),
          defaultEffort: null,
        })
      }
      currentModel = null
      inEfforts = false
    }

    for (const rawLine of piAiBlock.lines) {
      const line = rawLine.replace(/\s+#.*$/, '')
      if (!line.trim()) continue
      const indent = line.length - line.trimStart().length
      const trimmed = line.trim()

      if (trimmed === 'providers:') {
        inProviders = true
        continue
      }
      if (!inProviders) continue

      // Provider key at indent 6 (standard cordis.patch.yml: config=2, providers=4, <provider>=6)
      if (indent === 6 && /^[A-Za-z0-9._-]+:$/.test(trimmed)) {
        flushModel()
        currentProvider = trimmed.slice(0, -1)
        inModels = false
        continue
      }
      if (indent <= 4) {
        flushModel()
        inProviders = false
        continue
      }
      if (!currentProvider) continue

      if (indent === 8 && trimmed === 'models:') {
        inModels = true
        continue
      }
      if (indent === 8 && trimmed !== 'models:') {
        flushModel()
        inModels = false
        continue
      }
      if (!inModels) continue

      if (indent === 10 && trimmed.startsWith('- id:')) {
        flushModel()
        const id = trimmed.slice(5).trim().replace(/^['"]|['"]$/g, '')
        currentModel = { id, name: '', efforts: [] }
        continue
      }
      if (!currentModel) continue

      if (indent === 12 && trimmed.startsWith('name:')) {
        currentModel.name = trimmed.slice(5).trim().replace(/^['"]|['"]$/g, '')
        inEfforts = false
      } else if (indent === 12 && trimmed === 'reasoningEfforts:') {
        inEfforts = true
      } else if (indent === 12) {
        inEfforts = false
      } else if (inEfforts && indent >= 14) {
        const kv = /^([a-z0-9_-]+):\s*['"]?([a-z0-9_-]+)['"]?$/i.exec(trimmed)
        if (kv) {
          const val = kv[2].toLowerCase()
          if (val && val !== 'off') currentModel.efforts.push(val)
        }
      }
    }
    flushModel()
  }

  return {
    defaultModel,
    defaultBlockText: defaultBlock ? defaultBlock.lines.join('\n') : null,
    piAiBlockText: piAiBlock ? piAiBlock.lines.join('\n') : null,
    configuredModels,
  }
}

async function readUserDshProfileConfig() {
  const candidates = ['desktop', 'dsh-tui', 'web', 'headless']
  for (const profile of candidates) {
    try {
      const text = await readFile(join(dshHome(), 'profiles', profile, 'cordis.patch.yml'), 'utf8')
      const parsed = parseDshProfileConfig(text)
      if (parsed.piAiBlockText || parsed.defaultBlockText) return parsed
    } catch {}
  }
  return { defaultModel: null, defaultBlockText: null, piAiBlockText: null, configuredModels: [] }
}

const builtInDeepSeekModels = [
  { id: 'deepseek-account/deepseek-flash', label: 'DeepSeek Flash (Account)', efforts: ['low', 'medium', 'high'], defaultEffort: null },
  { id: 'deepseek-account/deepseek-chat', label: 'DeepSeek Chat (Account)', efforts: ['low', 'medium', 'high'], defaultEffort: null },
  { id: 'deepseek-account/deepseek-reasoner', label: 'DeepSeek Reasoner (Account)', efforts: ['low', 'medium', 'high'], defaultEffort: null },
  { id: 'deepseek-official/deepseek-flash', label: 'DeepSeek Flash (API Key)', efforts: ['low', 'medium', 'high'], defaultEffort: null },
  { id: 'deepseek-official/deepseek-chat', label: 'DeepSeek Chat (API Key)', efforts: ['low', 'medium', 'high'], defaultEffort: null },
  { id: 'deepseek-official/deepseek-reasoner', label: 'DeepSeek Reasoner (API Key)', efforts: ['low', 'medium', 'high'], defaultEffort: null },
]

export async function listDshModels(modelId, effortId, createError) {
  const cwd = await mkdtemp(join(tmpdir(), 'soulstack-dsh-models-'))
  try {
    // Verify the dsh binary is installed and executable
    await invokeDsh(cwd, ['--version'], '', 8_000, createError)
    const profile = await readUserDshProfileConfig()
    const byId = new Map()
    for (const item of [...profile.configuredModels, ...builtInDeepSeekModels]) {
      if (!modelId.safeParse(item.id).success) continue
      if (byId.has(item.id)) continue
      const efforts = sortEfforts((item.efforts || []).filter((e) => effortId.safeParse(e).success))
      byId.set(item.id, { id: item.id, label: item.label || item.id, efforts, defaultEffort: null })
    }
    const list = [...byId.values()]
    if (profile.defaultModel && byId.has(profile.defaultModel)) {
      const idx = list.findIndex((m) => m.id === profile.defaultModel)
      if (idx > 0) {
        const [def] = list.splice(idx, 1)
        list.unshift(def)
      }
    }
    if (!list.length) throw createError('catalog')
    return list
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

function splitProviderAndModel(slug) {
  const slash = slug.indexOf('/')
  if (slash > 0 && slash < slug.length - 1) {
    return { provider: slug.slice(0, slash), model: slug.slice(slash + 1) }
  }
  return { provider: 'deepseek-account', model: slug }
}

function buildDshPatch({ profile, model, effort, allowFs, allowSearch = false }) {
  const lines = [
    '- id: authorization',
    '  disabled: false',
    '- id: deepseek-account',
    '  disabled: false',
    '- id: credentials',
    '  disabled: false',
  ]
  if (profile.piAiBlockText) lines.push(profile.piAiBlockText)

  if (model) {
    const resolved = splitProviderAndModel(model)
    lines.push(
      '- id: agent-default-model',
      '  config:',
      `    provider: ${JSON.stringify(resolved.provider)}`,
      `    model: ${JSON.stringify(resolved.model)}`,
      ...(effort ? [`    reasoningEffort: ${JSON.stringify(effort)}`] : []),
    )
  } else if (profile.defaultBlockText) {
    lines.push(profile.defaultBlockText)
    if (effort) {
      lines.push(`    reasoningEffort: ${JSON.stringify(effort)}`)
    }
  } else {
    lines.push(
      '- id: agent-default-model',
      '  config:',
      '    provider: deepseek-account',
      '    model: deepseek-flash',
      ...(effort ? [`    reasoningEffort: ${JSON.stringify(effort)}`] : []),
    )
  }

  const disabledPlugins = [
    'tool-bash',
    'tool-pwsh',
    'tool-web',
    'tool-jobs',
    ...(allowSearch ? [] : ['tool-fs-search']),
    'tool-skill',
    'tool-todo',
    'tool-goal',
    'orca-agent-hooks',
    ...(allowFs ? [] : ['tool-fs']),
  ]
  for (const id of disabledPlugins) {
    lines.push(`- id: ${id}`, '  disabled: true')
  }
  return lines.join('\n') + '\n'
}

const READ_ONLY_DSH_TOOLS = new Set([
  'read',
  'read_file',
  'fs_read',
  'view_file',
  'list_dir',
  'fs_list',
  'glob',
  'grep',
  'search',
  'find',
  'fs_search',
  'ripgrep',
])

async function isAllowedDshEvent(event, workDir, allowedImagePaths, workspaceDirs = []) {
  if (!event || typeof event !== 'object') return true
  const isTool =
    event.type === 'tool_call' ||
    event.type === 'tool_use' ||
    event.type === 'tool_start' ||
    Boolean(event.toolName || event.tool_name)
  if (!isTool) return true
  const name = String(event.toolName || event.tool_name || event.name || '').toLowerCase()
  const allowed = workspaceDirs.length ? READ_ONLY_DSH_TOOLS : new Set(['read', 'read_file', 'fs_read', 'view_file'])
  if (!allowed.has(name)) return false
  const args = event.arguments || event.args || event.input || {}
  const rawPath = args.path || args.file_path || args.filePath || args.Path || args.directory || ''
  return isAllowedWorkspacePath(rawPath, workDir, allowedImagePaths, workspaceDirs)
}

export async function runDsh(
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
  const timeout = timeoutFor(effort, 'DSH_TIMEOUT_MS', dirs.length && effort === 'low' ? 90_000 : null)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-dsh-')))
  const workDir = join(root, 'work')
  try {
    await mkdir(workDir, { mode: 0o700 })
    const { imageNames, allowedImagePaths } = await stageImages(workDir, images)
    const profile = await readUserDshProfileConfig()
    const patchPath = join(root, 'patch.yml')
    await writeFile(
      patchPath,
      buildDshPatch({ profile, model, effort, allowFs: images.length > 0 || dirs.length > 0, allowSearch: dirs.length > 0 }),
      { mode: 0o600 },
    )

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
      '--profile',
      'headless',
      '--patch',
      patchPath,
      '--json',
      '--permission-mode',
      'read-only',
      '--approval-policy',
      'ask',
      ...(sessionId ? ['--session-id', sessionId] : []),
      '-',
    ]

    const raw = await invokeDsh(execCwd, args, content, timeout, createError, signal)

    let events
    try {
      events = raw
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line))
    } catch {
      throw createError('invalid')
    }

    for (const event of events) {
      if (!(await isAllowedDshEvent(event, execCwd, allowedImagePaths, dirs))) throw createError('invalid')
    }

    const finalEvent = events.filter((e) => e.type === 'final').at(-1)
    if (!finalEvent) throw createError('invalid')
    if (finalEvent.reason?.kind === 'error') {
      const errMsg = [finalEvent.reason.error?.code, finalEvent.reason.error?.message].filter(Boolean).join(': ')
      const reason = classifyDsh(null, errMsg)
      throw createError(reason === 'failed' ? 'invalid' : reason)
    }

    const returnedSessionId =
      (typeof finalEvent.sessionId === 'string' && finalEvent.sessionId) ||
      events.find((e) => e.type === 'session' && typeof e.sessionId === 'string')?.sessionId ||
      sessionId ||
      null

    const text =
      typeof finalEvent.text === 'string' && finalEvent.text.trim()
        ? finalEvent.text
        : events
            .filter((e) => e.type === 'assistant_message' || e.type === 'text')
            .map((e) => e.text || e.content || '')
            .join('')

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
