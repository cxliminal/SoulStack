import test from 'node:test'
import assert from 'node:assert/strict'
import { VoiceActivity } from '../shared/voice-activity.mjs'
import { turnPieces } from '../shared/speech.mjs'
import { recognitionPass } from '../server/speech-reading.mjs'

test('会议字幕连续发言优先在短停顿处交接，下一段保留所有尾音', () => {
  const gate = new VoiceActivity()
  const source = new Int16Array(16000 * 12)
  const lines = []
  for (let i = 0; i < source.length; i += 320) {
    const pcm = source.subarray(i, i + 320)
    const quiet = i >= 9 * 16000 && i < 9.2 * 16000
    pcm.fill(quiet ? 0 : (i % 640 ? 6000 : 2000) + i / 320)
    const frame = gate.push(
      { pcm, rms: pcm[0] / 32768 },
      { silence: 620, maximum: 10500, adaptive: false, preferPause: true },
    )
    if (frame?.event === 'final') lines.push(frame)
  }
  lines.push(gate.finish())
  assert.equal(lines.length, 2)
  assert.ok(lines[0].duration >= 9000 && lines[0].duration <= 9200, String(lines[0].duration))
  assert.equal(lines[0].duration + lines[0].carryMs, 10500)
  assert.deepEqual(lines[0].samples, source.slice(0, lines[0].samples.length))
  assert.deepEqual(lines[1].samples, source.slice(lines[0].samples.length))
})

test('长发言中途切分优先使用附近的停顿，不移动不同说话人的交接点', () => {
  const samples = new Float32Array(22 * 16000).fill(0.25)
  const ranges = [
    { start: 0, end: 16 },
    { start: 16, end: 22 },
  ]
  const turns = [{ start: 0, end: 22, speaker: 1 }]
  const pieces = () => turnPieces(ranges, turns, 22, samples)
  assert.deepEqual(pieces(), ranges)
  samples.fill(0, 15.6 * 16000, 15.8 * 16000)
  const [first, second] = pieces()
  assert.ok(first.end > 15.6 && first.end < 15.8, String(first.end))
  assert.equal(first.end, second.start)
  assert.equal(second.end, 22)
  turns[0].end = 16
  turns.push({ start: 16, end: 22, speaker: 2 })
  assert.deepEqual(pieces(), ranges)
})

test('中英混合按句选择语言，英文不强制中文，显式语言设置保持优先', async () => {
  for (const [language, text, expected] of [
    ['zh-en', 'Please send the report.', 'English'],
    ['zh-en', '我们周三开会。', 'Chinese'],
    ['zh-en', 'W.', 'Chinese'],
    ['zh-en', 'The.', 'Chinese'],
    ['zh-en', '我们周三 review the report。', 'Chinese'],
    ['zh', 'Please send the report.', 'Chinese'],
    ['en', '我们周三开会。', 'English'],
  ]) {
    const pass = recognitionPass({ precision: true, language }, async (request) => {
      assert.equal(request.language, expected, language + ' / ' + text)
      return { text }
    })
    await pass.choose(new Float32Array(32000), text)
  }
})

test('会议预览和完整字幕都走会议识别，分句回看的时间不重复计入', async (t) => {
  const { localCaptions } = await import('../client/meeting-input.mjs')
  const { setImmediate } = await import('node:timers/promises')
  const previous = globalThis.AudioWorkletNode
  let port,
    now = 0
  const requests = [],
    lines = []
  globalThis.AudioWorkletNode = class {
    constructor() {
      port = this.port = {}
    }
  }
  t.after(() => {
    if (previous === undefined) delete globalThis.AudioWorkletNode
    else globalThis.AudioWorkletNode = previous
  })
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    requests.push({
      params: new URL(url, 'http://localhost').searchParams,
      ms: (body.get('audio').size - 44) / 32,
    })
    return Response.json({ text: '讨论项目进度' })
  })
  const session = await localCaptions(
    { audioWorklet: { addModule: async () => {} } },
    { connect() {}, disconnect() {} },
    {
      language: 'zh',
      elapsed: () => now,
      onPartial() {},
      onLine: (line) => lines.push(line),
      onWarning: assert.fail,
    },
  )
  t.after(() => session.stop())
  for (let i = 0; i < 875; i++) {
    now += 20
    const value = i >= 730 && i < 740 ? 0 : i % 2 ? 5000 : 2000
    port.onmessage({ data: { pcm: Int16Array.from({length: 320}, (_, j) => Math.round(value * Math.sin(Math.PI * j / 16))), rms: value / 32768 } })
  }
  session.pause(true)
  await setImmediate()
  assert.ok(requests.some((r) => r.params.has('partial')))
  assert.ok(requests.every((r) => r.params.get('caption') === '1' && r.params.get('language') === 'zh'))
  const completed = requests.filter((r) => !r.params.has('partial'))
  assert.equal(completed.length, 2)
  assert.deepEqual(
    lines.map((l) => l.startMs),
    [0, completed[0].ms],
  )
  assert.equal(completed[0].ms + completed[1].ms, now)
})

test('到达字幕上限时已有句尾停顿，不把静音作为下一句送去识别', () => {
  const gate = new VoiceActivity()
  const results = []
  for (let i = 0; i < 570; i++) {
    const level = i < 500 ? (i % 2 ? 4000 : 16000) : 0
    const result = gate.push(
      { pcm: new Int16Array(320).fill(level), rms: level / 32768 },
      { silence: 620, maximum: 10500, adaptive: false, preferPause: true },
    )
    if (result?.event === 'final') results.push(result)
  }
  assert.deepEqual(
    results.map((r) => r.duration),
    [10500],
  )
})

test('中英混合交谈时不把中文翻译成英文覆盖原话', async () => {
  const pass = recognitionPass({ precision: true, language: 'zh-en' }, async () => ({
    text: 'Then we can discuss customer feedback. Can we meet on Friday?',
  }))
  const fast = '然后再讨论客户反馈，Can we meet on Friday?'
  assert.equal(await pass.choose(new Float32Array(80000), fast), fast)
})

test('中文短答有分歧时，只有独立复听与快稿一致才保留快稿', async () => {
  const audio = new Float32Array(14000)
  for (const [review, expected] of [
    ['不要', '不要。'],
    ['别的', '不料。'],
    ['', '不料。'],
  ]) {
    const pass = recognitionPass(
      { precision: true, language: 'zh-en', review: true },
      async () => ({ text: '不料。' }),
      false,
      () => review,
    )
    assert.equal(await pass.choose(audio, '不要。'), expected)
    assert.equal(pass.summary().fast, Number(expected === '不要。'))
  }
})

test('未启用复核、通话、数字、术语、长句都不触发短答复听', async () => {
  for (const options of [
    { review: false },
    { interactive: true },
    { fast: '三点。' },
    { terms: '项目名称' },
    { length: 48000 },
    { language: 'yue' },
  ]) {
    let checks = 0
    const pass = recognitionPass(
      { precision: true, language: 'zh', review: true, ...options },
      async () => ({ text: '不料。' }),
      options.interactive,
      () => {
        checks++
        return '不要。'
      },
    )
    assert.equal(
      await pass.choose(new Float32Array(options.length || 14000), options.fast || '不要。'),
      '不料。',
    )
    assert.equal(checks, 0)
  }
})

test('语音检测未确认文字时不生成新发言，复核不可用时保留识别结果', async () => {
  let reads = 0
  const pass = recognitionPass(
    { precision: true, review: true, language: 'zh' },
    async () => {
      reads++
      return { text: '可以。' }
    },
    false,
    () => {
      throw Error('复核不可用')
    },
  )
  const clip = new Float32Array(12000)
  assert.equal(await pass.choose(clip, ''), '')
  assert.equal(reads, 0)
  assert.equal(await pass.choose(clip, '可是。'), '可以。')
  assert.equal(reads, 1)
})

test('人声已确认但快速模型只有句点时，用两个独立本机读法找回简短否定', async () => {
  const clip = new Float32Array(19000)
  for (const [precisionText, reviewText, expected] of [
    ['不批准。', '不批准', '不批准。'],
    ['批准。', '不批准', ''],
    ['不批准。', '', ''],
    ['啊。', '啊', ''],
    ['今天是周一。', '今天是周五', ''],
  ]) {
    const pass = recognitionPass(
      { precision: true, review: true, language: 'zh-en', terms: '产品经理' },
      async ({ context }) => {
        assert.equal(context, '')
        return { text: precisionText }
      },
      false,
      () => reviewText,
    )
    assert.equal(await pass.choose(clip, '', { speech: true }), expected)
  }
})

test('未经确认的人声、通话、复核不可用都不允许从空白快稿凭空生成发言', async () => {
  for (const [interactive, speech, review] of [[true, true, true], [false, false, true], [false, true, false]]) {
    let calls = 0
    const pass = recognitionPass({ precision: true, review, language: 'zh' }, async () => {
      calls++
      return { text: '请继续。' }
    }, interactive, () => '请继续')
    assert.equal(await pass.choose(new Float32Array(16000), '', { speech }), '')
    assert.equal(calls, 0)
  }
})

test('中英自动只在两个本地读法都支持句首中文时收回翻译，保留第一读法', async () => {
  const pcm = new Int16Array(64000)
  const jobs = []
  const pass = recognitionPass(
    { language: 'zh-en', review: true, precision: true },
    async (query) => {
      jobs.push(query)
      return { text: query.spelling ? '如果，this is ready。' : 'If this is ready.' }
    },
    false,
    async () => '如果 t h i s',
  )
  const text = await pass.choose(pcm, 'Rue, this is ready.')
  assert.equal(text, '如果，this is ready。')
  assert.equal(jobs.length, 2)
  assert.equal(jobs[1].pcm, pcm)
  assert.equal(jobs[1].context, '中英混合对话')
  assert.equal(jobs[1].language, 'Chinese')
  assert.deepEqual(pass.confirm(text, 'Rue, this is ready.', '如果 t h i s'), {
    text,
    previous: 'If this is ready.',
    reason: '中英切换待复核',
  })
  assert.equal(pass.summary().languageRevised, 1)
  const next = await pass.choose(pcm, 'If this is ready.')
  assert.deepEqual(pass.confirm(next, next, ''), { text: 'If this is ready.' })
  assert.equal(jobs.length, 3)
})

test('语言复核不能改写纯英文、数字、否定、上下文、用户词表和明确指定的语言', async () => {
  for (const {
    settings,
    chat,
    base = 'If they are ready.',
    fast = 'Rue, they are ready.',
    proof = '如果 t h e y',
    other = '如果 they are ready。',
    tries = 1,
  } of [
    { fast: 'If they are ready.' },
    { fast: 'Rue, we are ready.' },
    { fast: 'No, they are ready.' },
    { fast: 'One, they are ready.' },
    { fast: 'Rue, they are ready in 15 days.' },
    { proof: '看如果 t h e y' },
    { proof: '' },
    {
      proof: () => {
        throw Error('offline')
      },
    },
    { settings: { review: false } },
    { settings: { terms: 'Unit' } },
    { settings: { language: 'en' } },
    { settings: { language: 'zh' } },
    { settings: { preview: true } },
    { chat: true },
    { other: '如果 they are not ready。', tries: 2 },
    { other: '如果 they are ready two。', tries: 2 },
    { other: '因为 they are ready。', tries: 2 },
    { other: '如果 20 they are ready。', tries: 2 },
    { other: '如果 they are ready 但还没定。', tries: 2 },
    { other: '', tries: 2 },
    { other: null, tries: 2 },
  ]) {
    let calls = 0
    const pass = recognitionPass(
      { language: 'zh-en', review: true, precision: true, ...settings },
      async ({ spelling }) => {
        calls++
        if (spelling && other === null) throw Error('optional service failed')
        return { text: spelling ? other : base }
      },
      chat,
      typeof proof === 'function' ? proof : () => proof,
    )
    const text = await pass.choose(new Int16Array(48000), fast)
    assert.equal(text, base)
    assert.deepEqual(pass.confirm(text, fast, proof), { text })
    assert.equal(calls, tries, fast + ' / ' + other)
  }
})

test('英文占多数时可复核被吞掉或拆成两个音的中文连接词，纯英文保持原样', async () => {
  for (const [first, fast, proof, retry, accept] of [
    ['Actually, we have a meeting.', 'We have a meeting.', '其实这个', '其实，we have a meeting。', true],
    [
      'First, we need another call.',
      'So she we need another call.',
      '首先 w e',
      '首先 we need another call.',
      true,
    ],
    [
      'First, we need another call.',
      'First we need another call.',
      '首先',
      '首先 we need another call.',
      false,
    ],
    ['First, we need another call.', 'We need a call.', '首先', '首先 we need another call.', false],
    ['First, we need another call.', 'We need another call.', '第二', '首先 we need another call.', false],
    [
      'First, we need another call.',
      'So not we need another call.',
      '首先',
      '首先 we need another call.',
      false,
    ],
    [
      'First, we need another call.',
      'So four we need another call.',
      '首先',
      '首先 we need another call.',
      false,
    ],
    ['First, we need another call.', 'We need another call.', '首先', '首先 we need another number.', false],
    [
      'First, we need another call.',
      'A new day we need another call.',
      '首先',
      '首先 we need another call.',
      false,
    ],
    ['First, they agree.', 'They agree.', '首先', '首先 they agree.', false],
  ]) {
    const pass = recognitionPass(
      { language: 'zh-en', review: true, precision: true },
      async ({ spelling }) => ({ text: spelling ? retry : first }),
      false,
      () => proof,
    )
    const heard = await pass.choose(new Int16Array(56000), fast)
    assert.equal(heard, accept ? retry : first, fast)
    assert.equal(!!pass.summary().languageRevised, accept)
  }
})
