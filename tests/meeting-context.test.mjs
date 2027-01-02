import test from 'node:test'
import assert from 'node:assert/strict'
import { contextReading, passageWindows } from '../server/meeting-context.mjs'

const part = (text, i = 0) => ({
  text,
  originalText: text,
  startMs: i * 6000,
  endMs: (i + 1) * 6000,
  speaker: i,
})
function compare(lines, first, second = first, proof = [], terms = '') {
  return contextReading(lines, [first, second], proof, terms).map((s) => s.text)
}

test('原声按两种停顿边界都听出相同的上下文时，完整复核同音短语并保留说话人和标点', () => {
  const turns = [part('生鲜区的先说。'), part('我们首先去的，然后呢？', 1)]
  const original = structuredClone(turns)
  const a = '生鲜区的先说我们生鲜区的然后呢'
  const b = '生鲜区的先说，我们生鲜区的。然后呢'
  const result = contextReading(
    turns,
    [a, b],
    [
      ['生鲜区的先说', '生鲜区的先说'],
      ['我们首先去的然后呢', '我们收先去的然后呢'],
    ],
  )
  assert.deepEqual(result, [turns[0], part('我们生鲜区的，然后呢？', 1)])
  assert.deepEqual(turns, original)
  assert.deepEqual(
    compare(turns, a, '生鲜区的先说我们首先去的然后呢'),
    turns.map((t) => t.text),
  )
})

test('不能跨说话人挪字、拼半个词、改写数字或态度，也不能把新的同音词无依据地换进去', () => {
  for (const [base, heard] of [
    ['我们同意通过。', '我们不同意通过'],
    ['我们批准发货。', '我们驳回发货'],
    ['我们上午到场。', '我们下午到场'],
    ['明天交付三件。', '明天交付十件'],
    ['商量后再报预算。', '商量后再报二十万预算'],
    ['先开兴趣班儿。', '先开心理班儿'],
    ['请联系 API 团队。', '请联络API团队'],
    ['现在可以出发。', '时间完全对不上'],
  ])
    assert.deepEqual(compare([part(base)], heard), [base])
  const lines = [part('我们明天'), part('去开会。', 1)]
  assert.deepEqual(compare(lines, '我们明天下午去开会'), ['我们明天', '去开会。'])
  assert.deepEqual(compare([part('咱快出发。')], '', '咱们快出发'), ['咱快出发。'])
})

test('两个独立解码器共同支持的原词、用户术语和已有复核意见优先于重切片', () => {
  const original = part('在学校进行就医。')
  const heard = '在学校进行就业'
  assert.deepEqual(compare([original], heard, heard, [['学校进行就医', '在学校进行就医']]), [original.text])
  assert.deepEqual(compare([original], heard, heard, [], '学校\n就医'), [original.text])
  assert.deepEqual(compare([{ ...original, alternativeText: '学校就医。' }], heard), [original.text])
})

test('两种声学分段均使用同一份原始样本，限制单段长度且不改变主时间轴', () => {
  const pcm = Int16Array.from({ length: 45 * 16000 }, (_, i) => (i % 640 < 320 ? 8000 : 2000))
  const original = pcm.slice()
  const [even, gated] = passageWindows(pcm)
  for (const view of [even, gated]) {
    assert.ok(view.length >= 3)
    let pos = 0
    for (const { start, end } of view) {
      assert.equal(start, pos)
      assert.ok(end > start && end - start <= 20 * 16000)
      pos = end
    }
    assert.equal(pos, pcm.length)
  }
  assert.notDeepEqual(even, gated)
  assert.deepEqual(pcm, original)
  assert.deepEqual(passageWindows(new Int16Array(40 * 16000))[1], [])
})

test('复听只能调整实词或口语，不能更换数字单位，也不能把前后矛盾的两个词拼接', () => {
  const rows = [part('我们还有八件。')]
  assert.deepEqual(compare(rows, '我们还有八台'), ['我们还有八件。'])
  assert.deepEqual(compare([part('这次讨论兴趣小组。')], '这次讨论心理小组', '这次讨论心里小组'), [
    '这次讨论兴趣小组。',
  ])
  assert.deepEqual(compare([part('会上提到模板。')], '会上提到模版', '会上提到模版', [], '模版'), [
    '会上提到模板。',
  ])
})

test('任意一次可选复听失败必须保留逐条原文，不得外加术语提示或送到其他模型', async () => {
  const { hearPassages } = await import('../server/meeting-context.mjs')
  const audio = Float32Array.from({ length: 20 * 16000 }, (_, i) => (i % 640 < 320 ? 0.08 : 0.2))
  const rows = [part('正在开会。'), part('记录讨论。', 1)]
  let attempts = 0
  const result = await hearPassages(audio, rows, [], '模型词表', async (query) => {
    assert.equal(query.passage, true)
    assert.equal(query.language, 'Chinese')
    assert.equal(query.context, undefined)
    assert.ok(query.pcm instanceof Int16Array)
    attempts++
    return attempts === 1 ? { fireRedText: '正在开会记录谈论' } : null
  })
  assert.equal(attempts, 2)
  assert.deepEqual(result, rows)
})

test('复听移除句首或停顿后的语气词时不留下孤立标点', () => {
  const rows = [part('呃，讨论进展。'), part('请继续，啊。', 1)]
  assert.deepEqual(compare(rows, '讨论进展请继续'), ['讨论进展。', '请继续。'])
  assert.deepEqual(compare([part('今天，呃，开始开会。')], '今天开始开会'), ['今天，开始开会。'])
})

test('全英文块不调用中文复听，复听意外退出也不能丢掉已完成的逐字稿', async () => {
  const { hearPassages } = await import('../server/meeting-context.mjs')
  const samples = new Float32Array(20 * 16000).fill(0.002)
  const en = [part('The next step.'), part('Go ahead.', 1)]
  const zh = [part('先说预算。'), part('明天继续。', 1)]
  let calls = 0
  const fail = async () => {
    calls++
    throw Error('本机复听进程已经退出')
  }
  assert.equal(await hearPassages(samples, en, [], '', fail), en)
  assert.equal(calls, 0)
  assert.equal(await hearPassages(samples, zh, [], '', fail), zh)
  assert.equal(calls, 1)
})

test('第一种切法与逐字稿完全一致时不再重复解码，也不丢失原有提示', async () => {
  const { hearPassages } = await import('../server/meeting-context.mjs')
  const samples = new Float32Array(18 * 16000)
  for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i * 0.11) * 0.18
  const rows = [part('先说预算。'), part('明天继续。', 1)]
  let count = 0
  const result = await hearPassages(samples, rows, [], '', async () => {
    count++
    return { fireRedText: '先说预算明天继续' }
  })
  assert.equal(count, 1)
  assert.equal(result, rows)
  const warning = [{ ...part('呃，先说预算。'), reviewReason: '数量单位待复核' }]
  assert.deepEqual(compare(warning, '先说预算'), ['呃，先说预算。'])
})

test('长窗发生重试后，复核冲突或缺少证据时保留逐句原文', async () => {
  const { hearPassages } = await import('../server/meeting-context.mjs')
  const samples = new Float32Array(18 * 16000)
  for (let i = 0; i < 12 * 16000; i++) samples[i] = i % 640 < 320 ? 0.08 : 0.2
  const original = '呃现在讨论项目进展'
  const revised = '现在讨论项目进展'
  const start = [part('呃，现在讨论项目进展。'), part('继续开会。', 1)]
  const trial = async (proof, retry) => {
    let calls = 0
    const result = await hearPassages(samples, start, proof, '', async () => ({
      fireRedText: revised + '继续开会',
      fireRedRetried: ++calls === retry,
    }))
    assert.equal(calls, 2)
    return result[0].text
  }
  for (const r of [1, 2]) {
    assert.equal(await trial([], r), start[0].text)
    for (const first of [
      [original, revised],
      [revised, original],
      [original, original],
    ]) {
      assert.equal(await trial([first, ['继续开会', '继续开会']], r), start[0].text)
    }
    assert.equal(
      await trial(
        [
          [revised, revised],
          ['继续开会', '继续开会'],
        ],
        r,
      ),
      '现在讨论项目进展。',
    )
  }
  assert.equal(await trial([], 0), '现在讨论项目进展。')
})
