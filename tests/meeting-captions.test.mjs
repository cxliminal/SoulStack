import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { localCaptions } from '../client/meeting-input.mjs'

async function capture(t, { separateInputs = false, response, precision = false, queuedMs = 0 } = {}) {
  const calls = [],
    lines = [],
    partials = [],
    warnings = [],
    ports = []
  const old = globalThis.AudioWorkletNode
  globalThis.AudioWorkletNode = class {
    constructor(_ctx, _name, options) {
      assert.equal(!!options.processorOptions.separateInputs, separateInputs)
      ports.push((this.port = {}))
    }
    disconnect() {}
  }
  t.after(() => {
    if (!old) delete globalThis.AudioWorkletNode
    else globalThis.AudioWorkletNode = old
  })
  let clock = 0
  t.mock.method(globalThis, 'fetch', async (url, { body, signal }) => {
    const params = new URL(url, 'http://localhost').searchParams
    const call = { params, ms: (body.get('audio').size - 44) / 32, signal, terms: body.get('terms') }
    calls.push(call)
    return Response.json({ text: (await response?.(call)) ?? '测试会议' })
  })
  const node = { connect() {}, disconnect() {} }
  const session = await localCaptions(
    {
      audioWorklet: { addModule: async () => {} },
      get currentTime() {
        return (clock + queuedMs) / 1000
      },
    },
    node,
    {
      language: 'zh-en',
      terms: '测试会议=项目例会',
      separateInputs,
      precision,
      elapsed: () => clock + queuedMs,
      onPartial: (s) => partials.push(s),
      onLine: (s) => lines.push(s),
      onWarning: (s) => warnings.push(s),
    },
  )
  t.after(() => session.stop())
  const pending = []
  const deliver = () => {
    for (const data of pending.splice(0)) ports[0].onmessage?.({ data })
  }
  function feed(count, silence = false, lanes = [0], defer = false) {
    for (let i = 0; i < count; i++) {
      clock += 20
      function frame(lane) {
        const level = silence || !lanes.includes(lane) ? 0 : i % 2 ? 2000 : 6000
        return {
          pcm: Int16Array.from({ length: 320 }, (_, j) => Math.round(level * Math.sin((Math.PI * j) / 16))),
          rms: level / 32768,
        }
      }
      const data = frame(0)
      data.audioTime = clock / 1000
      if (separateInputs) data.system = frame(1)
      if (defer) pending.push(data)
      else ports[0].onmessage?.({ data })
    }
  }
  return { session, feed, deliver, calls, lines, partials, warnings, ports }
}

test('结束采集排空最后半句，重复结束不重复提交，取消则立即作废', async (t) => {
  const { session, feed, calls, lines, ports } = await capture(t)
  feed(26)
  await Promise.all([session.finish(), session.finish()])
  assert.equal(ports[0].onmessage, null)
  assert.deepEqual(
    calls.map((c) => c.ms),
    [520],
  )
  assert.ok(calls[0].params.get('caption') && calls[0].params.get('engine') === 'local')
  assert.equal(lines[0].startMs, 0)
  assert.equal(lines[0].text, '项目例会')
})

test('精听较慢时按原顺序排空七句，预览不能盖住定稿', async (t) => {
  const delayed = Promise.withResolvers()
  const { session, feed, calls, lines, partials } = await capture(t, {
    response: (call) => (call.params.has('partial') ? delayed.promise : '测试会议'),
  })
  for (let i = 0; i < 7; i++) {
    feed(52)
    feed(35, true)
  }
  const done = session.finish()
  delayed.resolve('旧的预览')
  await done
  await setImmediate()
  assert.equal(lines.length, 7)
  assert.ok(lines.every((s, i) => !i || s.startMs > lines[i - 1].startMs))
  assert.ok(calls.every((c) => c.params.get('engine') === 'local'))
  assert.ok(!partials.includes('旧的预览'))
})

test('双路字幕按收音时间排序，渲染队列积压不会推迟音频位置', async (t) => {
  const { session, feed, lines, calls } = await capture(t, { separateInputs: true, queuedMs: 900 })
  feed(50, false, [0, 1])
  feed(35, true)
  await session.finish()
  assert.equal(lines.length, 2)
  const final = calls.filter((c) => !c.params.has('partial'))
  assert.equal(final.length, 2)
  for (const [i, row] of lines.entries()) {
    assert.equal(row.startMs, 0)
    assert.equal(row.endMs, final[i].ms)
  }
})

test('双路同时说话各自分句，暂停与继续不会跨音轨合并', async (t) => {
  const { session, feed, lines, ports } = await capture(t, { separateInputs: true })
  assert.equal(ports.length, 1)
  feed(30, false, [0, 1])
  session.pause(true)
  feed(30, false, [0, 1])
  session.pause(false)
  feed(25, false, [1])
  await session.finish()
  assert.deepEqual(
    lines.map((s) => [s.inputChannel, s.startMs]),
    [
      ['mic', 0],
      ['system', 0],
      ['system', 1200],
    ],
  )
})

test('取消采集后旧请求即便完成也不再写入字幕', async (t) => {
  const delayed = Promise.withResolvers()
  const { session, feed, lines, calls } = await capture(t, { response: () => delayed.promise })
  feed(23)
  session.pause(true)
  await setImmediate()
  session.stop()
  delayed.resolve('滞后字幕')
  await setImmediate()
  assert.ok(calls.at(-1).signal.aborted)
  assert.equal(lines.length, 0)
})

test('高精度字幕先出快速预览，再增量复听，停顿后换编号并独立定稿', async (t) => {
  const { session, feed, calls } = await capture(t, { precision: true })
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 5; j++) {
      feed(43)
      await setImmediate()
    }
    feed(35, true)
    await setImmediate()
  }
  await session.finish()
  const refined = calls.filter((c) => c.params.has('stream') && c.params.has('partial'))
  const finals = calls.filter((c) => !c.params.has('partial'))
  assert.ok(calls[0].params.has('partial') && !calls[0].params.has('stream'))
  assert.equal(refined.length, 4)
  assert.equal(finals.length, 2)
  assert.ok(refined.every((r) => r.terms === '测试会议=项目例会'))
  const ids = [...new Set(refined.map((r) => r.params.get('stream')))]
  assert.equal(ids.length, 2)
  assert.deepEqual(
    finals.map((r) => r.params.get('stream')),
    ids,
  )
})

test('快速模式只发快速预览，双路高精度会话各自独立', async (t) => {
  const { session, feed, calls } = await capture(t, { separateInputs: true, precision: true })
  for (let i = 0; i < 3; i++) {
    feed(43, false, [0, 1])
    await setImmediate()
  }
  await session.finish()
  const ids = calls
    .filter((r) => r.params.has('partial') && r.params.has('stream'))
    .map((r) => r.params.get('stream'))
  assert.equal(new Set(ids).size, 2)
})

test('句末复听期间保留已显示的预览，定稿到达后只清空对应音轨', async (t) => {
  const final = Promise.withResolvers()
  const { feed, partials, lines, session } = await capture(t, {
    separateInputs: true,
    response: (call) => (call.params.has('partial') ? '正在识别' : final.promise),
  })
  feed(44, false, [0, 1])
  await setImmediate()
  assert.equal(partials.at(-1), '正在识别 · 正在识别')
  feed(32, false, [1]) // The microphone rests while remote speech continues.
  await setImmediate()
  assert.equal(partials.at(-1), '正在识别 · 正在识别')
  final.resolve('正式字幕')
  await setImmediate()
  assert.equal(lines[0].text, '正式字幕')
  assert.equal(partials.at(-1), '正在识别')
  await session.finish()
  assert.equal(partials.at(-1), '')
})

test('会议采样抑制高频折叠，保留人声频段，分块后每秒仍是 50 帧', async () => {
  const { readFile } = await import('node:fs/promises')
  const { runInNewContext } = await import('node:vm')
  const script = await readFile(new URL('../public/pcm-worklet.js', import.meta.url), 'utf8')
  function tone(sampleRate, frequency) {
    const frames = []
    let processor
    runInNewContext(script, {
      currentTime: 0,
      sampleRate,
      AudioWorkletProcessor: class {
        port = { postMessage: (data) => frames.push(data) }
      },
      registerProcessor: (_, Type) => {
        processor = new Type({ processorOptions: { meeting: true } })
      },
    })
    for (let offset = 0; offset < sampleRate; offset += 128) {
      const count = Math.min(128, sampleRate - offset)
      const samples = Float32Array.from(
        { length: count },
        (_, i) => 0.4 * Math.sin((2 * Math.PI * frequency * (offset + i)) / sampleRate),
      )
      processor.process([[samples]])
    }
    assert.equal(frames.length, 50)
    assert.ok(frames.every((f) => f.pcm.length === 320 && Number.isFinite(f.rms)))
    return Math.max(...frames.slice(1).map((f) => f.rms)) / (0.4 / Math.SQRT2)
  }
  for (const rate of [44100, 48000, 96000]) {
    assert.ok(tone(rate, 11000) < 0.01)
    assert.ok(Math.abs(tone(rate, 6300) - 1) < 0.025)
    assert.ok(Math.abs(tone(rate, 300) - 1) < 0.01)
  }
})

test('有背景声的开头保持快速识别，等第一句真的出现后再启动高精度预览', async (t) => {
  let attempts = 0
  const { session, calls, feed, partials } = await capture(t, {
    precision: true,
    response: () => (++attempts < 3 ? '' : '开始讨论'),
  })
  for (let i = 0; i < 4; i++) {
    feed(43)
    await setImmediate()
  }
  assert.equal(partials[0], '开始讨论')
  assert.deepEqual(
    calls.map((r) => r.params.has('stream')),
    [false, false, false, true],
  )
  await session.finish()
})

test('上一句仍在复听时下一句能先显示，两句内容相同也不能被旧结果清掉', async (t) => {
  const delayed = Promise.withResolvers()
  const { session, calls, lines, feed, partials } = await capture(t, {
    precision: true,
    response: (r) => (r.params.has('partial') ? '相同句子' : delayed.promise),
  })
  feed(43)
  await setImmediate()
  feed(32, true)
  await setImmediate()
  feed(43)
  await setImmediate()
  assert.equal(calls.filter((r) => r.params.has('partial')).length, 2)
  delayed.resolve('第一句')
  await setImmediate()
  assert.equal(lines[0].text, '第一句')
  assert.equal(partials.at(-1), '相同句子')
  await session.finish()
})

test('同一音轨开始下一句时保留待定文字，复听完成后仅替换对应句', async (t) => {
  const delayed = Promise.withResolvers()
  const { session, feed, calls, lines, partials } = await capture(t, {
    precision: true,
    response: (r) => {
      if (!r.params.has('partial')) return delayed.promise
      return calls.length === 1 ? '上句待定' : '下句开始'
    },
  })
  feed(43)
  await setImmediate()
  feed(32, true)
  await setImmediate()
  feed(43)
  await setImmediate()
  assert.equal(partials.at(-1), '上句待定 · 下句开始')
  feed(43)
  await setImmediate()
  assert.ok(calls.at(-1).params.has('stream'))
  delayed.resolve('上句定稿')
  await setImmediate()
  assert.equal(lines[0].text, '上句定稿')
  assert.equal(partials.at(-1), '下句开始')
  await session.finish()
  assert.equal(partials.at(-1), '')
})

test('临近连续发言上限时给定稿留出一个预览间隔，不重复复听同一段长音频', async (t) => {
  const { session, calls, feed, lines } = await capture(t, { precision: true })
  for (let i = 0; i < 18; i++) {
    feed(43)
    await setImmediate()
  }
  const previews = calls.filter((c) => c.params.has('partial'))
  assert.ok(previews.at(-1).ms >= 12000)
  assert.ok(previews.every((c) => c.ms <= 14400))
  feed(26)
  await session.finish()
  assert.equal(lines.length, 1)
  assert.equal(calls.at(-1).ms, 16000)
  assert.equal(calls.at(-1).params.has('partial'), false)
})

test('停顿回切落在半帧位置后，下一句仍不超过会议精听长度上限', async () => {
  const { VoiceActivity, meetingGate } = await import('../shared/voice-activity.mjs')
  const gate = new VoiceActivity()
  const audio = Int16Array.from({ length: 1600 * 320 }, (_, i) =>
    Math.abs(i - 229280) < 490 ? 10 : i >= 1490 * 320 ? 0 : i % 640 < 320 ? 3700 : 6500,
  )
  let offset = 0
  const lengths = []
  for (let i = 0; i < audio.length; i += 320) {
    const pcm = audio.subarray(i, i + 320)
    const rms = Math.sqrt(pcm.reduce((n, s) => n + s * s, 0) / 320) / 32768
    const line = gate.push({ pcm, rms }, { ...meetingGate, highpass: false })
    if (line?.event !== 'final') continue
    lengths.push(line.duration)
    assert.deepEqual(line.samples, audio.subarray(offset, offset + line.samples.length))
    offset += line.samples.length
  }
  assert.equal(lengths.length, 2)
  assert.equal(lengths[0] % 20, 10)
  assert.ok(lengths.every((n) => n <= meetingGate.maximum))
  assert.ok(audio.subarray(offset).every((v) => v === 0))
})

test('会议高通连续跨帧，压低低频噪声，不改变原音、时间轴或其他音轨', async () => {
  const { createMeetingFilter } = await import('../shared/voice-activity.mjs')
  for (const hz of [20, 600]) {
    const pcm = Int16Array.from({ length: 16000 }, (_, i) =>
      Math.round(8000 * Math.sin((2 * Math.PI * hz * i) / 16000)),
    )
    const original = pcm.slice()
    const expected = createMeetingFilter()(pcm)
    const process = createMeetingFilter()
    const other = createMeetingFilter()
    for (let i = 0; i < pcm.length; i += 320) {
      const frame = process(pcm.subarray(i, i + 320))
      assert.deepEqual(frame.pcm, expected.pcm.subarray(i, i + 320))
      assert.equal(other(new Int16Array(320)).rms, 0)
    }
    assert.deepEqual(pcm, original)
    if (hz === 20) assert.ok(expected.rms < 0.02)
    else assert.ok(expected.rms > 0.17 && expected.rms < 0.18)
  }
})

test('停顿后才到的预览仅能填入原句，和下一句分开，整句到达后移除', async (t) => {
  const second = Promise.withResolvers()
  const final = Promise.withResolvers()
  const { session, feed, calls, partials, lines } = await capture(t, {
    precision: true,
    response: ({ params }) => {
      if (!params.has('partial')) return final.promise
      if (params.has('stream')) return second.promise
      return calls.length === 1 ? '上句开头' : '下句开头'
    },
  })
  feed(43)
  await setImmediate()
  feed(43)
  await setImmediate()
  feed(32, true)
  await setImmediate()
  feed(43)
  await setImmediate()
  assert.equal(partials.at(-1), '上句开头 · 下句开头')
  second.resolve('上句最新预览')
  await setImmediate()
  assert.equal(partials.at(-1), '上句最新预览 · 下句开头')
  assert.equal(lines.length, 0)
  final.resolve('上句整句')
  await setImmediate()
  assert.equal(partials.at(-1), '下句开头')
  assert.equal(lines[0].text, '上句整句')
  await session.finish()
})

test('整句先到或暂停后绝不重放未返回的预览', async (t) => {
  for (const pause of [true, false]) {
    const late = Promise.withResolvers()
    const { session, feed, lines, partials } = await capture(t, {
      response: ({ params }) => (params.has('partial') ? late.promise : '已完成'),
    })
    feed(43)
    await setImmediate()
    if (pause) session.pause(true)
    else feed(32, true)
    await setImmediate()
    assert.equal(lines.length, 1)
    if (pause) session.pause(false)
    late.resolve('迟到')
    await setImmediate()
    assert.ok(!partials.some((s) => s.includes('迟到')))
    await session.finish()
  }
})

test('五秒以上单路长句更频繁更新，双路和普通识别保持各自节奏', async (t) => {
  for (const mode of [{ precision: true }, { precision: false }, { precision: true, separateInputs: true }]) {
    const { session, feed, calls } = await capture(t, mode)
    for (let i = 0; i < 27; i++) {
      feed(23)
      await setImmediate()
    }
    const long = calls.filter((q) => q.params.has('partial') && q.ms > 5500)
    const intervals = long.slice(1).map((q, i) => q.ms - long[i].ms)
    assert.ok(intervals.length >= 2)
    if (mode.precision && !mode.separateInputs) {
      assert.ok(intervals.every((d) => d >= 880 && d <= 960))
      assert.ok(long.every((q) => q.params.has('stream')))
    } else if (mode.precision) {
      assert.ok(intervals.every((d) => d >= 1600))
    } else assert.ok(long.every((q) => !q.params.has('stream')))
    await session.finish()
  }
})

test('麦克风和系统声在同一个采样时钟发出，单独缺声补零，单路保持原样', async () => {
  const { readFile } = await import('node:fs/promises')
  const { runInNewContext } = await import('node:vm')
  const script = await readFile(new URL('../public/pcm-worklet.js', import.meta.url), 'utf8')
  for (const sampleRate of [8000, 16000, 44100, 48000, 96000]) {
    let Processor,
      offset = 0
    runInNewContext(script, {
      get currentTime() {
        return offset / sampleRate
      },
      sampleRate,
      AudioWorkletProcessor: class {
        port = { postMessage: (frame, transfer) => this.frames.push(structuredClone(frame, { transfer })) }
        frames = []
      },
      registerProcessor: (_, Type) => (Processor = Type),
    })
    const meter = (separateInputs) => new Processor({ processorOptions: { meeting: true, separateInputs } })
    const paired = meter(true),
      mic = meter(false),
      playback = meter(false)
    for (let start = 0; start < sampleRate; start += 128) {
      offset = start
      const n = Math.min(128, sampleRate - start)
      const a = Float32Array.from({ length: n }, (_, i) => 0.35 * Math.sin(((start + i) * Math.PI) / 16))
      const b = start > sampleRate / 3 ? new Float32Array(n).fill(-0.54) : undefined
      paired.process([b ? [a, b] : [a]])
      mic.process([[a]])
      playback.process([[b || new Float32Array(n)]])
    }
    assert.equal(paired.frames.length, 50)
    for (const [i, { system, audioTime, ...frame }] of paired.frames.entries()) {
      assert.ok(Math.abs(audioTime - (i + 1) / 50) <= 1 / sampleRate)
      assert.deepEqual({ ...system, audioTime }, playback.frames[i])
      assert.deepEqual({ ...frame, audioTime }, mic.frames[i])
      assert.equal(frame.pcm.length, 320)
      assert.notEqual(frame.pcm.buffer, system.pcm.buffer)
    }
  }
})

test('只按独立音轨调整实时行序，不删识别样本，不移动普通单路字幕', async () => {
  const { createCaptionSession } = await import('../shared/caption-session.mjs')
  for (const [separateInputs, leadingMs, expected] of [
    [true, 400, 400],
    [false, 400, 0],
    [true, 1800, 0],
    [true, undefined, 0],
  ]) {
    let now = 0
    const lines = [],
      sizes = []
    const session = createCaptionSession({
      language: 'zh-en',
      separateInputs,
      elapsed: () => now,
      terms: '',
      onPartial: () => {},
      onWarning: () => {},
      onLine: (line) => lines.push(line),
      transcribeSamples: async (pcm, opts) => {
        if (!opts.details) return ''
        sizes.push(pcm.length)
        return { text: '开始了', leadingMs }
      },
    })
    for (let i = 0; i < 50; i++) {
      now += 20
      const pcm = Int16Array.from({ length: 320 }, (_, j) =>
        Math.round((i % 2 ? 6000 : 1800) * Math.sin((Math.PI * j) / 16)),
      )
      session.push({ pcm, rms: 0.1 }, 0)
      if (separateInputs) session.push({ pcm: new Int16Array(320), rms: 0 }, 1)
    }
    await session.finish()
    assert.deepEqual(sizes, [16000])
    assert.deepEqual(
      lines.map((t) => [t.startMs, t.endMs]),
      [[expected, 1000]],
    )
  }
})

test('只有单路轻声会多等一次短停顿，正常声音、双路和通话保持原节奏', async () => {
  const { VoiceActivity, meetingGate } = await import('../shared/voice-activity.mjs')
  function receive(level, options = {}) {
    const gate = new VoiceActivity()
    const segments = []
    function send(frames, scale) {
      for (let i = 0; i < frames; i++) {
        const a = scale * (i % 2 ? 1 : 0.45)
        const pcm = Int16Array.from({ length: 320 }, (_, j) => Math.round(a * Math.sin(0.19 * j)))
        const rms = Math.sqrt(pcm.reduce((p, x) => p + x * x, 0) / pcm.length) / 32768
        const r = gate.push({ pcm, rms }, { ...meetingGate, ...options })
        if (r?.event === 'final') segments.push(r)
      }
    }
    send(32, level)
    send(40, 0)
    send(35, level)
    const tail = gate.finish()
    if (tail?.event === 'final') segments.push(tail)
    assert.equal(gate.finish().event, 'empty')
    return segments
  }
  const joined = receive(110)
  assert.equal(joined.length, 1)
  assert.equal(joined[0].samples.length, 107 * 320)
  assert.equal(joined[0].duration, 2140)
  assert.equal(receive(3500).length, 2)
  assert.equal(receive(110, { quietSilence: 0 }).length, 2)
  assert.equal(receive(110, { adaptive: true }).length, 2)
})

test('轻声候选只在后续确实安静时提交，等待期的原声留给下一句', async () => {
  const { VoiceActivity, meetingGate } = await import('../shared/voice-activity.mjs')
  const gate = new VoiceActivity()
  const results = []
  function add(n, voice) {
    for (let i = 0; i < n; i++) {
      const pcm = new Int16Array(320).fill(voice ? (i % 2 ? 110 : 48) : 0)
      const r = gate.push({ pcm, rms: pcm[0] / 32768 }, { ...meetingGate, highpass: false, preview: false })
      if (r?.event === 'candidate' || r?.event === 'final') results.push(r)
    }
  }
  add(32, true)
  add(31, false)
  assert.equal(results[0]?.event, 'candidate')
  assert.equal(results[0].samples.length, 63 * 320)
  add(21, false)
  assert.equal(results.length, 1)
  add(1, false)
  assert.equal(results[1].event, 'final')
  assert.equal(results[1].samples, results[0].samples)
  assert.equal(results[1].duration, 1260)
  assert.equal(results[1].carryMs, 440)
  assert.equal(results[1].quiet, 620)
  add(32, true)
  add(36, false)
  assert.equal(results[2]?.event, 'candidate')
  const stopped = gate.finish()
  assert.equal(stopped.samples, results[2].samples)
  assert.equal(stopped.duration, 1700)
  assert.equal(stopped.carryMs, 100)
  assert.deepEqual(gate.finish(), { event: 'empty' })
  add(32, true)
  assert.equal(gate.finish().duration, 640)
})

test('轻声停顿期间提前在本机识别，继续说、停止或识别失败时都只提交对应整句', async () => {
  const { createCaptionSession } = await import('../shared/caption-session.mjs')
  for (const scenario of ['end', 'stop', 'more', 'error', 'cancel']) {
    let ms = 0
    const lines = [],
      calls = [],
      warnings = []
    const session = createCaptionSession({
      precision: true,
      language: 'zh-en',
      terms: '早班车',
      elapsed: () => ms,
      onPartial: () => {},
      onLine: (line) => lines.push(line),
      onWarning: (w) => warnings.push(w),
      async transcribeSamples(pcm, options) {
        if (!options.final) return '预览'
        calls.push({ options, ms, len: pcm.length })
        if (scenario === 'error' && calls.length === 1) throw Error('候选未完成')
        return { text: '发言' + calls.length }
      },
    })
    function add(n, voice) {
      for (let i = 0; i < n; i++) {
        ms += 20
        const level = voice ? (i % 2 ? 110 : 48) : 0
        const pcm = Int16Array.from({ length: 320 }, (_, j) => Math.round(level * Math.sin(0.19 * j)))
        session.push({ pcm, rms: 0 })
      }
    }
    add(32, true)
    add(28, false)
    await setImmediate()
    add(7, false)
    await setImmediate()
    assert.equal(calls.length, 1)
    assert.ok(calls[0].ms <= 1340 && calls[0].options.caption && calls[0].options.details)
    assert.equal(calls[0].options.terms, '早班车')
    assert.equal(lines.length, 0)
    if (scenario === 'cancel') session.stop()
    if (scenario === 'more') add(30, true)
    if (scenario === 'end' || scenario === 'error') add(20, false)
    await session.finish()
    assert.equal(warnings.length, 0)
    assert.equal(lines.length, scenario === 'cancel' ? 0 : 1)
    if (!lines.length) continue
    assert.equal(calls.length, ['more', 'error'].includes(scenario) ? 2 : 1)
    assert.equal(lines[0].startMs, 0)
    assert.equal(lines[0].endMs, calls.at(-1).len / 16)
    assert.equal(lines[0].text, '发言' + calls.length)
    if (scenario === 'more') assert.equal(calls.at(-1).len, 97 * 320)
  }
})

test('轻声停顿后单帧响声不会把两句粘在一起，较长发言按普通节奏结束', async () => {
  const { VoiceActivity, meetingGate } = await import('../shared/voice-activity.mjs')
  const gate = new VoiceActivity()
  const frames = []
  function add(count, level) {
    for (let i = 0; i < count; i++) {
      const pcm = new Int16Array(320).fill(i % 2 ? level / 2 : level)
      const f = gate.push({ pcm, rms: pcm[0] / 32768 }, { ...meetingGate, highpass: false, preview: false })
      if (f?.event === 'final') frames.push(f)
    }
  }
  add(32, 112)
  add(34, 0)
  add(1, 320)
  add(18, 0)
  assert.equal(frames.length, 1)
  assert.equal(frames[0].duration, 1260)
  assert.equal(frames[0].carryMs, 440)
  add(210, 110)
  add(31, 0)
  assert.equal(frames.length, 2)
  assert.equal(frames[1].duration, 5260)
  assert.equal(frames[1].carryMs, undefined)
})

test('主线程繁忙时停止，只排空点击前已经采到的帧，麦克风和双路的边界一致', async (t) => {
  for (const separateInputs of [false, true]) {
    const { session, feed, deliver, calls, lines, ports, partials } = await capture(t, { separateInputs })
    const lanes = separateInputs ? [0, 1] : [0]
    feed(6, false, lanes)
    feed(30, false, lanes, true)
    const done = session.finish()
    const again = session.finish()
    feed(15, false, lanes, true)
    deliver()
    await Promise.all([done, again])
    assert.equal(ports[0].onmessage, null)
    assert.equal(lines.length, lanes.length)
    assert.deepEqual(
      calls.filter((c) => !c.params.has('partial')).map((c) => c.ms),
      lanes.map(() => 720),
    )
    assert.equal(partials.at(-1), '')
  }
})

test('暂停时只保留暂停前的排队帧，恢复后不接收暂停期间迟到的声音', async (t) => {
  const { session, feed, deliver, calls, lines } = await capture(t)
  feed(7)
  feed(13, false, [0], true)
  session.pause(true)
  deliver()
  feed(21, false, [0], true)
  session.pause(false)
  deliver()
  feed(18)
  await session.finish()
  assert.deepEqual(
    calls.map((c) => c.ms),
    [400, 360],
  )
  assert.equal(lines.length, 2)
})

test('等待尾帧时取消会立即丢弃排队的声音，即使迟到也不出字', async (t) => {
  const { session, feed, deliver, calls, lines, ports } = await capture(t)
  feed(3)
  feed(19, false, [0], true)
  const done = session.finish()
  session.stop()
  deliver()
  await done
  assert.equal(ports[0].onmessage, null)
  assert.deepEqual(calls, [])
  assert.deepEqual(lines, [])
})

test('设备关闭后没有再送出尾帧也会完成，已收到的语音照常保留', async (t) => {
  const { session, feed, calls, lines, ports } = await capture(t)
  feed(23)
  feed(13, false, [0], true)
  const done = session.finish()
  const timer = setTimeout(() => assert.fail('等待字幕尾帧超时'), 2000)
  try {
    await done
  } finally {
    clearTimeout(timer)
  }
  assert.equal(ports[0].onmessage, null)
  assert.deepEqual(
    calls.map((c) => c.ms),
    [460],
  )
  assert.equal(lines.length, 1)
})

test('暂停后立即继续时，不能把排队的声音带到下一句', async (t) => {
  const { session, feed, deliver, calls, lines } = await capture(t)
  feed(18)
  feed(4, false, [0], true)
  session.pause(true)
  feed(14, false, [0], true)
  session.pause(false)
  deliver()
  feed(21)
  await session.finish()
  assert.deepEqual(
    calls.map((r) => r.ms),
    [440, 420],
  )
  assert.deepEqual(
    lines.map((t) => t.startMs),
    [0, 720],
  )
})

test('连续两次暂停和继续发生在同一批消息之前，按采样时间分别结句', async (t) => {
  const { session, feed, deliver, calls, lines } = await capture(t)
  for (const n of [21, 19]) {
    feed(n, false, [0], true)
    session.pause(true)
    feed(17, false, [0], true)
    session.pause(false)
  }
  feed(22, false, [0], true)
  const done = session.finish()
  feed(20, false, [0], true)
  deliver()
  await done
  assert.deepEqual(
    calls.map((c) => c.ms),
    [420, 380, 440],
  )
  assert.deepEqual(
    lines.map((l) => [l.startMs, l.endMs]),
    [
      [0, 420],
      [760, 1140],
      [1480, 1920],
    ],
  )
})

test('忽略跨过暂停或恢复时刻的整帧', async (t) => {
  const { session, feed, deliver, calls } = await capture(t, { queuedMs: 11 })
  feed(22, false, [0], true)
  session.pause(true)
  feed(14, false, [0], true)
  session.pause(false)
  feed(22, false, [0], true)
  const done = session.finish()
  feed(16, false, [0], true)
  deliver()
  await done
  assert.deepEqual(
    calls.map((c) => c.ms),
    [440, 420],
  )
})

test('同一轮点击回调卡顿超过超时时间，先给排队的音频一次送达机会', async (t) => {
  const { session, feed, deliver, calls, lines } = await capture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  feed(6)
  feed(18, false, [0], true)
  const done = session.finish()
  t.mock.timers.tick(480)
  deliver()
  await done
  assert.deepEqual(
    calls.map((c) => c.ms),
    [480],
  )
  assert.deepEqual(
    lines.map((l) => l.startMs),
    [0],
  )
})
