import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareMicrophone, liveEcho } from '../shared/meeting-echo.mjs'

const cleanMicrophone = (mic, system) => prepareMicrophone(mic, system).samples
const seconds = 16000
// Two independent, deterministic, band-limited random sequences. The
// microphone is sometimes quiet and sometimes speaks over system audio.
function fixture(lag, gain = 0.4) {
  let seed = 39
  const random = () => ((seed = Math.imul(48271, seed) >>> 0) / 4294967296 - 0.5) * 18000
  const far = new Int16Array(5 * seconds)
  const near = new Int16Array(far.length)
  for (let i = 0; i < far.length; i++) {
    far[i] = random() * 0.45 + (far[i - 1] || 0) * 0.55
    if (i > 2 * seconds && i < 4 * seconds) near[i] = random() * 0.28 + (near[i - 1] || 0) * 0.6
  }
  const mic = near.map((x, i) =>
    Math.round(x + gain * (far[i - lag] || 0) + gain * 0.15 * (far[i - lag - 37] || 0)),
  )
  return { near, far, mic }
}
const error = (signal, truth, start, end) =>
  signal.slice(start, end).reduce((s, x, i) => s + (x - truth[i + start]) ** 2, 0)

test('只减去两条输入中延迟稳定、波形相关的声音，近端插话和原始两轨不变', () => {
  for (const lag of [0, 957, -852, 3618]) {
    const { near, far, mic } = fixture(lag)
    const snapshot = [mic.slice(), far.slice()]
    const filtered = cleanMicrophone(mic, far)
    assert.deepEqual([mic, far], snapshot)
    for (const [a, b] of [
      [1, 2],
      [2, 4],
    ]) {
      const before = error(mic, near, a * seconds, b * seconds)
      const after = error(filtered, near, a * seconds, b * seconds)
      assert.ok(after < before * 0.02, 'lag ' + lag + ' residual ' + after / before)
    }
    const floats = (x) => Float32Array.from(x, (s) => s / 32768)
    const wav = cleanMicrophone(floats(mic), floats(far))
    assert.ok(
      error(wav, floats(near), seconds, 4 * seconds) <
        error(floats(mic), floats(near), seconds, 4 * seconds) * 0.02,
    )
  }
})

test('无回声、无参考、单一周期音和不相关的同音量波形全部保持原样', () => {
  const { near, far } = fixture(0)
  const tone = far.map((_, i) => Math.round(5000 * Math.sin((Math.PI * i) / 16)))
  for (const [a, b] of [
    [near, far],
    [far, near],
    [far, tone],
    [tone, tone],
    [near, new Int16Array(near.length)],
  ])
    assert.deepEqual(cleanMicrophone(a, b), a)
})

test('实时回声过滤遵循采样时间，保留切句时回退的尾音，单路停顿不阻塞另一端', () => {
  const { near, mic, far } = fixture(956)
  const tracker = liveEcho(16000)
  for (let i = 0; i < mic.length; i += 320) {
    for (const index of i % 640 ? [0, 1] : [1, 0]) tracker.push(index, (index ? far : mic).slice(i, i + 320))
  }
  const frame = { samples: mic.slice(seconds, 4 * seconds), carryMs: 1000 }
  tracker.correct(frame)
  assert.ok(
    error(frame.samples, near.slice(seconds), 0, 3 * seconds) < error(mic, near, seconds, 4 * seconds) * 0.02,
  )
  const original = mic.slice()
  const fresh = liveEcho(16000)
  for (let i = 0; i < mic.length; i += 320) fresh.push(0, mic.subarray(i, i + 320))
  fresh.correct({ samples: mic })
  assert.deepEqual(mic, original)
})

test('有损回录的低电平残音只在语音检测中减弱，识别仍能听到原音量的轻声插话', () => {
  const { far, mic, near } = fixture(950)
  let seed = 39
  for (let i = 0; i < mic.length; i++)
    mic[i] += ((seed = Math.imul(seed, 48271) >>> 0) / 4294967296 - 0.5) * 280
  const before = mic.slice()
  const { samples, detector } = prepareMicrophone(mic, far)
  const quiet = (clip) => error(clip, near, seconds, 2 * seconds)
  assert.ok(quiet(detector) < quiet(samples) * 0.1)
  assert.ok(quiet(samples) > 0)
  assert.ok(
    error(samples, near, 2 * seconds, 4 * seconds) < error(mic, near, 2 * seconds, 4 * seconds) * 0.03,
  )
  assert.deepEqual(mic, before)
  const isolated = prepareMicrophone(near, far)
  assert.equal(isolated.samples, near)
  assert.equal(isolated.detector, near)
})

test('系统声缓冲到达较晚，先录入的回声也能消除，远端抢话保留原声', () => {
  for (const lag of [-0.21, -0.28, 0.06, 0.2]) {
    const { near, mic, far } = fixture(Math.round(seconds * lag))
    const a = mic.slice(),
      b = far.slice()
    const live = liveEcho(16000)
    for (let i = 0; i < mic.length; i += 320) {
      live.push(0, mic.subarray(i, i + 320))
      live.push(1, far.subarray(i, i + 320))
    }
    const frame = mic.slice()
    live.correct({ samples: frame })
    for (const clean of [frame, cleanMicrophone(mic, far)]) {
      const end = mic.length - Math.max(0, Math.ceil(-lag * seconds)) - 40
      const begin = Math.round(seconds * 0.7)
      assert.ok(error(clean, near, begin, end) < error(mic, near, begin, end) * 0.01, String(lag))
    }
    assert.deepEqual(mic, a)
    assert.deepEqual(far, b)
  }
})

test('只把已经验证的回声用于句尾，不能挪用未到达的参考帧或改变后续识别', () => {
  const { far, mic, near } = fixture(-3200)
  const tracker = liveEcho(16000)
  const control = liveEcho(16000)
  const stop = seconds * 2
  for (let i = 0; i < mic.length; i += 320) {
    for (const item of [tracker, control]) {
      item.push(0, mic.subarray(i, i + 320))
      item.push(1, far.subarray(i, i + 320))
    }
    if (i + 320 !== stop) continue
    const start = stop - 5120
    const view = mic.slice(start, stop)
    tracker.correct({ samples: view })
    assert.deepEqual(view.slice(-3160), mic.slice(stop - 3160, stop))
    assert.ok(error(view, near.slice(start), 0, 1700) < error(mic, near, start, start + 1700) * 0.01)
  }
  const x = mic.slice(),
    y = mic.slice()
  tracker.correct({ samples: x })
  control.correct({ samples: y })
  assert.deepEqual(x, y)
})

function playback(lag, interjection, drift = 0) {
  const { far } = fixture(0)
  let seed = 19
  const clean = new Int16Array(far.length)
  const noise = () => ((seed = Math.imul(1664525, seed) >>> 0) / 4294967296 - 0.5) * 32
  const mic = far.map((_, i) => {
    const offset = i - lag - (i * drift) / 1000000
    const p = Math.floor(offset)
    const echo = (far[p] || 0) * (1 - offset + p) + (far[p + 1] || 0) * (offset - p)
    clean[i] = interjection?.(i) || 0
    return Math.round(0.38 * echo + clean[i] + noise())
  })
  const snapshot = [mic.slice(), far.slice()]
  const tracker = liveEcho(16000)
  for (let i = 0; i < mic.length; i += 320) {
    tracker.push(0, mic.subarray(i, i + 320))
    tracker.push(1, far.subarray(i, i + 320))
  }
  const samples = mic.slice()
  const skip = tracker.correct({ samples, event: 'final' })
  assert.deepEqual([mic, far], snapshot)
  return { clean, mic, samples, skip, tracker }
}

test('已确认的系统声不重复成行，只有音量低或没有参考声时正常识别', () => {
  for (const lag of [-3300, 920]) {
    const { skip, samples, mic, clean } = playback(lag)
    assert.equal(skip, true)
    assert.ok(error(samples, clean, 0, samples.length) < error(mic, clean, 0, mic.length) * 0.01)
  }
  const tracker = liveEcho(16000)
  const { far } = fixture(0)
  const quiet = far.map((x) => x / 30)
  for (let i = 0; i < far.length; i += 320) {
    tracker.push(0, quiet.subarray(i, i + 320))
    tracker.push(1, new Int16Array(320))
  }
  const copy = quiet.slice()
  assert.ok(!tracker.correct({ samples: copy, event: 'final' }))
  assert.deepEqual(copy, quiet)
})

test('远端全程讲话时保留短而轻的近端音节，且不拿尚未校正的尾音判断定稿为回声', () => {
  const start = Math.floor(2.2 * seconds)
  const end = start + 3200
  const soft = (i) =>
    i < start || i >= end
      ? 0
      : Math.round(
          72 * Math.sin((i * Math.PI * 2 * 300) / seconds) + 38 * Math.sin((i * Math.PI * 2 * 900) / seconds),
        )
  const { skip, samples, mic, clean } = playback(-3200, soft)
  assert.equal(skip, false)
  assert.ok(error(samples, clean, start, end) < error(mic, clean, start, end) * 0.002)
  const tail = playback(-3200, (i) => (i >= 5 * seconds - 2800 ? Math.round(900 * Math.sin(i / 6)) : 0))
  assert.equal(tail.skip, false)
  assert.deepEqual(tail.samples.slice(-2600), tail.mic.slice(-2600))
})

test('时钟有轻微偏差时持续校正延迟，不抹掉同一时刻的本地发言', () => {
  const { near } = fixture(0)
  const { samples, clean, mic, skip } = playback(-2153, (i) => near[i], 65)
  assert.equal(skip, false)
  assert.ok(error(samples, clean, seconds, 4 * seconds) < error(mic, clean, seconds, 4 * seconds) * 0.4)
  assert.ok(
    error(samples, clean, 4.55 * seconds, 4.85 * seconds) <
      error(mic, clean, 4.55 * seconds, 4.85 * seconds) * 0.05,
  )
})

test('系统声短暂停滞再继续，重新锁定晚到的参考，双路原音和轻声打断保留', () => {
  const { far } = fixture(0)
  const late = new Int16Array(far.length)
  const near = new Int16Array(far.length)
  for (let i = 0; i < far.length; i++) {
    const j = i + (i < 1.4 * seconds ? 3400 : 11350)
    if (j < late.length) late[j] = far[i]
    if (i > 3 * seconds && i < 3.45 * seconds) near[i] = Math.round(190 * Math.sin(i * 0.164))
  }
  const mic = far.map((x, i) => Math.round(x * 0.34 + near[i]))
  const tracker = liveEcho(16000)
  const original = [mic.slice(), late.slice()]
  for (let i = 0; i < mic.length; i += 320) {
    tracker.push(0, mic.slice(i, i + 320))
    tracker.push(1, late.slice(i, i + 320))
  }
  const frame = { samples: mic.slice(), event: 'final' }
  assert.ok(!tracker.correct(frame))
  for (const cleaned of [frame.samples, cleanMicrophone(mic, late)]) {
    const start = 2.2 * seconds,
      end = 4 * seconds
    assert.ok(error(cleaned, near, start, end) < error(mic, near, start, end) * 0.001)
  }
  assert.deepEqual([mic, late], original)
})

test('麦克风前段只有扬声器声音时以本地插话为字幕起点，不剪掉开头音频', () => {
  const { far, mic, near } = fixture(-3591)
  const echo = liveEcho(16000)
  for (let i = 0; i < mic.length; i += 320) {
    echo.push(0, mic.slice(i, i + 320))
    echo.push(1, far.slice(i, i + 320))
  }
  const frame = { samples: mic.slice(), event: 'final', duration: 5000 }
  assert.ok(!echo.correct(frame))
  assert.equal(frame.samples.length, 5000 * 16)
  assert.ok(frame.leadingMs >= 1200 && frame.leadingMs <= 2000)
  assert.ok(error(frame.samples, near, seconds, 4 * seconds) < error(mic, near, seconds, 4 * seconds) * 0.02)
  const clean = { samples: near.slice(), event: 'final', duration: 5000 }
  liveEcho(16000).correct(clean)
  assert.equal(clean.leadingMs, undefined)
})

test('系统声晚到超过停顿时只暂缓麦克风定稿，停止录音会立即交还尚无参考的原音', async () => {
  for (const cancel of [false, true]) {
    const { far } = fixture(0)
    const mic = far.map((v, i) => (i < seconds * 2 ? Math.round(v * 0.32) : 0))
    const late = far.map((v, i) => (i >= 11440 ? far[i - 11440] : 0))
    const tracker = liveEcho(16000)
    let marker
    const feed = (from, to) => {
      for (let i = from; i < to; i += 320) {
        tracker.push(0, mic.slice(i, i + 320))
        tracker.push(1, late.slice(i, i + 320))
      }
    }
    const end = seconds * 2 + 16 * 620
    feed(0, end)
    const frame = { samples: mic.slice(0, end), event: 'final', quiet: 620, duration: end / 16 }
    const wait = tracker.complete(frame)
    assert.ok(wait instanceof Promise)
    wait.then((value) => {
      marker = value
    })
    await Promise.resolve()
    assert.equal(marker, undefined)
    if (cancel) tracker.drain()
    else feed(end, end + 16 * 240)
    assert.equal(!!(await wait), !cancel)
    if (cancel) assert.deepEqual(frame.samples.slice(31_000, 32_000), mic.slice(31_000, 32_000))
    tracker.drain()
  }
})
test('只在同一句内校准晚到的系统声时间，两个音源没有关联时不平移字幕', () => {
  const { mic, far, near } = fixture(-10368)
  for (const [input, source, expected] of [
    [mic, far, 648],
    [near, far, 0],
    [far, mic, 0],
  ]) {
    const receiver = liveEcho(16000)
    for (let i = 0; i < far.length; i += 320) {
      receiver.push(0, input.slice(i, i + 320))
      receiver.push(1, source.slice(i, i + 320))
    }
    const result = receiver.playbackLead({ samples: source })
    assert.ok(Math.abs(result - expected) <= 1)
    for (let i = 0; i < far.length; i += 320) {
      receiver.push(0, near.slice(i, i + 320))
      receiver.push(1, far.slice(i, i + 320))
    }
    assert.equal(receiver.playbackLead({ samples: far.slice(16000) }), 0)
  }
})

test('宽延迟搜索与逐样本内积一致，包括静音、相反极性和边缘偏移', async () => {
  const { correlations } = await import('../shared/meeting-correlation.mjs')
  const { near, far } = fixture(211)
  for (const [input, reference] of [
    [new Float32Array([2, -3, 1]), new Float32Array([-2, 3, -1, 0, 2, -3, 1])],
    [near.subarray(0, 640), far.subarray(0, 5120)],
    [far.subarray(7, 647), new Float32Array(5120)],
    [far.subarray(110, 750), far.subarray(0, 5120)],
    [near.subarray(40000, 40640), far.subarray(0, 5120)],
  ]) {
    const saved = [input.slice(), reference.slice()]
    const scores = correlations(input, reference)
    assert.equal(scores.length, reference.length - input.length + 1)
    for (let j = 0; j < scores.length; j++) {
      let expected = 0
      for (let k = 0; k < input.length; k++) expected += input[k] * reference[k + j]
      assert.ok(Math.abs(scores[j] - expected) <= 0.0001, j)
    }
    assert.deepEqual([input, reference], saved)
  }
})
