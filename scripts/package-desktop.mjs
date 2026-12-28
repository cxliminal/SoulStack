// Stage a self-contained local service. Only runtime sources, the clean web
// build, helper apps and the transitive dependency closure enter the .app.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import assert from 'node:assert/strict'

const [target, web, helpers] = process.argv.slice(2).map((s) => resolve(s))
const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
assert.equal(process.platform, 'darwin')
assert.equal(
  process.arch,
  execFileSync('/usr/bin/uname', ['-m'], { encoding: 'utf8' }).trim() === 'arm64' ? 'arm64' : 'x64',
)
assert.match(target, /\/SoulStack\.app\/Contents\/Resources\/runtime$/)
assert.ok(!existsSync(target), '只向新建的桌面包中写入')
assert.ok(existsSync(join(web, 'index.html')))
mkdirSync(target, { recursive: true })
const copy = (from, to) => {
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
}
const command = (bin, args) => execFileSync(bin, args, { encoding: 'utf8' }).trim()
const readJSON = (p) => JSON.parse(readFileSync(p, 'utf8'))
const runtime = [
  '@yakult-green-tea/qq-music-api',
  'busboy',
  'express',
  'fflate',
  'kugoumusicapi',
  'luxon',
  'mssql',
  'mysql2',
  'node-pty',
  'pg',
  'pg-cursor',
  'saxes',
  'sherpa-onnx-node',
  'solarlunar',
  'ws',
  'yaml',
  'yauzl',
  'zod',
]
const copied = new Map()
const lock = readJSON('package-lock.json').packages
function include(name, from = '', optional = false) {
  const start = from
  let base
  do {
    const next = join(from, 'node_modules', name)
    if (existsSync(join(next, 'package.json'))) {
      base = next
      break
    }
    if (!from) break
    from = dirname(from)
    if (basename(from) === 'node_modules') from = dirname(from)
    if (from === '.') from = ''
  } while (true)
  if (!base && optional) return
  assert.ok(base, '缺少运行依赖 ' + name + ' (' + start + ')')
  if (copied.has(base)) return
  const pkg = readJSON(join(base, 'package.json'))
  assert.ok(
    !lstatSync(base).isSymbolicLink() && base.startsWith('node_modules' + sep) && !base.includes('..' + sep),
  )
  assert.equal(pkg.version, lock[base]?.version, '依赖版本与锁文件不一致 ' + name)
  copied.set(base, [pkg.name, pkg.version, pkg.license || ''])
  cpSync(base, join(target, base), {
    recursive: true,
    filter: (file) => {
      const rel = relative(base, file)
      if (!rel) return true
      if (basename(file) === 'node_modules' || basename(file) === '.DS_Store' || rel.endsWith('.map'))
        return false
      if (
        name === 'node-pty' &&
        rel.startsWith('prebuilds/') &&
        !rel.startsWith('prebuilds/darwin-' + process.arch)
      )
        return false
      if (
        name === 'node-pty' &&
        /^(?:src|third_party|scripts|deps|build|test|fixtures|typings)(?:\/|$)/.test(rel)
      )
        return false
      if (lstatSync(file).isSymbolicLink()) throw Error('运行依赖包含未验证的链接 ' + file)
      return true
    },
  })
  // Only the dependency-free serverless and MQTT entry points are used.
  // Do not ship the standalone QQ API server's Koa stack in the Mac app.
  if (name === '@yakult-green-tea/qq-music-api') return
  for (const dep of Object.keys(pkg.dependencies || {})) include(dep, base, !!pkg.optionalDependencies?.[dep])
  for (const dep of Object.keys(pkg.optionalDependencies || {})) include(dep, base, true)
  for (const dep of Object.keys(pkg.peerDependencies || {}))
    include(dep, base, !!pkg.peerDependenciesMeta?.[dep]?.optional)
}
for (const name of runtime) include(name)
const pty = join(target, 'node_modules/node-pty/prebuilds/darwin-' + process.arch)
chmodSync(join(pty, 'spawn-helper'), 0o755)
assert.ok(existsSync(join(pty, 'pty.node')))
for (const dir of ['server', 'shared']) {
  cpSync(dir, join(target, dir), {
    recursive: true,
    filter: (file) => {
      if (lstatSync(file).isSymbolicLink()) throw Error('不复制源目录中的符号链接 ' + file)
      if (basename(file) === '__pycache__' || file === join('server', 'video_encoder', 'tests')) return false
      return (
        !basename(file).startsWith('.') &&
        (lstatSync(file).isDirectory() || /\.(mjs|sql|sb|json|js|py)$/.test(file))
      )
    },
  })
}
for (const script of ['desktop-start.sh', 'db.sh'])
  copy(join('scripts', script), join(target, 'scripts', script))
for (const helper of ['Soul Stack.app', 'Soul Stack Voice.app', 'Soul Stack Bar.app', 'Extract']) {
  cpSync(join(helpers, helper), join(target, 'native/build', helper), { recursive: true })
}
cpSync(web, join(target, 'dist'), {
  recursive: true,
  filter: (file) => {
    if (lstatSync(file).isSymbolicLink()) throw Error('静态目录含有符号链接')
    return !basename(file).startsWith('.') && !file.endsWith('.map')
  },
})
copy(process.execPath, join(target, 'bin/node'))
chmodSync(join(target, 'bin/node'), 0o755)
const notices = join(dirname(target), 'Notices')
const nodeLicense = join(dirname(dirname(process.execPath)), 'LICENSE')
if (existsSync(nodeLicense)) copy(nodeLicense, join(notices, 'Node-LICENSE.txt'))
writeFileSync(
  join(target, 'package.json'),
  JSON.stringify({
    name: 'soulstack-runtime',
    private: true,
    type: 'module',
    version: readJSON('package.json').version,
  }),
)
writeFileSync(
  join(notices, 'Node-packages.txt'),
  [...copied.values()]
    .map((row) => row.join(' '))
    .sort()
    .join('\n') + '\n',
)

// Postgres.app's binaries use @loader_path. Include only the server, local
// client tools, UTF-8 conversions, PL/pgSQL and required shared libraries.
const prefix = process.env.SOULSTACK_PG_SOURCE || '/Applications/Postgres.app/Contents/Versions/17'
const pg = join(target, 'pg')
const version = command(join(prefix, 'bin/pg_config'), ['--version'])
assert.match(version, /^PostgreSQL 17\./)
const binaries = new Set()
function binary(path) {
  if (binaries.has(path)) return
  assert.ok(path.startsWith('bin/') || path.startsWith('lib/'))
  assert.ok(!path.includes('../'))
  binaries.add(path)
  const src = join(prefix, path),
    dst = join(pg, path)
  mkdirSync(dirname(dst), { recursive: true })
  const architectures = command('/usr/bin/lipo', ['-archs', src]).split(/\s+/)
  assert.ok(architectures.includes(arch))
  if (architectures.length > 1) command('/usr/bin/lipo', [src, '-thin', arch, '-output', dst])
  else copy(src, dst)
  chmodSync(dst, 0o755)
  const deps = command('/usr/bin/otool', ['-L', dst]).split('\n').slice(1)
  for (const line of deps) {
    const dep = line.trim().split(' (compatibility')[0]
    if (dep.startsWith('/usr/lib/') || dep.startsWith('/System/Library/')) continue
    if (dep.startsWith(prefix + '/lib/') && path.startsWith('lib/') && line === deps[0]) continue
    assert.ok(dep.startsWith('@loader_path/'), '无法独立加载的依赖 ' + dep)
    binary(join(dirname(path), dep.slice('@loader_path/'.length)))
  }
}
for (const tool of [
  'initdb',
  'postgres',
  'pg_ctl',
  'pg_dump',
  'pg_restore',
  'psql',
  'createdb',
  'dropdb',
  'pg_isready',
])
  binary('bin/' + tool)
for (const f of readdirSync(join(prefix, 'lib/postgresql'))) {
  if (/^(plpgsql|dict_snowball|.*_and_.*)\.dylib$/.test(f)) binary('lib/postgresql/' + f)
}
for (const key of readdirSync(join(prefix, 'share/postgresql'))) {
  if (['contrib', 'extension'].includes(key)) continue
  const path = join('share/postgresql', key)
  cpSync(join(prefix, path), join(pg, path), { recursive: true, dereference: true })
}
for (const key of ['plpgsql--1.0.sql', 'plpgsql.control']) {
  const path = join('share/postgresql/extension', key)
  copy(join(prefix, path), join(pg, path))
}
for (const directory of readdirSync(join(prefix, 'share/icu'))) {
  const file = join(prefix, 'share/icu', directory, 'LICENSE')
  if (existsSync(file)) copy(file, join(notices, 'ICU-' + directory + '.txt'))
}
writeFileSync(
  join(notices, 'Runtime.txt'),
  [
    'Local SoulStack desktop build',
    'Node.js ' + process.version,
    version,
    'https://www.postgresql.org/about/licence/',
    'https://postgresapp.com/',
    ...[...binaries].sort(),
  ].join('\n') + '\n',
)
const verify = command(join(target, 'bin/node'), ['--version'])
assert.equal(verify, process.version)
execFileSync(
  join(target, 'bin/node'),
  [
    '--input-type=module',
    '-e',
    `
 await import('./server/app.mjs')
 const { createRequire } = await import('node:module')
 const require = createRequire(import.meta.url)
 const qq = '@yakult-green-tea/qq-music-api'
 if (typeof require(qq + '/serverless').handleRequest !== 'function' ||
     typeof require(qq + '/mqtt').createMqttListenOver !== 'function') throw Error('QQ Music load failed')
 require('kugoumusicapi/util/request')
 for (const name of ['login_qr_key', 'login_qr_create', 'login_qr_check', 'search', 'song_url', 'search_lyric', 'lyric']) {
   if (typeof require('kugoumusicapi/module/' + name + '.js') !== 'function') throw Error('KuGou load failed')
 }
 const pty = await import('node-pty')
 if(typeof pty.spawn!=='function')throw Error('PTY load failed')
`,
  ],
  { cwd: target, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' } },
)
console.log('已打包', copied.size, '个运行依赖，', version, arch)
