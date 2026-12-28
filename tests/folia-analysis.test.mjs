import test from 'node:test'
import assert from 'node:assert/strict'
import { localEvents } from '../client/music-stage-analysis.mjs'
import { foliaModel } from '../server/music/folia-models.mjs'
import { stageAsset } from '../client/music-stage-storage.mjs'

function fixture(trackId = 'local-test') {
  const controller = new AbortController()
  const delivered = [],
    messages = []
  const options = {
    file: new Blob([new Uint8Array(44)]),
    trackId,
    mode: 'on',
    duration: 10,
    beats: true,
    stems: false,
    signal: controller.signal,
    status: (...values) => messages.push(values),
    deliver: (data) => delivered.push(data),
  }
  return { delivered, messages, controller, run: (changes) => localEvents({ ...options, ...changes }) }
}

function fakeDevice(t) {
  const requests = [],
    workers = []
  function stub(root, key, value) {
    const original = Object.getOwnPropertyDescriptor(root, key)
    Object.defineProperty(root, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(root, key, original)
      else delete root[key]
    })
  }
  stub(navigator, 'gpu', {})
  stub(globalThis, 'fetch', async (url, options) => {
    requests.push([url, options.method, options.body])
    return new Response(new Uint8Array(8))
  })
  stub(
    globalThis,
    'OfflineAudioContext',
    class {
      async decodeAudioData() {
        return { numberOfChannels: 1, getChannelData: () => new Float32Array(8) }
      }
    },
  )
  stub(
    globalThis,
    'Worker',
    class {
      constructor(url) {
        this.url = url
        workers.push(this)
      }
      postMessage({ type, name }) {
        if (type === 'open') return this.onmessage({ data: { type: 'ready' } })
        if (type === 'analyse') {
          const result =
            name === 'beat_this'
              ? { events: [{ t: 1, kind: 'beat' }] }
              : { hits: null, envelope: { onsets: [] } }
          return this.onmessage({ data: { type: 'result', result } })
        }
      }
      terminate() {
        this.terminated = true
      }
    },
  )
  return { requests, workers }
}

test('动感分析仅限主动开启的本机文件，仅缓存、关闭、在线曲目或无需求时均不请求模型', async (t) => {
  const { workers, requests } = fakeDevice(t)
  const { run, delivered } = fixture('local-guard')
  for (const options of [
    { mode: 'cached' },
    { mode: 'off' },
    { trackId: 'qq-track' },
    { file: 'blob:local' },
    { beats: false },
    { duration: 901 },
  ])
    await run(options)
  assert.deepEqual([requests, workers, delivered], [[], [], []])
})

test('动感分析只向主机发送模型名，本机结果按曲目分开，重复使用和无 GPU 的缓存读取不触发下载', async (t) => {
  const { workers, requests } = fakeDevice(t)
  const { run, delivered } = fixture()
  await run({ stems: true })
  assert.deepEqual(requests, [
    ['/api/music/folia-model/beat_this', 'POST', '{}'],
    ['/api/music/folia-model/htdemucs', 'POST', '{}'],
  ])
  assert.ok(workers.every((w) => w.url === '/folia-stage/analysis.js' && w.terminated))
  assert.deepEqual(delivered, [
    { events: [{ t: 1, kind: 'beat' }] },
    { hits: null, envelope: { onsets: [] } },
  ])
  await run({ mode: 'cached', stems: true })
  assert.deepEqual(delivered.slice(0, 2), delivered.slice(2))
  await run({ trackId: 'local-other', mode: 'cached' })
  assert.equal(delivered.length, 4)
  delete navigator.gpu
  await run({ stems: true })
  assert.equal(delivered.length, 6)
  assert.equal(requests.length, 2)
})

test('切歌时取消分析，已失效结果不会发往新曲目', async (t) => {
  const { workers } = fakeDevice(t)
  const { run, controller, delivered } = fixture('local-cancel')
  const started = Promise.withResolvers()
  t.mock.method(
    globalThis,
    'fetch',
    (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        started.resolve()
        signal.addEventListener('abort', () => reject(signal.reason))
      }),
  )
  const pending = run()
  await started.promise
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(workers[0].terminated, true)
  assert.deepEqual(delivered, [])
})

test('Folia 只提供固定的动感模型及舞台图片和字体存储位置', async () => {
  for (const key of ['unknown', '__proto__', 'constructor', '../beat_this', 'beat_this.bin', 'strokes'])
    await assert.rejects(foliaModel(key), { status: 404 })
  await assert.rejects(stageAsset({ key: 'other', op: 'get' }), /Unknown Folia asset/)
  await assert.rejects(stageAsset({ key: 'unknown_custom_font', op: 'get' }), /Unknown Folia asset/)
  await assert.rejects(
    stageAsset({
      key: 'lyrics_custom_font',
      op: 'put',
      value: { name: 'font.ttf', bytes: new ArrayBuffer(16) },
    }),
    /Unrecognized font/,
  )
  await assert.rejects(
    stageAsset({
      key: 'subtitle_custom_font',
      op: 'put',
      value: { name: 'font.ttf', blob: new Blob(['x']) },
    }),
    /Invalid Folia font/,
  )
  await assert.rejects(
    stageAsset({
      key: 'monet_background_image',
      op: 'put',
      value: { name: 'sample', blob: new Blob(['x'], { type: 'audio/wav' }) },
    }),
    /Expected an image/,
  )
})
