import { spawn } from 'node:child_process'
import { dirname } from 'node:path'
import { rgBinary } from '../workspace-files.mjs'
import { providerInfo } from '../../shared/providers.mjs'

// Never expose a shell, raw transport, process id, login token or arbitrary
// JSON-RPC method to the renderer. All five engines speak line-delimited JSON.
const commands = {
  codex: ['app-server', '--stdio'],
  agy: ['acp'],
  codebuddy: ['--acp'],
  dsh: ['acp'],
  doubao: ['acp', 'serve'],
}
const clientInfo = { name: 'soulstack', title: 'Soul Stack', version: '0.1.0' }
const error = (message, code) => Object.assign(new Error(message), { status: 502, code })
export const stopped = () => error('已停止本轮。已完成的操作不会自动撤销。', 'cancelled')

async function environment() {
  const env = { ...process.env, NO_COLOR: '1' }
  const rg = await rgBinary()
  if (rg && !env.PATH?.split(':').includes(dirname(rg)))
    env.PATH = [env.PATH, dirname(rg)].filter(Boolean).join(':')
  for (const key of Object.keys(env)) {
    if (/^(SOUL_HOME$|SOULSTACK_|SOUL_STACK_|PGHOST|PGPORT|PGDATABASE|PGUSER|PGPASSWORD|CODEX_THREAD_ID|NODE_OPTIONS)/.test(key))
      delete env[key]
  }
  return env
}

// Provider diagnostics can contain prompts, credentials and paths. Match
// common failures locally and only publish the translated category.
export function engineError(provider, reason, method) {
  const name = providerInfo(provider).shortLabel
  const message = String(reason?.message || '')
  if (reason?.code === 'ENOENT') return error('未找到 ' + name + '，请检查本机安装。')
  if (reason?.code === -32000 || /auth required|not logged|401\b|unauthorized|sign in|credential|login|未登录/i.test(message))
    return error('请先在本机登录 ' + name + '，然后重试。')
  if (/quota|rate.limit|usage.limit|429\b|insufficient|余额|额度/i.test(message))
    return error(name + ' 暂无可用额度或请求过于频繁，请稍后重试或更换模型。')
  if (/not support.*image|image.*not support/i.test(message))
    return error('当前模型不能查看图片，请换用支持图片的模型。')
  if (/network|ECONN|fetch failed|connect|offline|ssl|timed out/i.test(message))
    return error(name + ' 连接中断，请检查网络后重试。')
  if (/model|effort|reasoning|configuration option/.test(message) || /set_config|set_model/.test(method || ''))
    return error(name + ' 无法使用当前模型或推理强度，请重新选择。')
  if (/thread\/resume|session\/(?:load|resume)|thread\/fork|thread\/read/.test(method || ''))
    return error(name + ' 无法继续这段历史。请检查账号，或重置上下文后发送。')
  if (method === 'turn/steer') return error('本轮已结束或无法接收补充，请作为新消息发送。')
  if (method === 'review/start') return error('无法开始审查，请检查项目版本库、分支或提交。')
  if (method === 'initialize' || reason?.code === -32601)
    return error(name + ' 当前版本不支持此操作，请检查本机引擎版本。', reason?.code)
  return error(name + ' 未能完成请求，请检查登录、网络和模型设置后重试。', reason?.code)
}

export async function connectEngine({ provider, cwd, signal, onEvent, onRequest }) {
  const env = await environment()
  if (signal?.aborted) throw stopped()
  const bin = env[provider.toUpperCase() + '_BIN'] || provider
  const child = spawn(bin, commands[provider], {
    cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32',
  })
  const name = providerInfo(provider).shortLabel
  const calls = new Map()
  const terminal = Promise.withResolvers()
  let sequence = 0, failure, buffer = '', shutdown
  const send = (payload) => {
    if (failure || child.stdin.destroyed) return false
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n')
    return true
  }
  function fail(reason) {
    if (failure) return
    failure = reason
    for (const call of calls.values()) call.reject(reason)
    calls.clear()
    terminal.resolve(reason)
  }
  function kill(sig) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, sig) }
    catch { try { child.kill(sig) } catch {} }
  }
  function close(reason = stopped()) {
    if (shutdown) return shutdown
    fail(reason)
    signal?.removeEventListener('abort', abort)
    shutdown = new Promise((done) => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return done()
      const term = setTimeout(() => kill('SIGTERM'), 350)
      const force = setTimeout(() => { kill('SIGKILL'); done() }, 1500)
      child.once('exit', () => { clearTimeout(term); clearTimeout(force); done() })
      child.stdin.end()
    })
    return shutdown
  }
  const abort = () => close()
  signal?.addEventListener('abort', abort, { once: true })
  child.stdin.on('error', () => fail(error(name + ' 的连接已关闭。')))
  child.on('error', (e) => fail(engineError(provider, e)))
  child.stderr.resume()
  child.on('close', () => fail(error(name + ' 意外退出，请检查本机登录和版本后重试。')))
  function request(method, params, timeout = 30_000) {
    if (failure) return Promise.reject(failure)
    const id = ++sequence
    const result = Promise.withResolvers()
    const timer = timeout && setTimeout(() => {
      calls.delete(id)
      result.reject(error(name + ' 等待响应超时，请检查本机引擎。'))
    }, timeout)
    calls.set(id, { method, ...result })
    if (!send({ id, method, params })) fail(error(name + ' 连接中断。'))
    return result.promise.finally(() => clearTimeout(timer))
  }
  const notify = (method, params) => send({ method, params })
  function receive(msg) {
    if (!msg || typeof msg !== 'object' || failure) return
    const { id, method, params = {} } = msg
    if (!method) {
      const call = calls.get(id)
      if (!call) return
      calls.delete(id)
      if (msg.error) call.reject(engineError(provider, msg.error, call.method))
      else call.resolve(msg.result ?? {})
    } else if (id != null) {
      const reject = () => send({ id, error: { code: -32601, message: 'Unsupported client request' } })
      Promise.resolve().then(() => onRequest?.(method, params, id))
        .then((result) => result === undefined ? reject() : send({ id, result }), reject)
    } else onEvent?.(method, params)
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (data) => {
    if (failure) return
    buffer += data
    if (buffer.length > 64 * 1024 * 1024) return void close(error('本轮返回的数据过大，请分批处理。'))
    let end
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      if (!line.trimStart().startsWith('{')) continue
      let message
      try { message = JSON.parse(line) } catch { continue }
      try { receive(message) }
      catch { return void close(error('无法读取引擎的回复，请检查版本。')) }
    }
  })
  try {
    const hello = await request('initialize', provider === 'codex'
      ? { clientInfo, capabilities: { experimentalApi: true, requiredHumanApproval: true, requestAttestation: false } }
      : { clientInfo, protocolVersion: 1, clientCapabilities: {} })
    if (provider === 'codex') notify('initialized', {})
    return { request, notify, close, capabilities: hello.agentCapabilities || {}, ended: terminal.promise }
  } catch (e) {
    await close()
    throw e
  }
}
