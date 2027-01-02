import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { dialogueStart, meetingSpeechRanges } from '../server/meeting-signal.mjs'
import { createSpeechWorker } from '../server/speech-runtime.mjs'

test('会议弱音检测只重试漏检，保持解码用原声和原时间轴', () => {
  const samples = Float32Array.from({ length: 16000 }, (_, i) => 0.008 * Math.sin(i * 0.07))
  const original = samples.slice()
  const ranges = [{ start: 0.2, end: 0.8 }]
  const inputs = []
  const result = meetingSpeechRanges(samples, (audio) => {
    inputs.push(audio)
    return audio === samples ? [] : ranges
  })
  assert.equal(inputs.length, 2)
  assert.equal(inputs[1].length, samples.length)
  assert.ok(inputs[1][20] >= 2 * samples[20] && inputs[1][20] <= 12 * samples[20])
  assert.deepEqual(samples, original)
  assert.deepEqual(result, ranges)
  assert.equal(
    meetingSpeechRanges(samples, () => ranges),
    ranges,
  )
})

test('静音、接近量化噪声、强音不增益，人声检测始终可以拒绝输出', () => {
  for (const level of [0, 0.00005, 0.2]) {
    let calls = 0
    const result = meetingSpeechRanges(new Float32Array(32000).fill(level), () => {
      calls++
      return []
    })
    assert.deepEqual(result, [])
    assert.equal(calls, 1)
  }
  const quiet = new Float32Array(32000).fill(0.004)
  assert.deepEqual(
    meetingSpeechRanges(quiet, () => []),
    [],
  )
})

const corpus = process.env.SOULSTACK_TEST_AISHELL
test('公开远场录音可找回尾句，背景声不能变成发言', { skip: !corpus }, async (t) => {
  const worker = createSpeechWorker()
  t.after(() => worker.close())
  for (const [id, start, end, expected] of [
    ['M_R003S04C01', 71.86, 76.04, /上涨/u],
    ['L_R003S04C02', 0, 8.03, /^$/u],
  ]) {
    const bytes = execFileSync(join(process.env.SOULSTACK_FFMPEG_DIR || '', 'ffmpeg'), [
      '-nostdin',
      '-v',
      'error',
      '-i',
      join(corpus, id + '.wav'),
      '-ss',
      String(start),
      '-to',
      String(end),
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      'pipe:1',
    ])
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2)
    const { text } = await worker.run({
      pcm,
      caption: true,
      language: 'zh-en',
      precision: false,
      review: false,
    })
    assert.match(text, expected)
  }
})

test(
  '高精度字幕复听不会占住下一帧所需的本机快速识别进程',
  {
    skip: !process.env.SOULSTACK_TEST_FIXTURES,
  },
  async (t) => {
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    const worker = createSpeechWorker({
      read() {
        entered.resolve()
        return release.promise
      },
    })
    t.after(() => {
      release.resolve(null)
      worker.close()
    })
    const bytes = execFileSync(join(process.env.SOULSTACK_FFMPEG_DIR || '', 'ffmpeg'), [
      '-nostdin',
      '-v',
      'error',
      '-i',
      join(process.env.SOULSTACK_TEST_FIXTURES, 'story.wav'),
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      'pipe:1',
    ])
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2)
    const options = { pcm, language: 'zh-en', caption: true }
    const first = worker.run({ ...options, precision: true })
    await Promise.race([entered.promise, first.then(() => assert.fail('没有进入复听'))])
    const signal = AbortSignal.timeout(2500)
    try {
      const quick = await Promise.race([
        worker.run({ ...options, precision: false }),
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('快速字幕被阻塞')))),
      ])
      assert.match(quick.text, /项目会议/u)
    } finally {
      release.resolve({ text: '明天参加项目会议。' })
      assert.equal((await first).recognition.refined, 1)
    }
  },
)

test('在已检测到正常发言的文件里单独复检长空隙，恢复轻声且时间不重叠', async () => {
  const { recoverQuietGaps } = await import('../server/meeting-signal.mjs')
  const samples = new Float32Array(9 * 16000)
  samples.fill(0.25, 0, 2 * 16000)
  samples.fill(0.003, 2.5 * 16000, 5.25 * 16000)
  samples.fill(0.2, 6 * 16000, 7 * 16000)
  const original = samples.slice()
  const primary = [
    { start: 0, end: 2 },
    { start: 6, end: 7 },
  ]
  const inputs = []
  const result = recoverQuietGaps(samples, primary, (clip, meeting) => {
    assert.ok(meeting)
    inputs.push(clip)
    return [{ start: 0.5, end: 3.25 }]
  })
  assert.equal(inputs.length, 1)
  assert.equal(inputs[0].length, 64000)
  assert.ok(inputs[0][20000] > 0.015)
  assert.deepEqual(result, [primary[0], { start: 2.5, end: 5.25 }, primary[1]])
  assert.deepEqual(samples, original)
  assert.equal(primary.length, 2)
})

test('整段静音、已覆盖的时间和短停顿都不会触发重复识别', async () => {
  const { recoverQuietGaps } = await import('../server/meeting-signal.mjs')
  const samples = new Float32Array(6 * 16000).fill(0.005)
  samples.fill(0, 4 * 16000)
  const primary = [
    { start: 0, end: 2 },
    { start: 2.3, end: 4 },
  ]
  assert.deepEqual(recoverQuietGaps(samples, primary, assert.fail), primary)
})

test('复检找回紧挨原发言的轻声开头时，和原句一起识别，不能把半个词单独交给模型', async () => {
  const { recoverQuietGaps } = await import('../server/meeting-signal.mjs')
  const samples = new Float32Array(10 * 16000).fill(0.003)
  const segments = [
    { start: 2, end: 5 },
    { start: 5, end: 10 },
  ]
  const result = recoverQuietGaps(samples, segments, () => [{ start: 1.48, end: 2 }])
  assert.deepEqual(result, [
    { start: 1.48, end: 5 },
    { start: 5, end: 10 },
  ])
  assert.equal(segments[0].start, 2)
})

test(
  '全本机会议模式下，静音、底噪、电流声和短促敲击不能产生术语或字幕',
  {
    skip: !process.env.SOULSTACK_TEST_MANDARIN,
  },
  async (t) => {
    const { speechStatus } = await import('../server/speech-models.mjs')
    const { precision, fireRed, review } = await speechStatus()
    const worker = createSpeechWorker()
    t.after(() => worker.close())
    let seed = 24
    function noise() {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      return seed / 2147483648 - 1
    }
    for (const sample of [
      () => 0,
      () => noise() * 85,
      (i) => 160 * Math.sin((2 * Math.PI * 100 * i) / 16000) + noise() * 16,
      (i) => noise() * (i % 8700 < 420 ? 1550 : 25),
    ]) {
      const pcm = Int16Array.from({ length: 4 * 16000 }, (_, i) => sample(i))
      const result = await worker.run({
        pcm,
        language: 'zh-en',
        caption: true,
        precision,
        review,
        fireRed,
        terms: '立项评审\n下周发布',
      })
      assert.equal(result.text, '')
    }
  },
)

test('两段声音之间的稳定底噪可以断句，不能删样本或切开连续轻声', async () => {
  const { splitRoomPauses } = await import('../server/meeting-signal.mjs')
  const samples = Float32Array.from(
    { length: 12 * 16000 },
    (_, i) => Math.sin(i * 0.197) * (i % 640 < 320 ? 0.015 : 0.075),
  )
  const original = [
    { start: 0, end: 8 },
    { start: 8, end: 12 },
  ]
  const pieces = () => splitRoomPauses(original, samples)
  assert.deepEqual(pieces(), original)
  for (let i = 0; i < 16000; i++) samples[3 * 16000 + i] *= 0.058
  assert.deepEqual(pieces(), original)
  for (let i = 0; i < 16000; i++) samples[3 * 16000 + i] = 0.006 * Math.cos(i)
  const result = pieces()
  assert.equal(result.length, 3)
  assert.equal(result[0].end, result[1].start)
  assert.ok(Math.abs(result[0].end - 3.5) < 0.08)
  assert.deepEqual(result[2], original[1])
  assert.deepEqual(original[0], { start: 0, end: 8 })
})

test(
  '更新代码后仍在运行的桌面服务拉起新进程时，旧的字幕请求也能收到文字',
  {
    skip: !process.env.SOULSTACK_TEST_FIXTURES,
    timeout: 30000,
  },
  async (t) => {
    const { fork } = await import('node:child_process')
    const { once } = await import('node:events')
    const { speechDir } = await import('../server/speech-models.mjs')
    const child = fork(new URL('../server/speech-engine.mjs', import.meta.url), [], {
      env: {
        SOULSTACK_SPEECH_DIR: speechDir(),
        PATH: '/usr/bin:/bin',
        LANG: 'en_US.UTF-8',
      },
      serialization: 'advanced',
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    t.after(() => child.kill())
    const bytes = execFileSync(join(process.env.SOULSTACK_FFMPEG_DIR || '', 'ffmpeg'), [
      '-nostdin',
      '-v',
      'error',
      '-i',
      join(process.env.SOULSTACK_TEST_FIXTURES, 'story.wav'),
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      'pipe:1',
    ])
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2)
    const reply = once(child, 'message', { signal: t.signal })
    child.send({ pcm, language: 'zh-en', caption: true })
    const [{ result }] = await reply
    assert.equal(result.onDevice, true)
    assert.match(result.text, /项目会议/u)
  },
)

test('背景音乐标签只能在长段人声、无提示复核和分段人声都吻合时撤销', async () => {
  const { confirmBackgroundSpeech } = await import('../server/meeting-signal.mjs')
  const clip = new Float32Array(9 * 16000)
  const a = '请大家确认本周的采购清单'
  const b = '门店明天上午会把报价发过来'
  const text = a + '，' + b + '。'
  const proof = a.replace('请', '请问') + b
  const verify = () => proof
  const speech = () => [{ start: 0.4, end: 8.1 }]
  const halves = (x) => (x.byteOffset ? { text: b, speech: true } : { text: '', speech: false })
  const run = (split = halves, second = verify, gate = speech, candidate = text, audio = clip) =>
    confirmBackgroundSpeech(audio, candidate, gate, split, second)
  assert.equal(run(), proof)
  assert.equal(
    run((x) => ({ speech: !x.byteOffset, text: a })),
    proof,
  )
  assert.equal(
    run(() => ({ speech: false, text: b })),
    '',
  )
  assert.equal(
    run(() => ({ speech: true, text: a.slice(0, 3) })),
    '',
  )
  assert.equal(
    run(() => ({ speech: true, text: '换一个完全不同的题目来交流' })),
    '',
  )
  assert.equal(
    run(halves, () => '今天的合作合同会在十月份重新签订'),
    '',
  )
  assert.equal(
    run(halves, () => ''),
    '',
  )
  assert.equal(
    run(halves, () => {
      throw Error('missing model')
    }),
    '',
  )
  assert.equal(
    run(halves, verify, () => [{ start: 0.1, end: 1 }]),
    '',
  )
  assert.equal(run(halves, verify, speech, '谢谢'.repeat(12)), '')
  assert.equal(run(halves, verify, speech, text, clip.subarray(0, 32000)), '')
})

test(
  '背景音乐标签不能抹去整句中文，须通过独立本机复核',
  {
    skip: !corpus || !process.env.SOULSTACK_TEST_MANDARIN,
    timeout: 60000,
  },
  async (t) => {
    const { createMeetingFilter } = await import('../shared/voice-activity.mjs')
    const { speechStatus } = await import('../server/speech-models.mjs')
    const { review } = await speechStatus()
    assert.ok(review)
    const worker = createSpeechWorker()
    t.after(() => worker.close())
    for (const [id, from, to] of [
      ['L_R004S03C01', 44380, 58520],
      ['S_R003S04C01', 198450, 211960],
    ]) {
      const bytes = execFileSync(
        join(process.env.SOULSTACK_FFMPEG_DIR || '', 'ffmpeg'),
        [
          '-nostdin',
          '-v',
          'error',
          '-i',
          join(corpus, id + '.wav'),
          '-ac',
          '1',
          '-ar',
          '16000',
          '-f',
          's16le',
          'pipe:1',
        ],
        { maxBuffer: 12 * 1024 * 1024 },
      )
      const original = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2)
      const pcm = createMeetingFilter()(original.subarray(0, to * 16)).pcm.slice(from * 16)
      const input = {
        pcm,
        language: 'zh-en',
        caption: true,
        precision: false,
        fireRed: false,
      }
      const veto = await worker.run({ ...input, review: false })
      const preview = await worker.run({
        ...input,
        preview: true,
        checkBackground: true,
        review: false,
      })
      assert.ok(preview.text.length > 32)
      const checked = await worker.run({ ...input, review: true })
      assert.ok(checked.text.length > 32)
      if (!veto.text) assert.match(checked.reviewReason, /复核|核对/u)
    }
  },
)

test('会议中只有平稳底噪或稀疏的撞击声时，不接受初读的孤立短词', async () => {
  const { roomNoise } = await import('../server/meeting-signal.mjs')
  let seed = 313513
  const samples = new Float32Array(32000)
  for (let i = 3200; i < 29500; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    samples[i] = seed / 2 ** 32 - 0.5
  }
  for (const level of [0.002, 0.08]) {
    const audio = samples.map((x) => level * x)
    const original = audio.slice()
    for (const text of ['我。', 'So.', 'Yes', 'Okay!', '그.']) assert.ok(roomNoise(audio, text), text)
    assert.deepEqual(audio, original)
    for (const text of ['不是', '我来', 'I am.', '六', '不', '4', '8.5', 'stop now', '等一等', '']) {
      assert.equal(roomNoise(audio, text), false, text)
    }
    assert.equal(roomNoise(audio.subarray(0, 4600), '好'), false)
  }
  const clicks = samples.map((_, i) => (i % 2400 ? 0 : 0.25))
  assert.ok(roomNoise(clicks, 'It.'))
})

test('同样的短答有人声时保留，音高、输入增益、停顿或轻声不作为删句理由', async () => {
  const { roomNoise } = await import('../server/meeting-signal.mjs')
  for (const hz of [92, 150, 227, 315]) {
    const audio = Float32Array.from({ length: 32000 }, (_, i) => {
      if (i < 6200 || i > 14720) return 0
      const t = (i * 2 * Math.PI * hz) / 16000
      return 0.0005 * (Math.sin(t) + 0.55 * Math.sin(3 * t) + 0.18 * Math.sin(7 * t))
    })
    for (const word of ['Okay.', '我', '对', '嗯']) assert.equal(roomNoise(audio, word), false)
  }
})
test('环境声复核只接受确定事件，低置信、混有人声、异常或超出版本的结果一律保留', async () => {
  const { nonSpeechEvent } = await import('../server/meeting-signal.mjs')
  const event = (index, prob, voice) => [
    { index, prob },
    { index: 0, prob: voice },
  ]
  assert.equal(nonSpeechEvent(event(49, 0.94, 0.14)), true)
  assert.equal(nonSpeechEvent(event(47, 0.7, 0.02)), false)
  assert.equal(nonSpeechEvent(event(49, 0.8, 0.2)), false)
  assert.equal(nonSpeechEvent(event(283, 0.8, 0.02)), true)
  assert.equal(nonSpeechEvent(event(404, 0.6, 0.04)), false)
  assert.equal(nonSpeechEvent([...event(514, 0.72, 0), { index: 15, prob: 0.32 }]), false)
  assert.equal(nonSpeechEvent(event(500, 0.94, 0)), false)
  for (const malformed of [
    null,
    [],
    [null, null],
    event(49, 4, 0),
    event(49, 0.77, NaN),
    event(283.2, 0.8, 0.01),
    [
      { index: 283, prob: 0.8 },
      { index: 540, prob: 0 },
    ],
    // Missing speech score. A truncated list is not evidence of no speech.
    [
      { index: 283, prob: 0.8 },
      { index: 284, prob: 0.6 },
    ],
  ])
    assert.equal(nonSpeechEvent(malformed), false)
})

test('环境声模型只读居中的副本，故障、否定、数字和显式术语不触发删词', async () => {
  const { roomNoise } = await import('../server/meeting-signal.mjs')
  const wave = Float32Array.from({ length: 16000 }, (_, i) => 0.03 * Math.sin((i * Math.PI) / 50))
  const original = wave.slice()
  let input
  const classify = (padded) => {
    input = padded
    return [
      { index: 48, prob: 0.99 },
      { index: 0, prob: 0.01 },
    ]
  }
  assert.equal(roomNoise(wave, 'It.', classify), true)
  assert.equal(input.length, 36000)
  assert.deepEqual(input.slice(10000, 26000), wave)
  assert.deepEqual(wave, original)
  assert.equal(
    roomNoise(wave, 'It.', () => {
      throw Error('unavailable')
    }),
    false,
  )
  assert.equal(
    roomNoise(wave, 'It.', () => null),
    false,
  )
  input = null
  for (const word of [
    '无',
    '未',
    '零',
    '幺',
    '万',
    '三十',
    'No!',
    'never',
    'Stop.',
    'One',
    'Two',
    'None',
    "Don't",
    'A.I.',
    'Zoom',
    '主',
  ]) {
    assert.equal(roomNoise(wave, word, classify, '主=主持人；A.I.、Zoom'), false, word)
  }
  assert.equal(input, null)
})
test('已核实的回声不能在原话后再切出独立句子，轻声插话和原有断点仍然保留', async () => {
  const { splitRoomPauses } = await import('../server/meeting-signal.mjs')
  const voice = Float32Array.from(
    { length: 6 * 16000 },
    (_, i) => Math.sin(i * 0.19) * (i % 640 < 320 ? 0.003 : 0.012),
  )
  for (let i = 32000; i < 48000; i++) voice[i] = Math.sin(i * 0.15) * 0.0008
  const soft = voice.slice()
  for (let i = 48000; i < soft.length; i++) soft[i] *= 0.01
  const pcm = voice.slice()
  const pieces = [
    { start: 0, end: 4.5 },
    { start: 4.5, end: 6 },
  ]
  const detector = soft.slice()
  assert.equal(splitRoomPauses(pieces, voice).length, 3)
  assert.deepEqual(splitRoomPauses(pieces, voice, soft), pieces)
  assert.deepEqual(soft, detector)
  assert.deepEqual(voice, pcm)
  soft.set(voice.slice(50000, 55000), 50000)
  assert.equal(splitRoomPauses(pieces, voice, soft).length, 3)
})

test('双路会议把长静音移出句首，保留起音前余量，不改变原音和弱音开头', () => {
  const sound = new Float32Array(4 * 16000)
  sound.fill(0.018, 1200 * 16)
  const original = sound.slice()
  const at = dialogueStart(200, 3600, sound)
  assert.ok(at >= 1000 && at <= 1080, at)
  assert.deepEqual(sound, original)
  assert.equal(dialogueStart(1090, 3600, sound), 1090)
  assert.equal(dialogueStart(200, 1110, sound), 200)
  assert.equal(dialogueStart(200, 1280, sound), 200)
  sound.fill(0.0005, 200 * 16, 450 * 16)
  assert.equal(dialogueStart(200, 3600, sound), 200)
  sound.fill(0)
  sound[240 * 16] = 0.8
  assert.equal(dialogueStart(200, 3600, sound), 200)
})

test('双路起点识别低而平稳的底噪，波动的轻声和单个脉冲仍用原时间', () => {
  const room = Float32Array.from({ length: 32000 }, (_, i) => Math.sin(i * 0.3) * (i < 16000 ? 0.001 : 0.035))
  const at = dialogueStart(0, 2000, room)
  assert.ok(at >= 800 && at <= 880, at)
  room.fill(0.0001, 500 * 16, 650 * 16)
  assert.equal(dialogueStart(0, 2000, room), 0)
  room.fill(0.0001)
  room[800 * 16] = 0.8
  assert.equal(dialogueStart(0, 2000, room), 0)
})

test('双路句首的底噪经过两次人声检查后才缩短，任何提前发声的迹象都保留', () => {
  const samples = new Float32Array(4 * 16000)
  samples.fill(0.0012, 800 * 16)
  samples.fill(0.045, 1440 * 16)
  const original = samples.slice()
  const calls = []
  const hear = (pcm, recording) => {
    calls.push([pcm[13000], recording])
    return [{ start: calls.length === 1 ? 0.8 : 0.768, end: 1.6 }]
  }
  const at = dialogueStart(0, 4000, samples, hear)
  assert.ok(at >= 1220 && at < 1300, at)
  assert.equal(calls.length, 2)
  assert.ok(calls.every(([, recording]) => recording))
  assert.ok(calls[1][0] > calls[0][0])
  assert.deepEqual(samples, original)
  const previous = dialogueStart(0, 4000, samples)
  assert.equal(previous, 640)
  const early = (pcm) => [{ start: pcm[13000] > 0.046 ? 0.18 : 0.8, end: 1.3 }]
  assert.equal(dialogueStart(0, 4000, samples, early), previous)
  assert.equal(
    dialogueStart(0, 4000, samples, () => []),
    previous,
  )
  assert.equal(
    dialogueStart(0, 4000, samples, () => {
      throw Error('可选复听失败')
    }),
    previous,
  )
  samples.fill(0.009, 930 * 16, 1060 * 16)
  assert.equal(dialogueStart(0, 4000, samples, hear), previous)
})

test('只把持续低电平的起点推向发言，保留半秒缓冲，不改变任何录音样本', async () => {
  const { captionLead } = await import('../server/meeting-signal.mjs')
  const pcm = new Float32Array(64000).fill(0.0004)
  pcm.fill(0.1, 16000)
  const copy = pcm.slice()
  assert.equal(captionLead(pcm, 0.92), 400)
  assert.equal(captionLead(pcm, 2.8), 520)
  assert.equal(captionLead(pcm, 0.45), 0)
  assert.equal(captionLead(pcm, 7), 0)
  assert.deepEqual(pcm, copy)
  pcm.fill(0.002, 3200, 3520)
  assert.equal(captionLead(pcm, 1.1), 200)
  pcm.fill(0.008, 0, 320)
  assert.equal(captionLead(pcm, 1.1), 0)
})

test('远场语音只触发部分普通检测时，要求两半同为人声且证词和整句相符', async () => {
  const { confirmBackgroundSpeech } = await import('../server/meeting-signal.mjs')
  const audio = new Float32Array(12 * 16000)
  const head = '接下来请大家核对下周的采购清单'
  const tail = '我们也会把具体的报价发给大家'
  const text = head + '。' + tail + '。'
  const proof = '请大家核对下周的采购清单我们也会把报价发给大家'
  function run({ live = 0.38, recorded = 0.7, front = head, back = tail, check = proof } = {}) {
    return confirmBackgroundSpeech(
      audio,
      text,
      (_, meeting) => [{ start: 0, end: 12 * (meeting ? recorded : live) }],
      (x) => {
        const words = x.byteOffset ? back : front
        return { speech: !!words, text: words }
      },
      () => check,
    )
  }
  assert.equal(run(), proof)
  assert.equal(run({ front: '' }), '')
  assert.equal(run({ back: '' }), '')
  assert.equal(run({ back: '他们是否准备一起出差' }), '')
  assert.equal(run({ back: head }), '')
  assert.equal(run({ back: tail.slice(-4) }), '')
  assert.equal(run({ recorded: 0.4 }), '')
  assert.equal(run({ live: 0.18 }), '')
  assert.equal(run({ check: '下周的安排稍后公布' }), '')
  assert.equal(run({ check: head }), '')
})
test('强弱音交替时，检测副本提升增益能找回完整轻声，不能删掉先前的人声', async () => {
  const { recoverQuietGaps } = await import('../server/meeting-signal.mjs')
  const size = 5 * 16000
  const quiet = Float32Array.from(
    { length: size },
    (_, i) => Math.sin(i * (0.065 + 0.05 * Math.sin(0.0003 * i))) * (i % 1600 < 480 ? 0.0024 : 0.0008),
  )
  const audio = new Float32Array(9 * 16000)
  audio.set(quiet, 32000)
  const fixed = [
    { start: 0, end: 2 },
    { start: 7, end: 9 },
  ]
  const partial = [{ start: 0.3, end: 0.72 }]
  const full = [{ start: 0.25, end: 4.5 }]
  const snapshot = audio.slice()
  const hits = []
  const result = recoverQuietGaps(audio, fixed, (pcm) => {
    hits.push(pcm)
    return hits.length === 1 ? partial : full
  })
  assert.deepEqual(result, [fixed[0], { start: 2.25, end: 6.5 }, fixed[1]])
  assert.equal(hits.length, 2)
  assert.ok(hits[1].every((v) => Math.abs(v) < 1))
  assert.ok(Math.abs(hits[1][17]) > Math.abs(hits[0][17]) * 2)
  assert.deepEqual(audio, snapshot)
  let calls = 0
  assert.equal(
    meetingSpeechRanges(quiet, () => (++calls === 3 ? full : [])),
    full,
  )
  assert.equal(calls, 3)
  for (const suspect of [
    [{ start: 1, end: 4.99 }],
    [{ start: 0.2, end: 3.6 }],
    [{ start: 0.11, end: 0.72 }],
    [],
    [{ start: 0.7, end: 1.85 }],
  ]) {
    const cues = [partial, suspect]
    assert.deepEqual(
      recoverQuietGaps(audio, fixed, () => cues.shift()),
      [fixed[0], { start: 2.3, end: 2 + 0.72 }, fixed[1]],
    )
  }
})

test('放大检测不会把弱底噪、短瞬态或接近量化噪声的信号提升为人声', () => {
  const level = 0.00065
  const signal = Float32Array.from({ length: 48000 }, (_, i) => level * Math.sin(i * 0.2))
  const pop = signal.slice()
  pop[128] = 0.08
  for (const pcm of [
    new Float32Array(48000).fill(level),
    signal.subarray(0, 4800),
    signal.map((v) => v / 10),
    pop,
  ]) {
    let calls = 0
    const result = meetingSpeechRanges(pcm, () => (++calls === 3 ? [{ start: 0, end: 2 }] : []))
    assert.deepEqual(result, [])
    assert.ok(calls <= 2)
  }
})

test('低音量的咳嗽、动物声要在不同的输入电平下都成立，保留可能混入的人声', async () => {
  const { roomNoise } = await import('../server/meeting-signal.mjs')
  const wave = Float32Array.from({ length: 48000 }, (_, i) => 0.001 * Math.sin((i * Math.PI) / 50))
  const event = (index, prob, speech = 0.01) => [
    { index, prob },
    { index: 0, prob: speech },
  ]
  const first = event(47, 0.41)
  const second = event(49, 0.9)
  const dog = event(74, 0.83)
  function check(quiet, other, word = 'He.') {
    const views = []
    const result = roomNoise(wave, word, (samples) => {
      views.push(samples)
      return views.length === 1 ? quiet : other
    })
    if (result) {
      assert.equal(views.length, 2)
      assert.equal(views[0].length, 48000)
      assert.ok(views[1].some((x) => Math.abs(x) > 0.02))
      assert.ok(!views[1].some((x) => Math.abs(x) > 0.95))
      assert.deepEqual(views[0], wave)
    }
    return result
  }
  assert.equal(check(first, second), true)
  assert.equal(check(event(72, 0.84), dog), true)
  assert.equal(check(first, dog), false)
  assert.equal(check(first, event(49, 0.92, 0.12)), false)
  assert.equal(check(event(47, 0.41, 0.07), second), false)
  assert.equal(check(event(72, 0.32), event(76, 0.42)), false)
  assert.equal(check(event(500, 0.85), second), false)
  assert.equal(check(first, undefined), false)
  assert.equal(check(first, second, '不'), false)
  assert.equal(check(first, second, '我不同意。'), false)
  assert.equal(check(first, second, 'Two.'), false)
  let calls = 0
  assert.equal(
    roomNoise(wave, '好', () => {
      if (calls++) throw Error('音频模型意外退出')
      return first
    }),
    false,
  )
  assert.equal(calls, 2)
})

test('不足一个分析窗的短答不能仅因动物声或较弱环境声的二次判断而消失', async () => {
  const { roomNoise } = await import('../server/meeting-signal.mjs')
  const wave = Float32Array.from({ length: 35999 }, (_, i) => 0.002 * Math.sin((i * Math.PI) / 50))
  for (const [index, prob] of [
    [72, 0.92],
    [115, 0.95],
    [48, 0.73],
    [298, 0.21],
  ]) {
    let calls = 0
    const guess = () => {
      calls++
      return [
        { index, prob: calls === 1 ? prob : 0.9 },
        { index: 0, prob: 0.005 },
      ]
    }
    for (const response of ['嗯', 'Yeah.', '对。', '是']) {
      calls = 0
      assert.equal(roomNoise(wave, response, guess), false)
      assert.equal(calls, 1)
    }
  }
})

test('持续车辆声需两遍高强度证据，保持低声回应、术语和没有复核的短词', async () => {
  const { roomNoise } = await import('../server/meeting-signal.mjs')
  const signal = Float32Array.from({ length: 48000 }, (_, i) => 0.04 * Math.sin((i * Math.PI) / 46))
  const scores = (index, prob, speech) => [
    { index, prob },
    { index: 0, prob: speech },
  ]
  function check(readings, word = 'The', wave = signal, terms = '') {
    let n = 0
    return roomNoise(wave, word, () => readings[n++], terms)
  }
  const first = scores(300, 0.8, 0.04)
  const second = scores(339, 0.72, 0.03)
  assert.equal(check([first, second]), true)
  assert.equal(check([first, second], '哦'), true)
  assert.equal(check([first, second], '不'), false)
  assert.equal(check([first, second], 'Zoom', signal, 'Zoom'), false)
  assert.equal(check([first, second], 'The', signal.slice(0, 16000)), false)
  for (const other of [
    undefined,
    [],
    scores(0, 0.68, 0.68),
    scores(339, 0.89, 0.17),
    scores(300, 0.45, 0.01),
    scores(289, 0.79, 0.04),
  ]) {
    assert.equal(check([first, other]), false)
  }
})
