import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const open = promisify(execFile)
const app = fileURLToPath(new URL('../native/build/Soul Stack.app', import.meta.url))
const unavailable = (detail, deliveryUnknown = false) => ({ status: 'unavailable', detail, deliveryUnknown })
const baseUrl = () => (process.env.SOUL_STACK_URL || 'http://127.0.0.1:4761').replace(/\/+$/, '')

export function appUrl(hash = '') {
  const clean = String(hash || '').replace(/^#/, '')
  return `${baseUrl()}/${clean ? '#' + clean : ''}`
}

function validLocalUrl(raw) {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname)) return null
    return parsed.toString()
  } catch {
    return null
  }
}

async function invoke(input) {
  if (process.platform !== 'darwin') return unavailable('系统通知需要 macOS 13 或更新版本。')
  try {
    await access(join(app, 'Contents/MacOS/Reminders'))
  } catch {
    return unavailable('通知助手尚未安装，请运行 bash native/build.sh。')
  }

  // LaunchServices registers the bundle with Notification Center. Private files keep
  // reminder contents out of process arguments. Each invocation has an isolated reply.
  let dir
  try {
    dir = await mkdtemp(join(tmpdir(), 'soulstack-notify-'))
    const request = join(dir, 'request')
    const result = join(dir, 'result')
    await writeFile(request, JSON.stringify(input), { mode: 0o600 })
    await writeFile(result, '', { mode: 0o600 })
    await open('/usr/bin/open', ['-g', '-n', '-W', '-i', request, '-o', result, app], {
      timeout: input.action === 'request' ? 60_000 : 10_000,
    })
    const output = JSON.parse(await readFile(result, 'utf8'))
    if (
      ['granted', 'denied', 'unknown', 'unavailable'].includes(output.status) &&
      typeof output.detail === 'string'
    )
      return output
    return unavailable('无法识别通知助手返回的结果。', input.action === 'notify')
  } catch (error) {
    if (error.killed && input.action === 'request') {
      return unavailable('等待授权超时。请查看系统通知请求或在系统设置中检查权限。')
    }
    if (input.action === 'notify') return unavailable('未能核实提醒送达，请查看 macOS 通知中心。', true)
    return unavailable('无法读取通知权限，请检查本机图形会话与通知助手。')
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true })
  }
}

async function permission(action) {
  const { status, detail } = await invoke({ action })
  return { status, detail }
}

export const notificationStatus = () => permission('status')
export const requestPermission = () => permission('request')

export async function notify({ title, body, id, url, scenario }) {
  if (
    !(typeof id === 'string' || Number.isSafeInteger(id)) ||
    !String(id).trim() ||
    typeof title !== 'string' ||
    !title.trim() ||
    typeof body !== 'string'
  ) {
    throw new Error('提醒缺少有效的编号、标题或内容。')
  }
  const safeUrl = validLocalUrl(url)
  if (safeUrl === null) throw new Error('提醒跳转地址仅限本机 Soul Stack 页面。')
  const result = await invoke({
    action: 'notify',
    title,
    body,
    id: String(id),
    scenario,
    ...(safeUrl ? { url: safeUrl } : {}),
  })
  if (result.status !== 'granted' || result.delivered !== true) {
    // After invoking the helper, only an explicit permission refusal proves
    // non-delivery. An inconclusive response must never prompt a blind retry.
    const deliveryUnknown = result.deliveryUnknown ?? !['denied', 'unknown'].includes(result.status)
    throw Object.assign(new Error(result.detail), { deliveryUnknown })
  }
  return result
}
