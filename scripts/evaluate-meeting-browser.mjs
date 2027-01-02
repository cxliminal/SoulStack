// End-to-end local measurement with a synthetic microphone. No personal
// audio device is opened. All meeting state lives in a disposable test DB.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { audioInputFlags } from '../server/speech-formats.mjs'
import { mediaTools } from '../server/media/tools.mjs'
import { tmpdir } from 'node:os'
import { launchChrome } from './ui-browser.mjs'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { speechStatus } from '../server/speech-models.mjs'
import { scoreText, visibleByDeadline } from './evaluate-meeting.mjs'

const args = process.argv.slice(2)
const stopNow = args.includes('--stop-now')
const [file, reference, mode, vocabulary] = args.filter((v) => v !== '--stop-now')
const bridge = mode === '--bridge'
const dual = bridge || mode === '--dual'
const microphone = mode === '--microphone'
const preroll = 4
assert.ok(
  !mode || dual || (microphone && !vocabulary),
  '用法 npm run speech:browser -- 音频.wav 标注.TextGrid [--microphone | --dual|--bridge [术语.txt]] [--stop-now]',
)
assert.ok(file && reference, '需要本机 WAV 和长格式 TextGrid')
const [media, annotation] = await Promise.all([stat(file), stat(reference)])
assert.ok(
  media.isFile() &&
    media.size <= 24 * 1024 * 1024 &&
    annotation.isFile() &&
    annotation.size <= 8 * 1024 * 1024,
  '需要 24 MB 以内的音频和 8 MB 以内的标注',
)
const [wav, grid, status] = await Promise.all([readFile(file), readFile(reference, 'utf8'), speechStatus()])
assert.ok(status.ready, '请先安装本机识别模型')
assert.ok(wav.toString('ascii', 0, 4) === 'RIFF' && wav.toString('ascii', 8, 12) === 'WAVE', '需要 WAV 音频')
const root = await mkdtemp(join(tmpdir(), 'soulstack-mic-replay-'))
process.env.SOULSTACK_MEETING_AUDIO_DIR = root
process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR = ''
let db
let browser,
  server,
  calls = 0,
  offDevice = 0,
  previews = 0,
  finals = 0,
  failures = 0
const denied = async () => {
  calls++
  throw Error('本机会议不能调用语音服务或 Agent')
}
let app
try {
  // Unlike the Web Audio injection used to isolate the models, this path
  // goes through the browser's own microphone processing and MediaRecorder.
  // Give the recorder a head start. Never expose the source name to Chrome.
  const input = join(root, 'microphone.wav')
  if (microphone) {
    const { ffmpegDir } = await mediaTools()
    assert.ok(ffmpegDir, '请先安装本机 FFmpeg')
    await promisify(execFile)(join(ffmpegDir, 'ffmpeg'), [
      '-nostdin',
      '-v',
      'error',
      ...audioInputFlags,
      '-f',
      'wav',
      '-i',
      resolve(file),
      '-t',
      String(301 + preroll),
      '-ac',
      '1',
      '-ar',
      '48000',
      '-af',
      'adelay=' + preroll * 1000 + ':all=1',
      '-c:a',
      'pcm_s16le',
      input,
    ])
  }
  db = await fixture()
  app = appFor(db.pool, {
    clientRoot: process.env.SS_TEST_DIST || undefined,
    voiceTranscribe: denied,
    model: denied,
    speechAgent: denied,
    meetingModel: denied,
    listModels: async () => [],
    voiceList: async () => [],
    permissions: async () => ({ status: 'denied' }),
    voicePermissions: async () => ({ status: 'denied' }),
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await launchChrome({
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream',
      ...(microphone ? ['--use-file-for-fake-audio-capture=' + input + '%noloop'] : []),
    ],
  })
  const page = await browser.newPage({
    locale: 'zh-CN',
    ...(microphone && { permissions: ['microphone'] }),
    viewport: { width: 1390, height: 920 },
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(25000)
  // Keep transport timings separate from the screen snapshots. The browser
  // hands us the end-to-end duration without copying any transcript or PCM.
  const delays = { preview: [], final: [] }
  page.on('requestfinished', (request) => {
    const url = new URL(request.url())
    if (url.pathname !== '/api/voice/transcribe' || !url.searchParams.has('caption')) return
    const ms = request.timing().responseEnd
    if (Number.isFinite(ms) && ms >= 0)
      delays[url.searchParams.has('partial') ? 'preview' : 'final'].push(Math.round(ms))
  })
  function latency(values) {
    if (!values.length) return { count: 0 }
    const sorted = [...values].sort((a, b) => a - b)
    const percentile = (p) => sorted[Math.ceil(p * sorted.length) - 1]
    return { count: values.length, p50: percentile(0.5), p95: percentile(0.95), max: sorted.at(-1) }
  }
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      offDevice++
      return route.abort()
    }
    if (url.pathname === '/api/voice/transcribe') {
      if (url.searchParams.get('engine') !== 'local' || !url.searchParams.has('caption')) {
        calls++
        return route.abort()
      }
      if (url.searchParams.has('partial')) previews++
      else finals++
    }
    return route.continue()
  })
  page.on('pageerror', () => failures++)
  await page.addInitScript(
    ({ dual, bridge, microphone, preroll }) => {
      window.speechAttempts = 0
      window.SpeechRecognition = window.webkitSpeechRecognition = class {
        constructor() {
          window.speechAttempts++
          throw Error('意外启动浏览器语音识别')
        }
      }
      let display, context, captureId
      if (bridge) {
        // Exercise the existing WebKit message path using the same PCM
        // packets sent by SystemAudio.swift. No tap or hardware is opened.
        const hook = {
          async postMessage({ action, id }) {
            if (action === 'start') captureId = id
            else if (action === 'stop') captureId = null
            else throw Error('意外的录音状态切换')
          },
        }
        window.webkit = { messageHandlers: { soulMeetingAudio: hook } }
      } else if (dual)
        navigator.mediaDevices.getDisplayMedia = async () => {
          context = new AudioContext()
          display = context.createMediaStreamDestination()
          await context.resume()
          return display.stream
        }
      const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        const ctx = context || new AudioContext()
        const dest = ctx.createMediaStreamDestination()
        await ctx.resume()
        let stream = dest.stream,
          startAt,
          device
        if (microphone) {
          // Fail before requesting a stream unless a specific fake device
          // was exposed. No default-device or hardware fallback.
          const fake = (await navigator.mediaDevices.enumerateDevices()).find(
            (d) => d.kind === 'audioinput' && /fake/i.test(d.label) && d.deviceId && d.deviceId !== 'default',
          )
          if (!fake) throw Error('未找到虚拟麦克风')
          stream = await getMedia({ audio: { ...constraints.audio, deviceId: { exact: fake.deviceId } } })
          startAt = ctx.currentTime + preroll
          const track = stream.getAudioTracks()[0]
          const { sampleRate, echoCancellation, autoGainControl, noiseSuppression, deviceId } =
            track.getSettings()
          if (deviceId !== fake.deviceId || !/fake/i.test(track.label)) {
            stream.getTracks().forEach((t) => t.stop())
            throw Error('虚拟麦克风不匹配')
          }
          device = { sampleRate, echoCancellation, autoGainControl, noiseSuppression, preroll }
        }
        window.testTracks = [...stream.getTracks(), ...(display?.stream.getTracks() || [])]
        window.replay = async ({ encoded, stopNow }) => {
          const audio = await ctx.decodeAudioData(
            Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).buffer,
          )
          if (audio.numberOfChannels !== (dual ? 2 : 1) || audio.duration > 300)
            throw Error('请使用不超过五分钟的 WAV，单路用单声道，双路用左右独立的双声道')
          const source = ctx.createBufferSource()
          source.buffer = audio
          if (dual) {
            const splitter = ctx.createChannelSplitter(2)
            source.connect(splitter)
            splitter.connect(dest, 0)
            if (!bridge) splitter.connect(display, 1)
          } else if (!microphone) source.connect(dest)
          let changes = 0,
            first = null,
            last = null
          const live = document.querySelector('.meeting-live-list')
          const snapshot = () =>
            Array.from(live.querySelectorAll('div:not(.meeting-provisional) > span'), (s) =>
              Array.from(s.childNodes)
                .filter((n) => n.nodeType === 3)
                .map((n) => n.textContent)
                .join('')
                .replace(/^(麦克风|系统声) · /u, ''),
            ).join('')
          const provisional = () => live.querySelector('.meeting-provisional > span')?.textContent || ''
          const timeline = []
          const start = startAt ?? ctx.currentTime + 0.1
          if (microphone && start <= ctx.currentTime) throw Error('录音未能在预留静音内启动，请重测')
          const began = performance.now() + (microphone ? (start - ctx.currentTime) * 1000 : 100)
          const elapsed = () => Math.round((ctx.currentTime - start) * 1000)
          const observer = new MutationObserver(() => {
            const text = snapshot() + provisional()
            if (text !== timeline.at(-1)?.text) timeline.push({ atMs: elapsed(), text })
            if (!live.querySelector('div > span')) return
            first ??= Math.round(performance.now() - began)
            last = Math.round(performance.now() - began)
            changes++
          })
          observer.observe(live, { childList: true, subtree: true, characterData: true })
          const done = new Promise((resolve) => {
            source.onended = () => resolve()
          })
          // Deliver 60 ms of the right channel only once that span has
          // elapsed, plus a fixed 70 ms event-loop delay. Repeated frames
          // must never be joined onto the microphone by the simulator.
          let relay = Promise.resolve()
          let packets = 0
          if (bridge) {
            if (!captureId) throw Error('没有启用系统声桥接')
            const signal = audio.getChannelData(1)
            const rate = audio.sampleRate
            const size = Math.round(0.06 * rate)
            relay = (async () => {
              for (let i = 0; i < signal.length; i += size) {
                const packet = signal.slice(i, i + size)
                const due = ((i + packet.length) / rate) * 1000 + 70
                while (elapsed() < due)
                  await new Promise((resolve) => setTimeout(resolve, Math.max(2, due - elapsed())))
                if (!captureId) throw Error('播放中断')
                const pcm = btoa(String.fromCharCode(...new Uint8Array(packet.buffer)))
                window.dispatchEvent(
                  new CustomEvent('soulstack:meeting-audio', { detail: { id: captureId, pcm, rate } }),
                )
                packets++
              }
            })()
          }
          if (microphone) {
            const deadline = began + audio.duration * 1000 + 15000
            while (elapsed() < audio.duration * 1000) {
              if (performance.now() > deadline) throw Error('虚拟麦克风测试的音频时钟停滞')
              await new Promise((resolve) => setTimeout(resolve, 20))
            }
          } else {
            source.start(start)
            await Promise.all([done, relay])
          }
          const immediate = snapshot()
          const visible = immediate + provisional()
          // Keep a fixed quiet tail identical in all comparisons, so that
          // latency is visible separately from errors in completed captions.
          if (!stopNow) await new Promise((resolve) => setTimeout(resolve, 10000))
          observer.disconnect()
          return {
            immediate,
            ...(bridge && { packets }),
            ...(device && { device }),
            visible,
            timeline,
            observedMs: elapsed(),
            final: snapshot(),
            durationMs: audio.duration * 1000,
            sampleRate: ctx.sampleRate,
            changes,
            first,
            tailMs: last === null ? null : Math.max(0, Math.round(last - audio.duration * 1000)),
          }
        }
        return stream
      }
    },
    { dual, bridge, microphone, preroll },
  )
  await page.goto(origin + '/#meetings')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('开始会议录音').click()
  const dialog = page.locator('[data-page-surface]')
  await dialog.getByLabel('会议主题').fill('本机录音链路复测')
  if (dual) {
    await dialog.getByLabel('录音来源').selectOption('both')
    await dialog.getByLabel('区分说话人').and(dialog.locator('select')).selectOption('2')
    if (vocabulary) {
      assert.ok((await stat(vocabulary)).size < 16384, '术语文件过大')
      const terms = await readFile(vocabulary, 'utf8')
      assert.ok(terms.length <= 2400)
      const advanced = dialog.locator('details.meeting-advanced')
      if (!(await advanced.evaluate((el) => el.open))) await advanced.locator('summary').click()
      await advanced.locator('textarea').fill(terms)
    }
  }
  const local = dialog.getByLabel('仅在本机处理这场会议')
  assert.ok(await local.isChecked(), '会议必须默认仅在本机处理')
  await dialog.locator('.consent-box input').check()
  await button('进入会议并准备录音').click()
  if (dual && !bridge) await button('选择音源并开始录音').click()
  await page.locator('.meeting-live-lines').waitFor()
  if (!microphone) await page.waitForTimeout(1500)
  const { immediate, visible, final, timeline, ...timing } = await page.evaluate((s) => window.replay(s), {
    encoded: wav.toString('base64'),
    stopNow,
  })
  if (microphone) assert.ok(timing.device?.sampleRate)
  if (bridge) assert.ok(timing.packets > 0)
  await button('停止并保存录音').click()
  const job = page.locator(
    '[data-job-status="done"], [data-job-status="failed"], [data-job-status="cancelled"]',
  )
  await job.waitFor({ timeout: 360000 })
  assert.equal(await job.getAttribute('data-job-status'), 'done')
  assert.ok(await page.evaluate(() => window.testTracks.every((t) => t.readyState === 'ended')))
  const { rows: segments } = await db.pool.query(
    'SELECT text, "startMs", "inputChannel" FROM meeting_segments ORDER BY ordinal',
  )
  assert.ok(segments.length && (stopNow || (final && finals > 0)))
  const channels = [...new Set(segments.map((s) => s.inputChannel))].filter(Boolean).sort()
  if (dual) assert.deepEqual(channels, ['mic', 'system'], '保存的双路录音应保留两路独立声音')
  const score = (text) => scoreText({ durationMs: timing.durationMs, segments: [{ startMs: 0, text }] }, grid)
  const saved = score(segments.map((s) => s.text).join(''))
  console.log(
    JSON.stringify({
      engine: status.engine,
      ...timing,
      previews,
      finals,
      responseMs: { preview: latency(delays.preview), final: latency(delays.final) },
      calls,
      offDevice,
      failures,
      channels,
      stopNow,
      visibleByDeadline: visibleByDeadline({ ...timing, changes: timeline }, grid),
      whenInputEnds: score(immediate),
      includingPreview: score(visible),
      live: score(final),
      saved,
    }),
  )
  assert.equal(await page.evaluate(() => window.speechAttempts), 0)
  assert.equal(calls, 0)
  assert.equal(offDevice, 0)
  assert.equal(failures, 0)
} finally {
  try {
    await browser?.close()
    await app?.locals.closeAgents()
    if (server) await server[Symbol.asyncDispose]()
  } finally {
    try {
      await db?.close()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
}
