import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { skipWorkspaceEntry } from './cli-common.mjs'

export const extensions =
  'md,markdown,mdx,txt,org,rst,log,csv,tsv,json,jsonl,yaml,yml,toml,xml,html,css,js,jsx,mjs,cjs,ts,tsx,py,rb,go,swift,java,c,cpp,h,rs,sh,sql'

export async function rgBinary() {
  const executables =
    process.env.SOULSTACK_RG_BIN !== undefined
      ? [process.env.SOULSTACK_RG_BIN]
      : [
          '/opt/homebrew/bin/rg',
          '/usr/local/bin/rg',
          '/usr/bin/rg',
          '/Applications/ChatGPT.app/Contents/Resources/codex-cli/codex-path/rg',
        ]
  for (const bin of executables) {
    if (
      bin.startsWith('/') &&
      (await access(bin, constants.X_OK).then(
        () => true,
        () => false,
      ))
    )
      return bin
  }
  return null
}

// ripgrep is only a candidate finder. Never feed command strings, config files,
// ignore files, user globs or arbitrary paths to it. Reopen each hit safely below.
export async function* rgFiles(bin, cwd, query, state) {
  const args = [
    '--no-config',
    '--no-ignore',
    '--no-follow',
    '--null',
    '--glob-case-insensitive',
    '-g',
    '*.{' + extensions + '}',
    '-g',
    '!**/{node_modules,dist,build,__pycache__}/**',
    '-g',
    '!**/.*',
    '-g',
    '!**/.*/**',
    ...(query ? ['--max-filesize', '2M', '-l', '-i', '-F', '-f', '-'] : ['--files']),
    '--',
    '.',
  ]
  const child = spawn(bin, args, { cwd, env: { LANG: 'en_US.UTF-8' }, stdio: ['pipe', 'pipe', 'ignore'] })
  const done = new Promise((resolve) => {
    child.once('error', () => resolve(2))
    child.once('close', (code) => resolve(code))
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), Math.max(1, state.deadline - Date.now()))
  child.stdin.on('error', () => {})
  child.stdin.end(query || '')
  child.stdout.setEncoding('utf8')
  let buffer = ''
  try {
    for await (const chunk of child.stdout) {
      const files = (buffer + chunk).split('\0')
      buffer = files.pop()
      for (const file of files) yield file.replace(/^\.\//, '')
    }
    if (![0, 1].includes(await done)) state.partial = true
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null) child.kill()
  }
}

export async function* walk(root, state, prefix = '') {
  if (Date.now() > state.deadline) return
  const dir = join(root, prefix)
  try {
    if ((await realpath(dir)) !== dir) return
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (skipWorkspaceEntry(entry.name) || entry.isSymbolicLink()) continue
      const path = join(prefix, entry.name)
      if (entry.isDirectory()) yield* walk(root, state, path)
      else if (entry.isFile()) yield path
    }
  } catch {
    state.partial = true
  }
}
