import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import express from 'express'
import { clientAssets } from '../server/client-assets.mjs'
import { routeFiles, shellFiles, workerConfig } from '../scripts/client-assets.mjs'

test('离线外壳跟随公共资源和代码版本更新，忽略未缓存的媒体文件', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'ss-worker-'))
  t.after(() => rm(tmp, { recursive: true }))
  await mkdir(join(tmp, 'icons'))
  for (const file of shellFiles) await writeFile(join(tmp, file), file)
  const assets = ['/assets/app-12345678.js']
  const original = await workerConfig(tmp, 'worker', assets)
  await writeFile(join(tmp, 'extra.jpg'), 'unused')
  assert.deepEqual(await workerConfig(tmp, 'worker', assets), original)
  assert.notEqual((await workerConfig(tmp, 'updated', assets)).revision, original.revision)
  assert.notEqual((await workerConfig(tmp, 'worker', [])).revision, original.revision)
  await writeFile(join(tmp, 'compat.js'), 'updated')
  assert.notEqual((await workerConfig(tmp, 'worker', assets)).revision, original.revision)
  await rm(join(tmp, 'mark.svg'))
  await assert.rejects(workerConfig(tmp, 'worker', assets), { code: 'ENOENT' })
})

test('页面依赖闭包只计一次共享文件、样式和字体，排除动态入口与可选媒体', () => {
  const manifest = {
    'index.html': { file: 'app.js', imports: ['shared'], dynamicImports: ['x'] },
    task: { file: 'task.js', imports: ['shared'], css: ['theme.css'] },
    shared: { file: 'shared.js', css: ['theme.css'], assets: ['face.woff2', 'sound.worker.js'] },
    x: { file: 'extra.js' },
  }
  assert.deepEqual(routeFiles(manifest, 'task'), [
    'app.js',
    'face.woff2',
    'shared.js',
    'task.js',
    'theme.css',
  ])
  assert.throws(() => routeFiles(manifest, 'missing'), /缺少构建入口/)
})

test('退出页面时压缩资源的连接可先于响应关闭，其他传输错误仍上报', () => {
  const serve = clientAssets(tmpdir())
  function transfer(code, disconnected) {
    const req = {
      path: '/folia-stage/assets/app-12345678.js',
      method: 'GET',
      socket: { destroyed: disconnected },
      get: (name) => (name === 'Accept-Encoding' ? 'gzip' : undefined),
      acceptsEncodings: () => 'gzip',
    }
    const res = {
      destroyed: false,
      headersSent: true,
      vary() {},
      sendFile(file, options, done) {
        assert.equal(file, 'folia-stage/assets/app-12345678.js.gz')
        done(Object.assign(new Error(code), { code }))
      },
    }
    const forwarded = []
    serve(req, res, (err) => forwarded.push(err.code))
    return forwarded
  }
  for (const code of ['ECONNABORTED', 'ECONNRESET', 'EPIPE']) {
    assert.deepEqual(transfer(code, true), [])
    assert.deepEqual(transfer(code, false), [code])
  }
  assert.deepEqual(transfer('EIO', true), ['EIO'])
})

test('版本化资源按请求协商 gzip、保留分段读取，页面和接口保持 no-store', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'ss-assets-'))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  await mkdir(join(tmp, 'assets'))
  const path = '/assets/app-aB12_7-k.js'
  const source = 'console.log("界面")\n'.repeat(100)
  await writeFile(join(tmp, path), source)
  await writeFile(join(tmp, path + '.gz'), gzipSync(source))
  await writeFile(join(tmp, 'assets/tiny-12345678.css'), 'a{}')
  await writeFile(join(tmp, 'index.html'), '<!doctype html>')
  await mkdir(join(tmp, 'folia-stage/assets'), { recursive: true })
  await writeFile(join(tmp, 'folia-stage/index.html'), '<!doctype html>')
  await writeFile(join(tmp, 'folia-stage/analysis.js'), source)
  await writeFile(join(tmp, 'folia-stage/analysis.js.gz'), gzipSync(source))
  await writeFile(join(tmp, 'folia-stage/nebbia-strokes.json'), '{}')
  await writeFile(join(tmp, 'folia-stage/assets/app-12345678.js'), source)
  await writeFile(join(tmp, 'folia-stage/assets/old-12345678.js'), source)
  await writeFile(join(tmp, 'folia-stage/assets/stage-12345678.css'), '.title{}')
  await writeFile(join(tmp, 'folia-stage/assets/grid-12345678.fpx'), 'font')
  await writeFile(join(tmp, 'folia-stage/assets/cover-12345678.png'), 'original')
  await writeFile(join(tmp, 'folia-stage/assets/cover-12345678.png.gz'), gzipSync('unexpected'))
  const stageFiles = [
    ['/folia-stage/assets/app-12345678.js', source, 'javascript'],
    ['/folia-stage/assets/stage-12345678.css', '.title{}', 'css'],
    ['/folia-stage/assets/grid-12345678.fpx', 'font', 'octet-stream'],
    ['/folia-stage/nebbia-strokes.json', '{}', 'json'],
  ]
  for (const [file, text] of stageFiles) await writeFile(join(tmp, file + '.gz'), gzipSync(text))
  await writeFile(join(tmp, 'sw.js'), '// service worker')
  const app = express()
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  app.get('/api/state', (req, res) => res.json({}))
  app.use(clientAssets(tmp))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = 'http://127.0.0.1:' + server.address().port
  const get = (file, headers = {}) => fetch(base + file, { headers })
  for (const page of ['/folia-stage/index.html', '/folia-stage/', '/api/music/stage/index.html']) {
    const response = await get(page, { 'X-Forwarded-Host': 'external.invalid' })
    const policy = response.headers.get('content-security-policy')
    assert.match(policy, /sandbox allow-scripts$/)
    assert.match(policy, /frame-ancestors 'self'/)
    assert.doesNotMatch(policy, /allow-same-origin|unsafe-eval/)
    assert.equal(
      policy.split('; ').find((rule) => rule.startsWith('connect-src ')),
      'connect-src ' + base + '/folia-stage/assets/ ' + base + '/folia-stage/nebbia-strokes.json blob: data:',
    )
    assert.equal(response.headers.get('access-control-allow-origin'), null)
  }
  for (const [file, text, type] of stageFiles) {
    for (const encoding of ['gzip', 'identity']) {
      const response = await get(file, { Origin: 'null', 'Accept-Encoding': encoding })
      assert.equal(response.headers.get('access-control-allow-origin'), '*')
      assert.equal(response.headers.get('access-control-allow-credentials'), null)
      assert.equal(response.headers.get('content-encoding'), encoding === 'gzip' ? 'gzip' : null)
      assert.match(response.headers.get('content-type'), new RegExp(type))
      assert.match(response.headers.get('cache-control'), type === 'json' ? /no-store/ : /immutable/)
      assert.match(response.headers.get('vary'), /Accept-Encoding/)
      assert.equal(await response.text(), text)
    }
  }
  for (const encoding of ['gzip', 'identity']) {
    const response = await get('/folia-stage/analysis.js', { Origin: 'null', 'Accept-Encoding': encoding })
    assert.equal(response.headers.get('access-control-allow-origin'), null)
    assert.equal(response.headers.get('content-encoding'), encoding === 'gzip' ? 'gzip' : null)
    assert.match(response.headers.get('cache-control'), /no-store/)
    assert.match(response.headers.get('content-type'), /javascript/)
    assert.equal(await response.text(), source)
  }
  const fragment = await get(stageFiles[0][0], { Range: 'bytes=0-6', 'Accept-Encoding': 'gzip' })
  assert.equal(fragment.status, 206)
  assert.equal(fragment.headers.get('content-encoding'), null)
  assert.equal(fragment.headers.get('access-control-allow-origin'), '*')
  assert.equal(await fragment.text(), 'console')
  const old = await get('/folia-stage/assets/old-12345678.js', { 'Accept-Encoding': 'gzip' })
  assert.equal(old.headers.get('content-encoding'), null)
  assert.equal(old.headers.get('access-control-allow-origin'), '*')
  assert.equal(await old.text(), source)
  const image = await get('/folia-stage/assets/cover-12345678.png', { 'Accept-Encoding': 'gzip' })
  assert.equal(image.headers.get('content-encoding'), null)
  assert.equal(await image.text(), 'original')
  for (const file of ['/api/state', path, '/']) {
    const response = await get(file, { Origin: 'null' })
    assert.equal(response.headers.get('access-control-allow-origin'), null)
    assert.equal(response.headers.get('content-security-policy'), null)
  }
  const compressed = await get(path, { 'Accept-Encoding': 'gzip' })
  assert.equal(compressed.headers.get('content-encoding'), 'gzip')
  assert.match(compressed.headers.get('content-type'), /javascript/)
  assert.match(compressed.headers.get('cache-control'), /immutable/)
  assert.match(compressed.headers.get('vary'), /Accept-Encoding/)
  assert.equal(await compressed.text(), source)
  const plain = await get(path, { 'Accept-Encoding': 'gzip;q=0,identity' })
  assert.equal(plain.headers.get('content-encoding'), null)
  assert.match(plain.headers.get('cache-control'), /immutable/)
  assert.match(plain.headers.get('vary'), /Accept-Encoding/)
  assert.equal(await plain.text(), source)
  const range = await get(path, { Range: 'bytes=0-6' })
  assert.equal(range.status, 206)
  assert.equal(await range.text(), 'console')
  const small = await get('/assets/tiny-12345678.css', { 'Accept-Encoding': 'gzip' })
  assert.equal(small.headers.get('content-encoding'), null)
  assert.equal(await small.text(), 'a{}')
  for (const file of ['/', '/index.html', '/sw.js', '/api/state']) {
    const response = await get(file)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    await response.text()
  }
})
