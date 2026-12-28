import assert from 'node:assert/strict'
import { lstat, mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gzipSync, gunzipSync } from 'node:zlib'
import { build } from 'vite'
import { clientAssets, shellFiles } from '../scripts/client-assets.mjs'
import { compressFiles, publishClient } from '../scripts/publish-client.mjs'

test('增量构建只复用解压后与本次产物一致的 gzip，损坏或过期时重新生成', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ss-compress-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dist = join(root, 'dist')
  const stage = join(root, 'stage')
  await mkdir(dist)
  await mkdir(join(stage, '.vite'), { recursive: true })
  const names = ['same.js', 'broken.js', 'old.js', 'larger.js', 'first.js', 'short.js']
  const text = 'const message = "早上好"\n'.repeat(120)
  for (const name of names) await writeFile(join(stage, name), name === 'short.js' ? 'tiny' : text)
  await writeFile(join(dist, 'same.js.gz'), gzipSync(text))
  await writeFile(join(dist, 'broken.js.gz'), 'broken')
  await writeFile(join(dist, 'old.js.gz'), gzipSync(text.replace('早', '晚')))
  await writeFile(join(dist, 'larger.js.gz'), gzipSync(text + text))
  const reused = await compressFiles(stage, names, dist)
  assert.deepEqual(reused, ['same.js.gz'])
  await assert.rejects(readFile(join(stage, 'same.js.gz')), { code: 'ENOENT' })
  await publishClient(stage, dist, reused)
  for (const name of names.slice(0, -1)) {
    assert.equal(gunzipSync(await readFile(join(dist, name + '.gz'))).toString(), text)
  }
  await assert.rejects(readFile(join(dist, 'short.js.gz')), { code: 'ENOENT' })
})

test('首次发布完整目录，增量发布保留相同文件并修复同长度的损坏内容', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ss-publish-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dist = join(root, 'dist')
  const prepare = async () => {
    const stage = await mkdtemp(join(root, 'stage-'))
    await mkdir(join(stage, '.vite'))
    await writeFile(join(stage, 'index.html'), 'page')
    await writeFile(join(stage, 'sw.js'), 'version')
    await writeFile(join(stage, 'logo.svg'), 'logo')
    return stage
  }
  const first = await prepare()
  const dir = await stat(first)
  await publishClient(first, dist)
  assert.equal((await stat(dist)).ino, dir.ino)
  assert.equal((await stat(dist)).mode & 0o777, 0o777 & ~process.umask())
  const html = join(dist, 'index.html')
  const worker = join(dist, 'sw.js')
  const logo = join(dist, 'logo.svg')
  const initial = await stat(html)
  await writeFile(worker, 'corrupt')
  const external = join(root, 'external.svg')
  await writeFile(external, 'logo')
  await rm(logo)
  await symlink(external, logo)
  await publishClient(await prepare(), dist)
  assert.equal((await stat(html)).ino, initial.ino)
  assert.equal((await stat(html)).mtimeMs, initial.mtimeMs)
  assert.equal(await readFile(worker, 'utf8'), 'version')
  assert.ok((await lstat(logo)).isFile())
  assert.equal(await readFile(external, 'utf8'), 'logo')

  // A failed file replacement must not advertise an incomplete generation.
  const history = join(dist, '.vite/asset-history.json')
  const before = await readFile(history, 'utf8')
  const broken = await prepare()
  await writeFile(join(broken, 'index.html'), 'new page')
  await writeFile(join(broken, 'sw.js'), 'new worker')
  await writeFile(join(broken, 'reserved'), 'conflict')
  await mkdir(join(dist, 'reserved'))
  await assert.rejects(publishClient(broken, dist), { code: 'EISDIR' })
  assert.equal(await readFile(html, 'utf8'), 'page')
  assert.equal(await readFile(worker, 'utf8'), 'version')
  assert.equal(await readFile(history, 'utf8'), before)
})

test('重新构建后，已打开的窗口仍能按原地址载入页面和样式，旧文件不会无限积累', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ss-rebuild-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'client'))
  await mkdir(join(root, 'public/icons'), { recursive: true })
  for (const name of [...shellFiles, '/sw.js']) {
    if (name !== '/index.html') await writeFile(join(root, 'public', name), name)
  }
  await writeFile(join(root, 'index.html'), '<script type="module" src="/client/main.js"></script>')
  await writeFile(
    join(root, 'client/main.js'),
    `
    window.today = () => import('./today.jsx')
    window.agent = () => import('./agent-modes.jsx')
    window.chat = () => import('./chat.jsx')
  `,
  )
  for (const name of ['today', 'agent-modes']) {
    await writeFile(join(root, 'client', name + '.jsx'), 'export default ' + JSON.stringify(name))
  }
  const read = (file) => readFile(join(root, 'dist', file), 'utf8')
  async function publish(index) {
    await writeFile(join(root, 'client/chat.jsx'), `import './chat.css'; export default ${index}`)
    await writeFile(join(root, 'client/chat.css'), `main { padding: ${index}px }`)
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [clientAssets()],
      build: { manifest: true, copyPublicDir: false },
    })
    const manifest = JSON.parse(await read('.vite/manifest.json'))
    const chat = manifest['client/chat.jsx']
    return [manifest['index.html'].file, chat.file, ...chat.css]
  }
  await writeFile(join(root, 'public/old-public-file.txt'), 'from public')
  const first = await publish(1)
  const content = await Promise.all(first.map(read))
  await writeFile(join(root, 'dist/.git'), 'gitdir: deployment-metadata')
  await writeFile(join(root, 'dist/local-file.txt'), 'local')
  await rm(join(root, 'public/old-public-file.txt'))
  const second = await publish(2)
  assert.equal(await read('.git'), 'gitdir: deployment-metadata')
  assert.notEqual(second[1], first[1])
  assert.ok((await read('index.html')).includes(second[0]))
  assert.deepEqual(await Promise.all(first.map(read)), content)
  assert.ok(!(await read('sw.js')).includes(first[0]))
  await publish(2)
  assert.equal(await read('local-file.txt'), 'local')
  await assert.rejects(read('old-public-file.txt'), { code: 'ENOENT' })
  await publish(3)
  assert.deepEqual(await Promise.all(first.map(read)), content)
  await publish(4)
  for (const file of first) await assert.rejects(read(file), { code: 'ENOENT' })
  for (const file of second) await read(file)
  const before = await read('index.html')
  const worker = await read('sw.js')
  await rm(join(root, 'public/sw.js'))
  await assert.rejects(publish(5), /sw\.js/)
  assert.equal(await read('index.html'), before)
  assert.equal(await read('sw.js'), worker)
  assert.equal((await readdir(root)).filter((file) => file.startsWith('.soulstack-build-')).length, 0)
})

test('准备资源时编译失败会清理临时目录，仍保留上一次发布的内容', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ss-interrupted-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'dist'))
  await mkdir(join(root, 'public'))
  await writeFile(join(root, 'dist/index.html'), 'working')
  await writeFile(join(root, 'public/sw.js'), 'new worker')
  await writeFile(join(root, 'public/tide.jpg'), 'new image')
  await writeFile(join(root, 'index.html'), '<script type="module" src="/main.js"></script>')
  await writeFile(join(root, 'main.js'), 'console.log("not published")')
  await assert.rejects(build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [
      clientAssets(),
      {
        name: 'simulated-compile-error',
        transform(code, id) {
          if (id.endsWith('/main.js')) this.error('interrupted transform')
        },
      },
    ],
    build: { manifest: true, copyPublicDir: false },
  }), /interrupted transform/)
  assert.equal(await readFile(join(root, 'dist/index.html'), 'utf8'), 'working')
  assert.deepEqual(await readdir(join(root, 'dist')), ['index.html'])
  assert.equal((await readdir(root)).some((file) => file.startsWith('.soulstack-build-')), false)
})
