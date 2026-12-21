import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdtemp, realpath, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { selectionSchema } from './codex.mjs'
import { check, tx } from './db.mjs'
import { assertThreadIdle, getThread } from './threads.mjs'
import { rgBinary } from './workspace-files.mjs'
import { ensureDefaultWorkspaceDirs, resolveThreadWorkspaceDirs } from './workspaces.mjs'

const dims = { cols: z.int().min(20).max(500), rows: z.int().min(5).max(250) }
const startRequest = z.strictObject({
  threadId: z.uuid(),
  agentEpoch: z.uuid(),
  dirId: z.uuid().nullable(),
  selection: selectionSchema,
  acknowledge: z.literal(true),
  ...dims,
})
const key = z.strictObject({ handle: z.uuid() })
const methods = {
  read: key.extend({ after: z.int().min(0) }),
  input: key.extend({ input: z.string().min(1).max(12000) }),
  resize: key.extend(dims),
  close: key,
}

function invocation({ provider, model, effort }) {
  const program = process.env[provider.toUpperCase() + '_BIN'] || provider
  if (provider === 'dsh') return { program, args: ['web', '--no-open', '--host', '127.0.0.1', '--port', '0'] }
  const args = model ? ['--model', model] : []
  if (effort) {
    if (provider === 'codex') args.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort))
    else args.push('--effort', effort)
  }
  return { program, args }
}

async function terminal() {
  // The macOS prebuild in node-pty 1.1.0 can lose the owner's executable
  // bit when unpacked by npm. Never chmod a user or workspace supplied path.
  if (process.platform === 'darwin') {
    const base = dirname(fileURLToPath(import.meta.resolve('node-pty')))
    const helper = join(base, '..', 'prebuilds', 'darwin-' + process.arch, 'spawn-helper')
    const info = await lstat(helper).catch(() => null)
    if (info?.isFile() && info.uid === process.getuid() && !(info.mode & 0o100)) {
      await chmod(helper, (info.mode & 0o777) | 0o100)
    }
  }
  return (await import('node-pty')).default
}

async function nativeEnvironment() {
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
  // launchd does not source the user's interactive shell. Keep the existing
  // PATH first and make the same bundled ripgrep available to native CLIs.
  const rg = await rgBinary()
  if (rg && !env.PATH?.split(':').includes(dirname(rg))) {
    env.PATH = [env.PATH, dirname(rg)].filter(Boolean).join(':')
  }
  for (const name of Object.keys(env)) {
    if (
      /^(SOUL_HOME$|SOULSTACK_|SOUL_STACK_|PGHOST|PGPORT|PGDATABASE|PGUSER|PGPASSWORD|CODEX_THREAD_ID|NODE_OPTIONS)/.test(
        name,
      )
    )
      delete env[name]
  }
  return env
}

export function nativeSessions(pool, settings) {
  const sessions = new Map()
  let shuttingDown = false

  async function start(body) {
    check(startRequest.safeParse(body).success, '请在原生模式中核对 CLI 和工作目录后启动。')
    check(!shuttingDown && sessions.size < 8, '原生会话暂不可用或数量已达上限。', 409)
    const selection = await settings.resolve(body.selection)
    const pty = await terminal().catch(() => null)
    check(pty, '原生终端组件不可用，请检查 node-pty 安装。', 503)
    await ensureDefaultWorkspaceDirs(pool)
    const { threadId, agentEpoch, dirId, cols, rows } = body
    const workspace = await tx(pool, async (db) => {
      const thread = await getThread(db, threadId)
      check(
        thread?.agentMode === 'native' && agentEpoch === thread.agentEpoch,
        '原生权限已变化，请刷新后重新核对。',
        409,
      )
      await assertThreadIdle(db, threadId)
      const dirs = await resolveThreadWorkspaceDirs(db, thread)
      const dir = dirs.find((d) => d.id === dirId)
      check(dir || (!dirs.length && dirId === null), '请选择当前对话挂载的目录。', 409)
      await db.query(
        `UPDATE chat_threads SET "nativeActive"=true,provider=$2,"updatedAt"=now() WHERE id=$1`,
        [threadId, selection.provider],
      )
      return dir?.path
    })
    let scratch, child, ended, closing, idle
    const handle = randomUUID()
    const readers = new Set()
    const wake = () => {
      for (const reader of readers) reader()
    }
    const release = async () => {
      clearTimeout(idle)
      await pool.query(`UPDATE chat_threads SET "nativeActive"=false WHERE id=$1 AND "agentEpoch"=$2`, [
        threadId,
        agentEpoch,
      ])
      // An interactive CLI may have created work that the user wants to keep.
      if (scratch) await rmdir(scratch).catch(() => {})
    }
    const exited = Promise.withResolvers()
    const terminate = async () => {
      sessions.delete(handle)
      clearTimeout(idle)
      if (child && !ended) {
        const signal = (name) => {
          try {
            process.kill(-child.pid, name)
          } catch {
            try {
              child.kill(name)
            } catch {}
          }
        }
        signal('SIGHUP')
        const kill = setTimeout(() => {
          if (!ended) signal('SIGKILL')
        }, 900)
        await exited.promise
        clearTimeout(kill)
      }
      await ended
      wake()
    }
    const close = () => (closing ??= terminate())
    const touch = () => {
      clearTimeout(idle)
      idle = setTimeout(() => {
        close().catch(() => {})
      }, 90_000)
      idle.unref()
    }
    const data = []
    let cursor = 0,
      size = 0,
      code,
      url,
      banner = ''
    try {
      const cwd = workspace || (scratch = await mkdtemp(join(tmpdir(), 'soulstack-native-')))
      check(
        !shuttingDown && (!workspace || (await realpath(workspace)) === workspace),
        '工作目录已发生变化。',
        409,
      )
      const { program, args } = invocation(selection)
      const env = await nativeEnvironment()
      check(!shuttingDown, '服务正在关闭。', 503)
      child = pty.spawn(program, args, { cwd, cols, rows, name: 'xterm-256color', env })
      child.onData((chunk) => {
        if (selection.provider === 'dsh') {
          if (url) return
          banner = (banner + chunk).slice(-4096)
          const match =
            /dsh web:\s*(http:\/\/127\.0\.0\.1:(\d{1,5})\/(?:\?token=[A-Za-z0-9._~%+=-]+)?)(?=\s)/.exec(
              banner,
            )
          if (!match || Number(match[2]) > 65535) return
          url = match[1]
          banner = ''
          chunk = ''
        }
        data.push({ seq: ++cursor, chunk })
        size += chunk.length
        while (data.length > 1 && (size > 1024 * 1024 || data.length > 4096))
          size -= data.shift().chunk.length
        wake()
      })
      child.onExit(({ exitCode }) => {
        code = exitCode
        ended = release().catch(() => {})
        // Keep buffered output available for the last read, even on a fast exit.
        // An abandoned browser must not occupy a session slot indefinitely.
        if (!closing) touch()
        exited.resolve()
        wake()
      })
      sessions.set(handle, {
        close,
        async read({ after }) {
          touch()
          if (after === cursor && !ended) {
            check(readers.size < 2, '不支持同时读取同一个终端。', 409)
            await new Promise((resolve) => {
              const timer = setTimeout(done, 8000)
              function done() {
                clearTimeout(timer)
                readers.delete(done)
                resolve()
              }
              readers.add(done)
            })
          }
          const dropped = data.length && after < data[0].seq - 1
          const payload = {
            data: data
              .filter((item) => item.seq > after)
              .map((item) => item.chunk)
              .join(''),
            cursor,
            dropped: !!dropped,
            ended: !!ended,
            code,
            url,
          }
          if (ended) await close()
          return payload
        },
        resize({ cols, rows }) {
          check(!ended && !closing, '原生会话已结束。', 409)
          child.resize(cols, rows)
        },
        input({ input }) {
          check(!ended && !closing && selection.provider !== 'dsh', '该终端不接受输入。', 409)
          touch()
          child.write(input)
        },
      })
      touch()
      return { handle, provider: selection.provider, web: selection.provider === 'dsh', scratch }
    } catch (error) {
      await release()
      check(
        false,
        error.status ? error.message : '无法启动原生 CLI，请检查本机安装和运行权限。',
        error.status || 503,
      )
    }
  }

  return {
    start,
    async perform(action, body) {
      check(Object.hasOwn(methods, action) && methods[action].safeParse(body).success, '原生终端请求无效。')
      const session = sessions.get(body.handle)
      check(session, '此原生会话已关闭，请重新启动。', 404)
      return (await session[action](body)) || { ok: true }
    },
    async close() {
      shuttingDown = true
      await Promise.allSettled([...sessions.values()].map((s) => s.close()))
    },
  }
}
