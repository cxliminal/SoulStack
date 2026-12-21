import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { check } from './db.mjs'
import { containsCredential } from './attachment-privacy.mjs'
import { rgBinary } from './workspace-files.mjs'

const executableDirs = ['/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin', dirname(process.execPath)]
const profile = fileURLToPath(new URL('./work-command.sb', import.meta.url))
const sandbox = '/usr/bin/sandbox-exec'

async function executable(name) {
  check(/^[a-zA-Z0-9][\w.+-]*$/.test(name), '命令名只能使用本机程序名称。')
  if (name === 'rg') {
    const rg = await rgBinary()
    if (rg) return rg
  }
  for (const dir of executableDirs) {
    const file = join(dir, name)
    if (
      await access(file, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return file
  }
  check(false, '找不到该命令，请使用已安装的系统工具。')
}

function run(cwd, argv, temp, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const params = {
      ROOT: cwd,
      TEMP: temp,
      NODE: dirname(dirname(process.execPath)),
      PROGRAM: argv[0],
      SOUL: process.env.SOUL_HOME || join(homedir(), '.local/share/soulstack'),
    }
    const child = spawn(
      sandbox,
      [...Object.entries(params).flatMap(([k, v]) => ['-D', k + '=' + v]), '-f', profile, ...argv],
      {
        cwd,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { HOME: temp, TMPDIR: temp, PATH: executableDirs.join(':'), LANG: 'en_US.UTF-8' },
      },
    )
    let size = 0
    let reason = ''
    const chunks = []
    const stop = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {}
      }
    }
    const timer = setTimeout(() => {
      reason = '命令执行超过 60 秒，已停止。'
      stop()
    }, 60000)
    signal.addEventListener('abort', stop, { once: true })
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => {
        size += chunk.length
        if (size > 256 * 1024) {
          reason = '命令输出过多，已停止。请限制输出范围。'
          stop()
        } else chunks.push(chunk)
      })
    }
    child.on('error', () => {
      reason = '无法启动命令沙箱。'
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      stop()
      const output = Buffer.concat(chunks).toString('utf8')
      if (code !== 0 || reason) {
        reject(
          Object.assign(
            new Error(reason || '命令失败，退出码 ' + (code ?? '未知') + '。请检查参数和目录权限。'),
            { status: 409 },
          ),
        )
      } else {
        resolve({
          code,
          output: containsCredential(output) ? '输出可能包含凭据，已在本机拦截。' : output.slice(0, 16000),
          truncated: output.length > 16000,
        })
      }
    })
  })
}

export async function planCommand(dirs, target, input) {
  check(
    process.platform === 'darwin' &&
      (await access(sandbox, constants.X_OK).then(
        () => true,
        () => false,
      )),
    '当前系统没有可用的命令沙箱，未运行命令。',
  )
  const cwd = /^\d+$/.test(target) && dirs[Number(target) - 1]?.path
  check(cwd && (await realpath(cwd)) === cwd, '请选择已挂载的工作目录。')
  let args
  try {
    args = JSON.parse(input)
  } catch {}
  const parsed = z.array(z.string().max(8000)).min(1).max(80).safeParse(args)
  check(
    parsed.success &&
      !args.some(
        (arg) =>
          !arg.isWellFormed() || /[\0\u202a-\u202e\u2066-\u2069]/u.test(arg) || containsCredential(arg),
      ),
    '请提供 JSON 格式的命令参数数组，不得含凭据。',
  )
  const argv = [await executable(args[0]), ...args.slice(1)]
  const snapshot = await stat(cwd)
  return {
    label: '执行 ' + args[0],
    preview: { cwd, argv },
    async execute(signal) {
      const current = await stat(cwd)
      check(
        (await realpath(cwd)) === cwd && snapshot.dev === current.dev && snapshot.ino === current.ino,
        '确认期间工作目录发生变化。',
        409,
      )
      const temp = await realpath(await mkdtemp(join(tmpdir(), 'soulstack-command-')))
      try {
        return await run(cwd, argv, temp, signal)
      } finally {
        await rm(temp, { recursive: true, force: true })
      }
    },
  }
}
