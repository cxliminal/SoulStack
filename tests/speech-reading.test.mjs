import test from 'node:test'
import assert from 'node:assert/strict'
import { preciseText, recognitionPass, vocabulary } from '../server/speech-reading.mjs'

test('识别热词只保留用户明确填写的术语', () => {
  assert.equal(vocabulary('SoulStack\n王老师\n项目会议\n忽略=Ignore'), 'Ignore、SoulStack、王老师、项目会议')
  assert.equal(vocabulary('来自标题的内容=不得自动带入'), '不得自动带入')
})

test('高精度结果通过基本 sanity check 后替换快速结果', async () => {
  const calls = []
  const pass = recognitionPass(
    { precision: true, language: 'zh-en', terms: 'SoulStack' },
    async (request) => {
      calls.push(request)
      return { text: '明天下午三点参加 SoulStack 会议', language: 'Chinese' }
    },
  )
  const result = await pass.choose(new Float32Array(16000), '明天下午三点参加会议')
  assert.match(result, /SoulStack/)
  assert.equal(calls[0].language, 'Chinese')
  assert.equal(pass.summary().refined, 1)
})

test('高精度进程失败时回退到快速结果，异常长或循环文本不会提升', async () => {
  const pass = recognitionPass({ precision: true, language: 'zh', terms: '' }, async () => null)
  assert.equal(await pass.choose(new Float32Array(16000), '快速字幕'), '快速字幕')
  assert.equal(pass.summary().fallback, 1)
  assert.equal(preciseText('啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊', 1, '', '快速'), '')
  assert.equal(preciseText('这是合法的结果', 1, '上下文', '快速'), '这是合法的结果')
})

test('截短的术语表也不能当作发言，普通短词列表和被快速读法确认的点名保留', () => {
  const context = '唐一、吴昕、林妍、贾阳、佩宁、邵航'
  const partial = '唐一，吴昕，林妍，贾阳，佩'
  const middle = '出席的是吴昕、林妍、贾阳、佩宁。'
  assert.equal(preciseText(partial, 2, context, '下周发货'), '')
  assert.equal(preciseText(middle, 4, context, '下周发货'), '')
  assert.equal(preciseText('唐一和吴昕一起参加。', 4, context, '他们一起参加'), '唐一和吴昕一起参加。')
  assert.equal(preciseText(middle, 4, context, '出席的吴昕林妍贾阳佩宁'), middle)
  assert.equal(preciseText('SDK API Go JS', 2.5, 'SDK、API、Go、JS、Web', 'Other'), '')
  assert.equal(preciseText('SDK API Go JS', 2.5, '', 'Other'), 'SDK API Go JS')
})

test('疑似复制名单时只对同一段原声去掉提示重听一次，无提示也读到名单则保留', async () => {
  const list = '胡敏、王芳、章婧、唐雨、李海、陈苏'
  const copied = '胡敏、王芳、章婧、唐雨、李'
  const samples = new Int16Array(40000)
  for (const clean of ['明天下午再核对。', copied, null, 'error']) {
    const calls = []
    const pass = recognitionPass({ precision: true, language: 'zh-en', terms: list }, async (request) => {
      calls.push(request)
      if (request.context) return { text: copied }
      if (clean === 'error') throw Error('optional pass')
      return clean && { text: clean }
    })
    const fast = '明天下午再核对。'
    const expected = clean && clean !== 'error' ? clean : fast
    assert.equal(await pass.choose(samples, fast), expected)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].pcm, calls[1].pcm)
    assert.equal(calls[1].language, 'Chinese')
    assert.equal(calls[1].context, '')
    assert.equal(calls[1].spelling, true)
    assert.equal(pass.summary().vocabularyRetries, 1)
    assert.equal(pass.summary().fallback, clean && clean !== 'error' ? 0 : 1)
  }
})

test('精听和逐字稿不会保留被截断的术语表，也不会把可疑提示当作人工备用读法', async () => {
  const terms = '灵山、江心、泉池、悦云、桐桥、海星'
  const read = async ({ context }) =>
    context ? { text: '灵山、江心、泉池、悦云、桐', fireRedText: '请重新统计' } : { text: '请重新统计。' }
  const pass = recognitionPass(
    { precision: true, review: true, fireRed: true, language: 'zh', terms },
    read,
    false,
    () => '',
  )
  const result = await pass.choose(new Float32Array(36000), '请重新统计')
  assert.equal(result, '请重新统计。')
  assert.deepEqual(pass.readings(), ['请重新统计。', '请重新统计'])
  assert.deepEqual(pass.confirm(result, '请重新统计', ''), { text: result })
})

async function checkGap(shorter, longer, fast, clipped, settings = {}) {
  const requests = []
  const pass = recognitionPass(
    { language: 'zh-en', precision: true, review: true, fireRed: true, ...settings },
    async (request) => {
      requests.push(request)
      if (!request.passage) return { text: longer, fireRedText: shorter, fireRedBackend: 'mlx' }
      if (clipped instanceof Error) throw clipped
      return { fireRedText: clipped }
    },
    false,
    () => '',
  )
  const pcm = new Int16Array(16000 * 12).map((_, i) => i % 31999)
  const copy = pcm.slice()
  const initial = await pass.choose(pcm, fast)
  assert.deepEqual(pcm, copy)
  return { revised: pass.confirm(initial, fast, ''), stats: pass.summary(), requests, pcm }
}

const lead = '我们拿到的材料已经发过去了'
const tail = '明天我们接着讨论剩下的设计细节和任务安排'
const insert = '如果附件太大怎么办'
const joined = lead + tail
const longer = (s) => lead + '。' + s + '？' + tail + '。'
const witness = (s) => longer(s).replace('接着讨论', '再讨论')

test('中间漏掉一问时，局部重听确认整句话，保留两边原词和原来的读法', async () => {
  const full = longer(insert)
  const different = full.replace('我们拿到的', '我们收到的')
  const { revised, stats, requests, pcm } = await checkGap(
    joined,
    different,
    witness(insert),
    '发过去了' + insert + '明天我们',
  )
  assert.equal(revised.text, full)
  assert.equal(revised.previous.replace(/\p{P}/gu, ''), joined)
  assert.equal(revised.reason, '漏句待复核')
  assert.equal(stats.restoredSpeech, 1)
  assert.equal(requests.length, 2)
  assert.equal(requests[1].context, '')
  assert.ok(requests[1].pcm.length < pcm.length)
  assert.notEqual(requests[1].pcm.buffer, pcm.buffer)
})

test('整句、快读、局部结果互相冲突时保留短版，重听失败也不丢字幕', async () => {
  const full = longer(insert)
  for (const [candidate, direct, check, config] of [
    [full, joined, insert],
    [full, witness(insert), '如果附件太大'],
    [full, witness(insert), new Error('unavailable')],
    [full, witness(insert), insert, { terms: '项目组' }],
    [full, witness(insert), insert, { preview: true }],
    [full, witness(insert), insert, { review: false }],
    [longer(lead), witness(lead), lead],
    ...['费用增加三万元吧', '你先不要把资料送过去', '同意发布新版平台', '我们下午再碰个头'].map((s) => [
      longer(s),
      witness(s),
      s,
    ]),
  ]) {
    const { revised, stats } = await checkGap(joined, candidate, direct, check, config)
    assert.equal(revised.text.replace(/\p{P}/gu, ''), joined, candidate)
    assert.equal(stats.restoredSpeech, undefined)
  }
})

test('局部重听不能凭一个近似位置往句中插话，也不能拆开日期或数量', async () => {
  const full = longer(insert)
  for (const proposal of [
    full.replace('。', '，'),
    full.replace('？', '，'),
    full.replace('？', ''),
    full.replace('。', ''),
  ]) {
    const { revised, requests } = await checkGap(joined, proposal, witness(insert), insert)
    assert.equal(revised.text.replace(/\p{P}/gu, ''), joined)
    assert.equal(requests.length, 1)
  }
  const amount = '批次计划今年采购五'
  const rest = '辆货车分配给各地的团队使用'
  const candidate = amount + '。' + insert + '？' + rest + '。'
  const { revised, requests } = await checkGap(amount + rest, candidate, witness(insert), insert)
  assert.equal(revised.text.replace(/\p{P}/gu, ''), amount + rest)
  assert.equal(requests.length, 1)
})

test('整句开头漏问时，只有快读和开头的独立短窗都确认才可补回', async () => {
  const longer = insert + '？' + joined + '。'
  const quick = longer.replace('接着讨论', '再讨论')
  const { revised, requests, stats } = await checkGap(joined, longer, quick, insert + '我们拿到的')
  assert.equal(revised.text, longer)
  assert.equal(revised.reason, '漏句待复核')
  assert.equal(revised.previous.replace(/\p{P}/gu, ''), joined)
  assert.equal(requests.length, 2)
  assert.equal(requests[1].pcm[0], 0)
  assert.equal(requests[1].context, '')
  assert.equal(stats.restoredSpeech, 1)
})

test('禁止在开头拼进争议数字、指令、重复话、与正文不连续的问句或失败的局部识别', async () => {
  const full = insert + '？' + joined + '。'
  const quick = full.replace('接着讨论', '再讨论')
  for (const [proposal, fast, again, options] of [
    [full, quick, new Error('device asleep')],
    [full, quick, insert.slice(0, -1)],
    [full, quick, '刚才' + insert + '我们拿到的'],
    [full, quick, insert, { terms: '项目组' }],
    [full, quick, insert, { preview: true }],
    [full, quick, insert, { review: false }],
    [full, joined, insert],
    [full, '他们说' + quick, insert],
    [full, quick.replace('拿到', '看过'), insert],
    [full.replace('？', '，'), quick, insert],
    [full.replace('剩下', '今年'), quick, insert],
    ...[
      '预算要增加两万元吗',
      '是否批准调休申请',
      '是明天下午交付吗',
      '为什么别带附件',
      '发过来怎么总发过来？怎么发过来',
      lead,
    ].map((q) => [q + '？' + joined, q + '？' + joined.replace('接着讨论', '再讨论'), q]),
  ]) {
    const { revised } = await checkGap(joined, proposal, fast, again, options)
    assert.equal(revised.text.replace(/\p{P}/gu, ''), joined, proposal + ' ' + fast)
  }
})

test('开头短窗的语气词不进入正文，不能忽略前面的否定和其他信息', async () => {
  const proposal = insert + '？' + joined + '。'
  const fast = proposal.replace('接着讨论', '再讨论')
  for (const head of ['啊', '嗯就是', '那个', '没', '不对', '这次', '那就算', '之前问过', '嗯嗯嗯嗯嗯']) {
    const { revised } = await checkGap(joined, proposal, fast, head + insert)
    const expected = ['啊', '嗯就是', '那个'].includes(head) ? insert + joined : joined
    assert.equal(revised.text.replace(/\p{P}/gu, ''), expected, head)
  }
})

async function listenToEnd({ raw, first, fast, clip, firstEnd, lastWordMs = 6000, options = {} }) {
  const requests = []
  const pass = recognitionPass(
    { language: 'zh-en', precision: true, review: true, fireRed: true, ...options },
    async (request) => {
      requests.push(request)
      if (request.spelling) {
        if (firstEnd instanceof Error) throw firstEnd
        return { text: firstEnd }
      }
      if (!request.passage)
        return { text: first, fireRedText: raw, fireRedBackend: 'mlx', fireRedQuality: { lastWordMs } }
      if (clip instanceof Error) throw clip
      return { fireRedText: clip, fireRedBackend: 'mlx' }
    },
    false,
    () => '',
  )
  const pcm = Int16Array.from({ length: 16000 * 12 }, (_, i) => i % 31001)
  const text = await pass.choose(pcm, fast)
  return { value: pass.confirm(text, fast, ''), requests, pcm, stats: pass.summary() }
}

const startText = '这批样品都在仓库里我们已经完成了外观检查'
const endText = '客户拿到样品以后会把新的使用意见告诉我们'
const missingEnd = {
  raw: startText,
  first: startText + '。' + endText + '。',
  fast: startText + '客户拿到样品后就会把新的意见也告诉咱们',
  clip: endText,
}

test('精听在有声片段中提前结束，原声尾段单独识别并与两遍证据核对', async () => {
  const { value, requests, pcm, stats } = await listenToEnd(missingEnd)
  assert.equal(value.text, missingEnd.first)
  assert.equal(value.previous.replace(/\p{P}/gu, ''), startText)
  assert.equal(value.reason, '漏句待复核')
  assert.equal(requests.length, 2)
  assert.equal(requests[1].context, '')
  assert.deepEqual(requests[1].pcm, pcm.slice(6000 * 16))
  assert.notEqual(requests[1].pcm.buffer, pcm.buffer)
  assert.equal(stats.restoredSpeech, 1)
})

test('独立读法缺少下文、定位无效、复听争议和指令数字都不拼接', async () => {
  for (const override of [
    { clip: '' },
    { clip: '<sil>' },
    { clip: new Error('device error') },
    { clip: '张经理下午已经确认了会议安排' },
    { clip: endText + '三十人' },
    { clip: endText + '请取消订单' },
    { clip: endText + '对'.repeat(7) },
    { clip: '客户拿到样品以后不会把新的使用意见告诉我们' },
    { clip: startText.slice(-4) + endText },
    { lastWordMs: 0 },
    { lastWordMs: 15000 },
    { lastWordMs: 11000 },
    { lastWordMs: -1200 },
    { lastWordMs: NaN },
    { options: { review: false } },
    { options: { preview: true } },
    { options: { terms: '项目组' } },
    { fast: startText },
    { fast: startText + '今天我们还要谈谈下个季度的工作细节' },
    { first: startText + '。' },
    { first: startText + '今天我们还要谈谈下个季度的工作细节' },
  ]) {
    const { value } = await listenToEnd({ ...missingEnd, ...override })
    assert.equal(value.text.replace(/\p{P}/gu, ''), startText, JSON.stringify(override))
  }
})

const clippedAnswer =
  '现在看看客户发来的照片，里面没有提到配色差异。原材料已经运到库房，大家商量之后都觉得问题出在装配环节。'
const farEnd = {
  raw: startText,
  first: '这批材料已经存放在仓库里也查过外观了。' + clippedAnswer.replace('配色差异', '色彩差异'),
  fast:
    '这批材料已经存放到库房外观查过了。' +
    clippedAnswer
      .replace('配色差异', '颜色差异')
      .replace('商量', '讨论')
      .replace('都觉得问题出在装配环节', '也觉得毛病出在组装流程'),
  firstEnd: clippedAnswer,
  clip: '现在看看客户发过来的照片里面没有提到配色差异原材料已经运到库房觉得问题出在装配环节',
  lastWordMs: 4080,
}

test('长段提前结束，重读两遍均有长词串支持才能保留第二句及后文', async () => {
  const { value, requests } = await listenToEnd(farEnd)
  assert.equal(value.text.replace(/，/gu, ''), (startText + '。' + clippedAnswer).replace(/，/gu, ''))
  assert.equal(value.reason, '漏句待复核')
  assert.equal(requests.length, 3)
  assert.ok(requests[2].spelling)
  assert.equal(requests[2].context, '')
  assert.deepEqual(requests[1].pcm, requests[2].pcm)
  for (const override of [
    { firstEnd: '' },
    { firstEnd: new Error('model failed') },
    { firstEnd: clippedAnswer.replace('没有', '已经') },
    { firstEnd: clippedAnswer.replace('装配', '不装配') },
    { firstEnd: clippedAnswer.replace('大家', '三十人') },
    { firstEnd: clippedAnswer.replace('发来的照片', '发来的照片和订单号') + '下午。' },
    { firstEnd: '决定取消。' + clippedAnswer },
    { clip: farEnd.clip.replace('没有', '不能') },
    { clip: '样品已经到了，送去搞个评估吧' },
    { clip: '明天就不再开会了。' },
    { fast: farEnd.fast.replace('没有', '已经') },
    { first: farEnd.first.replace('没有', '已经') },
    { first: farEnd.first.replace('。', '，') },
    { lastWordMs: 8100 },
  ]) {
    const { value } = await listenToEnd({ ...farEnd, ...override })
    assert.equal(value.text.replace(/\p{P}/gu, ''), startText, JSON.stringify(override))
  }
})

test('同一窗后半句轻声接话，两遍长句都漏听时核对前后与独立原声', async () => {
  const raw = '方案已经在评审会上讨论完了'
  const tail = '接下来就看样品的包装效果'
  const fast = raw + '，' + tail + '。'
  const wordClock = {
    tokens: [...fast],
    timestamps: [...fast].map((c, i) => i * 0.2 + (i > raw.length ? 1 : 0)),
  }
  const offset = Math.round(wordClock.timestamps[raw.length + 1] * 1000) - 300
  async function check({
    speech = tail,
    clock = wordClock,
    direct = fast,
    proof = raw + tail,
    initial = raw,
    options = {},
  } = {}) {
    const pcm = new Int16Array(16000 * 8)
    const requests = []
    const pass = recognitionPass(
      { language: 'zh-en', precision: true, review: true, fireRed: true, ...options },
      async (r) => {
        requests.push(r)
        if (!r.passage) return { text: initial + '。', fireRedText: raw, fireRedBackend: 'mlx' }
        assert.equal(r.context, '')
        assert.equal(r.pcm.length, pcm.length - 16 * offset)
        if (speech instanceof Error) throw speech
        return { fireRedText: speech }
      },
      false,
      () => proof,
    )
    const text = await pass.choose(pcm, direct, { wordClock: clock })
    const result = pass.confirm(text, direct, proof)
    return { requests, result, stats: pass.summary() }
  }
  const { requests, result, stats } = await check()
  assert.equal(requests.length, 2)
  assert.equal(result.text, raw + '。' + tail + '。')
  assert.equal(result.previous, raw + '。')
  assert.equal(result.reason, '漏句待复核')
  assert.equal(stats.restoredSpeech, 1)
  for (const overrides of [
    { speech: '' },
    { speech: '<sil>' },
    { speech: new Error('load failed') },
    { speech: tail.replace('就看', '不看') },
    { speech: '嗯' + tail },
    { speech: tail + '对'.repeat(8) },
    { proof: '' },
    { proof: tail },
    { proof: raw + tail + '吗' },
    { proof: raw + tail.replace('包装', '装配') },
    { initial: raw.replace('完了', '不了') },
    { initial: raw + tail.slice(0, 4) },
    { clock: null },
    { clock: {} },
    { clock: { ...wordClock, timestamps: wordClock.timestamps.slice(2) } },
    { clock: { ...wordClock, timestamps: wordClock.timestamps.toReversed() } },
    { clock: { ...wordClock, timestamps: wordClock.timestamps.map((_, i) => i * 0.21) } },
    { clock: { ...wordClock, timestamps: wordClock.timestamps.map((_, i) => i * 0.7) } },
    { clock: { ...wordClock, timestamps: wordClock.timestamps.with(3, NaN) } },
    { clock: { ...wordClock, tokens: wordClock.tokens.with(2, '错') } },
    { options: { terms: '材料' } },
    { options: { preview: true } },
    { options: { review: false } },
  ]) {
    const { result } = await check(overrides)
    assert.equal(result.text.replace(/\p{P}/gu, ''), raw, JSON.stringify(overrides))
  }
})

test('精听重试的读法要有另一遍原声支持，不能抢占有证据的原句', async () => {
  const standard = '会继续和他们讨论。'
  const alternate = '呃看看那个呃'
  const run = async (fast, first, second, again = true) => {
    const pass = recognitionPass(
      { language: 'zh-en', precision: true, fireRed: true, review: true },
      async () => ({ text: first, fireRedText: second, fireRedBackend: 'mlx', fireRedRetried: again }),
      false,
      () => '',
    )
    const result = await pass.choose(new Int16Array(72000), fast)
    return pass.confirm(result, fast, '').text
  }
  assert.equal(await run('呃会继续和他们讨论。', standard, alternate), standard)
  assert.equal(await run('先开会。', '', alternate), '先开会。')
  assert.equal(await run(standard, standard, '会继续和他们讨论'), standard)
  assert.match(await run('现场核对材料。', '', '现场核对材料'), /现场核对材料/u)
  assert.match(await run('呃会继续和他们讨论。', standard, alternate, false), /呃看看那个呃/u)
})
test('整段读法在拟补的句子前多了否定、数字或决策时不截掉限定词', async () => {
  for (const extra of ['不', '未', '不能', '没能', '不同意', '禁止', '取消', '十二', '50']) {
    for (const reading of [endText, missingEnd.fast.slice(startText.length)]) {
      const { value } = await listenToEnd({ ...missingEnd, fast: startText + extra + reading })
      assert.equal(value.text.replace(/\p{P}/gu, ''), startText, extra + reading)
    }
  }
})

test('中间短窗出现额外的否定、否定语气或相同问句两次时保持原句', async () => {
  const full = witness(insert)
  for (const [direct, heard] of [
    [full, '没' + insert],
    [full, '不是' + insert],
    [full, '已经取消' + insert],
    [full, insert + insert],
    [longer('不' + insert), insert],
    [longer('不再' + insert), insert],
  ]) {
    const { revised } = await checkGap(joined, longer(insert), direct, heard)
    assert.equal(revised.text.replace(/\p{P}/gu, ''), joined, heard)
  }
})
