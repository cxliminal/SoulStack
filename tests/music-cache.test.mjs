import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPlaybackCache } from '../server/music/playback-cache.mjs'
import { playbackFiles } from '../server/music/playback-files.mjs'

const bytes = Buffer.from('RIFF-sample')
const url = 'https://example.invalid/fixture'
const ready = () => true
const slot = (cache, id, active = ready) => cache.track('test', ['qq', id], null, active)

function writer(track, extra = {}, status = 200, length = bytes.length) {
  return track.capture(
    { status, headers: new Headers({ 'content-length': String(length), ...extra }) },
    url,
    'audio/wav',
  )
}
function put(track, extra) {
  const recording = writer(track, extra)
  recording.append(bytes.subarray(0, 3))
  recording.append(bytes.subarray(3))
  recording.finish()
}

test('只有完整有效的音频能命中，取消、错误页、断开、未知长度和不可缓存响应均不复用', async () => {
  const cache = createPlaybackCache({ limit: bytes.length })
  let active = true
  const pending = slot(cache, 'a', () => active)
  for (const header of [
    { 'cache-control': 'private, no-store' },
    { 'cache-control': 'no-cache' },
    { 'cache-control': 'max-age=0' },
    { 'cache-control': 'max-age=10', age: '11' },
    { 'content-encoding': 'gzip' },
    { 'content-length': 'invalid' },
    { 'content-length': '0' },
  ])
    assert.equal(writer(pending, header), undefined)
  assert.equal(writer(pending, {}, 200, bytes.length + 1), undefined)
  assert.equal(writer(pending, {}, 503), undefined)
  assert.equal(pending.capture({ status: 200, headers: new Headers() }, url, 'audio/wav'), undefined)
  const canceled = writer(pending)
  canceled.append(bytes)
  canceled.cancel()
  canceled.finish()
  const short = writer(pending)
  short.append(bytes.subarray(2))
  short.finish()
  assert.equal(await pending.read(), undefined)
  const late = writer(pending)
  late.append(bytes)
  active = false
  late.finish()
  active = true
  assert.equal(await pending.read(), undefined)
  put(pending)
  assert.deepEqual((await pending.read()).bytes, bytes)
})

test('按媒体版本和授权隔离，缓存容量按最近使用淘汰且不延长音源的有效期', async () => {
  let time = 1000
  const cache = createPlaybackCache({ limit: 2 * bytes.length, now: () => time })
  const a = slot(cache, 'a'),
    b = slot(cache, 'b'),
    c = slot(cache, 'c')
  put(a, { 'cache-control': 'private,max-age=3', age: '1' })
  put(b)
  assert.equal(await cache.track('other', ['qq', 'a'], null, ready).read(), undefined)
  assert.equal(await cache.track('test', ['qq', 'a', 'v2'], null, ready).read(), undefined)
  assert.deepEqual((await a.read()).bytes, bytes)
  put(c)
  assert.equal(await b.read(), undefined)
  time += 1999
  assert.deepEqual((await a.read()).bytes, bytes)
  time++
  assert.equal(await a.read(), undefined)
  assert.deepEqual((await c.read()).bytes, bytes)
  await cache.clear('test')
  assert.equal(await c.read(), undefined)
})

test('乱序和重叠分段必须相互吻合，缺口、冲突或重复分段都不能冒充整曲', async () => {
  const cache = createPlaybackCache()
  const track = slot(cache, 'p')
  function add(start, end, data = bytes.subarray(start, end + 1)) {
    const chunk = writer(
      track,
      { 'content-range': 'bytes ' + start + '-' + end + '/' + bytes.length },
      206,
      data.length,
    )
    chunk.append(data)
    chunk.finish()
  }
  add(5, 10)
  add(5, 10)
  add(0, 2)
  assert.equal(await track.read(), undefined)
  add(1, 6, Buffer.from('broken'))
  assert.equal(await track.read(), undefined)
  add(5, 10)
  add(0, 2)
  add(2, 7)
  assert.deepEqual((await track.read()).bytes, bytes)
})

test('浏览器连续读取数百个小分段时，尾段到达后才允许重播', async () => {
  const track = slot(createPlaybackCache(), 'many')
  const content = Buffer.alloc(128 * 1024)
  for (let i = 0; i < content.length; i += 256) {
    content.writeUInt16LE(i / 256, i)
    const part = writer(track, { 'content-range': `bytes ${i}-${i + 255}/${content.length}` }, 206, 256)
    part.append(content.subarray(i, i + 256))
    part.finish()
    if (i + 256 < content.length) assert.equal(await track.read(), undefined)
  }
  assert.deepEqual((await track.read()).bytes, content)
})

test('持久缓存受容量和时效约束，不可写时继续使用内存播放，删除时保留无关文件', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'folia-cache-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const marker = join(dir, 'not-a-track')
  await writeFile(marker, 'fixture')
  let time = Date.now()
  const now = () => time
  const files = playbackFiles({ root: () => dir, limit: 245, now })
  const cache = createPlaybackCache({ files, now })
  const device = 'a'.repeat(64)
  const first = cache.track(device, ['qq', 'a'], device, ready)
  const next = cache.track(device, ['qq', 'b'], device, ready)
  put(first)
  await files.flush()
  const saved = (await readdir(dir)).find((name) => name.endsWith('.audio'))
  assert.ok(saved)
  // Keep the two file ages distinct even on filesystems with coarse timestamps.
  const earlier = new Date(time - 5000)
  await utimes(join(dir, saved), earlier, earlier)
  put(next)
  await cache.clear()
  assert.equal((await readdir(dir)).length, 2)
  assert.equal(await first.read(), undefined)
  assert.deepEqual((await next.read()).bytes, bytes)
  await cache.clear()
  time += 8 * 86400000
  assert.equal(await next.read(), undefined)
  assert.deepEqual(await readdir(dir), ['not-a-track'])
  const offline = playbackFiles({ root: () => marker })
  const track = createPlaybackCache({ files: offline }).track(device, ['qq', 'a'], device, ready)
  put(track)
  await offline.flush()
  assert.deepEqual((await track.read()).bytes, bytes)
})
