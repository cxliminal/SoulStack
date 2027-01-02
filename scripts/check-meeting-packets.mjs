// A local test of the UI recorder with WebKit-style system packets. No devices.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { launchChrome } from './ui-browser.mjs'
const base = new URL('../', import.meta.url)
const origin = 'http://127.0.0.1:5178'
const playback = await launchChrome({
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream'],
})
const fail = []
try {
  const page = await playback.newPage({ serviceWorkers: 'block' })
  page.on('pageerror', (e) => fail.push(e.message))
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url())
    if (u.origin !== origin) return route.abort()
    if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    if (!/^\/(?:shared|client)\/[a-z-]+\.mjs$/.test(u.pathname)) return route.abort()
    const body = await readFile(new URL(u.pathname.slice(1), base), 'utf8')
    await route.fulfill({ contentType: 'application/javascript', body })
  })
  await page.goto(origin)
  for (const type of ['both', 'late', 'backlog', 'pause', 'quick', 'finish-paused', 'system', 'detached']) {
    const r = await page.evaluate(async (test) => {
      const source = test === 'system' ? 'system' : 'both'
      const { captureSources } = await import('/client/meeting-input.mjs')
      let token,
        device,
        calls = [],
        lost = 0,
        played = 0
      let lateLead = null
      let scheduledUntil = 0,
        overlap = 0
      const startPacket = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (scheduledUntil - args[0] > 0.0001) overlap++
        if (test === 'late' && played === 8) {
          if (this.context.currentTime <= scheduledUntil) throw Error('未制造出延迟')
          lateLead = Math.round((args[0] - this.context.currentTime) * 1000)
        }
        scheduledUntil = args[0] + this.buffer.duration
        played++
        return startPacket.apply(this, args)
      }
      const wait = (ms) => new Promise((res) => setTimeout(res, ms))
      const ctx = new AudioContext({ sampleRate: 48000 })
      await ctx.resume()
      navigator.mediaDevices.getUserMedia = async () => {
        device = ctx.createMediaStreamDestination()
        return device.stream
      }
      window.webkit = {
        messageHandlers: {
          soulMeetingAudio: {
            postMessage({ id, action }) {
              if (action === 'start') token = id
              if (token !== id) throw Error('unexpected session')
              calls.push(action)
              if (action === 'stop' && test === 'detached') throw Error('view closed')
              return Promise.resolve(true)
            },
          },
        },
      }
      const track = await captureSources({ source, onLost: () => lost++ })
      const recorder = new MediaRecorder(track.stream, { mimeType: 'audio/webm;codecs=opus' })
      const chunks = []
      const done = new Promise((resolve, reject) => {
        recorder.onstop = () => resolve()
        recorder.onerror = reject
        recorder.ondataavailable = (event) => {
          if (event.data.size) chunks.push(event.data)
        }
      })
      recorder.start(200)
      const rate = 48000
      const period = 60
      const size = (rate * period) / 1000
      let seed = 13456
      const emit = (amp) => {
        const input = Float32Array.from(
          { length: size },
          () => amp * ((seed = Math.imul(seed, 16807) >>> 0) / 4294967296 - 0.5),
        )
        const pcm = btoa(String.fromCharCode(...new Uint8Array(input.buffer)))
        window.dispatchEvent(new CustomEvent('soulstack:meeting-audio', { detail: { pcm, rate, id: token } }))
      }
      // A 360 ms microphone tone and the packet sequence start together.
      // A synchronized recording should preserve both, up to the same stop.
      const pairedClock = test === 'both' || test === 'late'
      if (pairedClock) await wait(360)
      const stimulus = ctx.currentTime + 0.08
      if (pairedClock) {
        const mic = ctx.createOscillator()
        const gain = ctx.createGain()
        gain.gain.value = 0.09
        mic.connect(gain).connect(device)
        mic.start(stimulus + 0.96)
        mic.stop(stimulus + 1.32)
      }
      const start = performance.now()
      for (let i = 0; i < 22; i++) {
        if (pairedClock) {
          // One blocked delivery, then the already collected packets arrive together.
          const due = stimulus + ((i + 1) * period + 40 + (test === 'late' && i === 8 ? 230 : 0)) / 1000
          while (ctx.currentTime < due) await wait(Math.max(2, (due - ctx.currentTime) * 1000))
        } else await wait(Math.max(0, start + (i + 1) * period - performance.now()))
        emit(i < 16 ? 0 : 0.14)
      }
      // A busy page can receive a burst of packets that the system
      // collected earlier. Their source intervals are still consecutive.
      const burst = test === 'backlog' ? 17 : 0
      for (let i = 0; i < burst; i++) emit(0.14)
      let muted,
        ignored,
        pauses = 0
      if (['pause', 'quick', 'finish-paused'].includes(test)) {
        const drain = track.pause(true, () => {
          pauses++
          recorder.pause()
        })
        muted = device.stream.getAudioTracks().every((t) => !t.enabled)
        const before = played
        emit(0.96)
        ignored = before === played
        if (test === 'pause') {
          await drain
          await wait(120)
          emit(0.96)
          ignored &&= before === played
        }
        if (test !== 'finish-paused') {
          track.pause(false)
          if (recorder.state === 'paused') recorder.resume()
          for (let i = 0; i < 6; i++) {
            await wait(period)
            emit(0)
          }
        }
      }
      const at = performance.now()
      const tail = track.finishInput()
      const released =
        calls.includes('stop') &&
        (!device || device.stream.getAudioTracks().every((t) => t.readyState === 'ended'))
      const accepted = played
      emit(0.96)
      await tail
      await track.finishInput()
      AudioBufferSourceNode.prototype.start = startPacket
      recorder.stop()
      await done
      track.cleanup()
      track.cleanup()
      const elapsed = Math.round(performance.now() - at)
      const audio = await ctx.decodeAudioData(await new Blob(chunks).arrayBuffer())
      const full = audio.getChannelData(audio.numberOfChannels - 1)
      const levels = []
      for (let i = 0; i + 480 <= full.length; i += 480) {
        levels.push(Math.sqrt(full.subarray(i, i + 480).reduce((s, z) => s + z * z, 0) / 480))
      }
      const near = audio.getChannelData(0)
      const first = (samples) => samples.findIndex((v) => Math.abs(v) > 0.035)
      const last = (samples) => samples.findLastIndex((v) => Math.abs(v) > 0.035)
      const ms = (samples) => Math.round((samples * 1000) / audio.sampleRate)
      const paired = pairedClock && {
        lag: ms(first(full) - first(near)),
        duration: ms(last(near) - first(near)),
      }
      await ctx.close()
      return {
        test,
        source,
        accepted,
        paired,
        lateLead,
        afterStop: played - accepted,
        overlap,
        expectedMs: (6 + burst) * period,
        detectedMs: 10 * levels.filter((n) => n > 0.01).length,
        highestRms: +Math.max(...levels).toFixed(4),
        recordedMs: Math.round(audio.duration * 1000),
        elapsed,
        muted,
        pauses,
        ignored,
        released,
        calls,
        lost,
      }
    }, type)
    console.log(JSON.stringify(r))
    assert.equal(r.lost, 0)
    if (type === 'both') {
      assert.ok(Math.abs(r.paired.duration - 360) < 65, '停录前的麦克风末段应完整写入')
      assert.ok(Math.abs(r.paired.lag) < 90, '同时发声的两路录音必须同步')
    }
    if (type === 'late') {
      assert.ok(r.lateLead >= -5 && r.lateLead <= 30, '迟到的音频不应再次增加整段缓冲延迟')
      assert.ok(Math.abs(r.paired.duration - 360) < 65, '传输延迟后仍要保留麦克风末段')
      assert.ok(Math.abs(r.paired.lag) < 180, '迟到一次后两轨不应持续错开')
    }
    const paused = ['pause', 'quick', 'finish-paused'].includes(type)
    const resumed = paused && type !== 'finish-paused'
    const controls = paused ? (resumed ? ['pause', 'resume'] : ['pause']) : []
    assert.deepEqual(r.calls, ['start', ...controls, 'stop'])
    assert.equal(r.pauses, type === 'pause' ? 1 : 0)
    if (paused) {
      assert.ok(r.muted, '暂停时必须立即禁用麦克风')
      assert.ok(r.ignored, '暂停期间不能排入任何新声音')
    }
    assert.ok(r.highestRms < 0.085, '收到停止信号后的包不能写进原音')
    assert.equal(r.overlap, 0, '传输阻塞后迟到的系统声不能互相覆盖')
    assert.equal(r.accepted, type === 'backlog' ? 39 : resumed ? 28 : 22)
    assert.equal(r.afterStop, 0)
    assert.ok(r.released, '停录时必须立即关闭两个实际输入')
    assert.ok(r.elapsed < (type === 'backlog' ? 1900 : 1150))
    assert.ok(Math.abs(r.detectedMs - r.expectedMs) <= 30, '已收到的末尾音频应完整写入')
  }
  assert.deepEqual(fail, [])
} finally {
  await playback.close()
}
