import test from 'node:test'
import assert from 'node:assert/strict'
import { scoreSpeakers, scoreSpeakerText, scoreText } from '../scripts/evaluate-meeting.mjs'

const label = (start, duration, id) =>
  ['SPEAKER', 'sample', 1, start, duration, '<NA>', '<NA>', id, '<NA>', '<NA>'].join(' ')
const turn = (start, end, speaker, text = '') => ({ startMs: start * 1000, endMs: end * 1000, speaker, text })

test('评估时全场只匹配一次身份，允许任意编号顺序，短暂抢话也计入时长', () => {
  const rttm = [label(0, 4, 'a'), label(3, 6, 'b')].join('\n')
  const data = { durationMs: 10000, segments: [turn(0, 4, 5), turn(3, 9, 3)] }
  assert.equal(scoreSpeakers(data, rttm).der, 0)
  data.segments = [turn(0, 4, 5), turn(4, 5, -1), turn(5, 7, 3), turn(7, 8, 5), turn(8, 10, 3)]
  assert.deepEqual(scoreSpeakers(data, rttm), {
    referenceSpeakers: 2,
    groups: 2,
    referenceSeconds: 10,
    overlapSeconds: 1,
    missedPercent: 20,
    extraPercent: 10,
    confusedPercent: 10,
    der: 40,
  })
})

test('相邻或同一人重叠标注不会重复计分，跨录音或空白参考稿拒绝评分', () => {
  const data = { durationMs: 3200, segments: [turn(0, 3.2, 7)] }
  const rttm = [label(0, 1, 'a'), label(0.5, 1.5, 'a'), label(2, 3, 'a')].join('\n')
  assert.equal(scoreSpeakers(data, rttm).der, 0)
  assert.throws(() => scoreSpeakers(data, rttm.replace('sample', 'other')))
  assert.throws(() => scoreText(data, ''))
})

test('字符评估按起点排序，保留数字差异，移除标点、空白和语料标注', () => {
  const grid = 'xmin = 1\nxmax = 2\ntext = "Ａ<sil>Ｉ 2！"\nxmin = 0\nxmax = 1\ntext = "项目"\n'
  assert.deepEqual(
    scoreText({ durationMs: 2000, segments: [turn(1, 2, 4, 'ai3'), turn(0, 1, 3, '项目。')] }, grid),
    { referenceChars: 5, errors: 1, cer: 20 },
  )
})

test('离线复测按录音帧计时并完整收尾，静音与连续长句不重复记入', async () => {
  const { replayCaptions } = await import('../scripts/evaluate-captions.mjs')
  const frames = Array.from({ length: 875 }, (_, i) =>
    Int16Array.from({ length: 320 }, (_, j) =>
      Math.round((i >= 730 && i < 740 ? 0 : i % 2 ? 4000 : 10000) * Math.sin((Math.PI * j) / 16)),
    ),
  )
  const seen = []
  const worker = {
    async run({ pcm, precision, caption }) {
      assert.ok(precision && caption)
      seen.push(pcm.length)
      return { text: '语音', recognition: { refined: 1 } }
    },
  }
  const data = await replayCaptions(frames, worker, { precision: true, terms: '语音=测试' })
  assert.equal(data.durationMs, 17500)
  assert.equal(data.metrics.refined, 2)
  assert.equal(data.segments[0].endMs, data.segments[1].startMs)
  assert.equal(data.segments[1].endMs, 17500)
  assert.equal(data.segments[0].text, '测试')
  assert.equal(
    seen.reduce((a, b) => a + b),
    16000 * 17.5,
  )
})

test('预览复测使用相同的音频前缀，标注只参与取时间和事后评分', async () => {
  const { evaluatePreviews } = await import('../scripts/evaluate-previews.mjs')
  const grid = [
    [0.1, 1, '先说'],
    [1.25, 1.8, '甲'],
    [2.3, 3.4, '乙'],
    [5.1, 7.2, '后说'],
    [8.5, 12, '文件之外'],
  ]
    .map(([a, b, s]) => 'xmin = ' + a + '\nxmax = ' + b + '\ntext = "' + s + '"\n')
    .join('')
  const frames = Array.from({ length: 400 }, (_, i) => new Int16Array(320).fill(i))
  const seen = []
  const stats = await evaluatePreviews(
    () => frames,
    grid,
    async (pcm, stream) => {
      assert.equal(typeof stream, 'string')
      assert.ok(pcm instanceof Int16Array)
      assert.ok(pcm.length <= 16000 * 16)
      seen.push({ start: pcm[0], end: pcm.at(-1), stream })
      return { text: ['先说甲', '先说甲一', '后说'][seen.length - 1] }
    },
  )
  assert.equal(stats.windows, 3)
  assert.equal(stats.continued, 1)
  assert.equal(stats.referenceChars, 9)
  assert.equal(stats.errors, 1)
  assert.equal(seen[0].stream, seen[1].stream)
  assert.notEqual(seen[1].stream, seen[2].stream)
  assert.deepEqual(
    seen.map((p) => [p.start, p.end]),
    [
      [2, 95],
      [2, 175],
      [243, 365],
    ],
  )
  assert.ok(!JSON.stringify(stats).includes('先说'))
})

test('定量检查按句匹配术语和否定表达，相同数量不能被重复记为命中', async () => {
  const { scorePhrase } = await import('../scripts/evaluate-meeting-probes.mjs')
  const label = ['下周三请李工不要安装十台，另十台待定。', '李工', '不要', '周三 十台 十台']
  const score = scorePhrase(label, '星期三请李工不要安装10台。')
  assert.deepEqual(score.terms, [1, 1])
  assert.deepEqual(score.numbers, [2, 3])
  assert.deepEqual(score.critical, [1, 1])
  assert.deepEqual(scorePhrase(label, '周三，请李工安装十台。').critical, [0, 1])
  assert.ok(score.errors > 0)
})

test('两项金额位置颠倒不能把二者同时算对，也不能用错误单位顶替', async () => {
  const { scorePhrase } = await import('../scripts/evaluate-meeting-probes.mjs')
  const label = ['预付五万元，尾款八万元，交付十件。', '', '', '五万元 八万元 十件']
  assert.deepEqual(scorePhrase(label, '预付八万元，尾款五万元，交付十件。').numbers, [2, 3])
  assert.deepEqual(scorePhrase(label, '预付五万元，尾款八万元，交付十台。').numbers, [2, 3])
  assert.deepEqual(scorePhrase(label, '预付5万元，尾款8万元，交付10件。').numbers, [3, 3])
})

test('带分钟的时刻必须完整且顺序正确，报对小时也不能得到半个命中', async () => {
  const { scorePhrase } = await import('../scripts/evaluate-meeting-probes.mjs')
  const test = ['周一三点半开始，五点十五分结束。', '', '', '周一 三点半 五点十五分']
  assert.deepEqual(scorePhrase(test, '星期一 03:30 开始，05:15 结束。').numbers, [3, 3])
  assert.deepEqual(scorePhrase(test, '周一三点十五分开始，五点半结束。').numbers, [1, 3])
  assert.deepEqual(scorePhrase(test, '周一三点开始，五点结束。').numbers, [1, 3])
})

test('整点不能计为半点，增加否定词和长词里碰巧出现的缩写也不能计分', async () => {
  const { scorePhrase } = await import('../scripts/evaluate-meeting-probes.mjs')
  const label = ['九点暂停 API 测试。', 'API', '暂停', '九点']
  const miss = scorePhrase(label, '九点半不暂停 RAPID 测试。')
  const hit = scorePhrase(label, '09:00 暂停 A P I 测试。')
  for (const key of ['numbers', 'terms', 'critical']) {
    assert.deepEqual(miss[key], [0, 1])
    assert.deepEqual(hit[key], [1, 1])
  }
  assert.deepEqual(scorePhrase(label, '09:05 暂停 API 测试。').numbers, [0, 1])
})

test('复测长录音的中段时重置标注时钟，跨界人声只计入选定区间', async () => {
  const { excerptLabels } = await import('../scripts/evaluate-aishell4.mjs')
  const grid =
    'xmin = 2\nxmax = 3\ntext = "之前"\nxmin = 4.5\nxmax = 7\ntext = "开始"\nxmin = 8\nxmax = 9\ntext = "之后"'
  const refs = excerptLabels(grid, [label(3, 3, 'a'), label(7, 3, 'b')].join('\n'), 4, 8)
  const data = { durationMs: 4000, segments: [turn(0, 2, 0, '开始。'), turn(3, 4, 1, '')] }
  assert.equal(scoreText(data, refs.grid).errors, 0)
  assert.equal(scoreSpeakers(data, refs.rttm).der, 0)
})

test('会议词表按出现顺序逐次核对，错序、重复和单位错误不能算作全部命中', async () => {
  const { scoreFields } = await import('../scripts/evaluate-aishell4.mjs')
  const rows = [
    { startMs: 0, text: '销售目标周五提交，预算四万元。' },
    { startMs: 2000, text: '项目结束再检查预算和五套设备。' },
  ]
  const grid =
    'xmin = 0\nxmax = 1\ntext = "销售目标周五提交，预算四万元。"\n' +
    'xmin = 2\nxmax = 3\ntext = "项目结束再检查预算和五套设备。"\n'
  const score = (segments) => scoreFields({ durationMs: 4000, segments }, grid)
  assert.deepEqual(score(rows).terms, { matched: 5, reference: 5, predicted: 5 })
  const wrong = score([{ startMs: 0, text: '销售目标星期五提交。项目预算4万元，五台设备。' }])
  assert.deepEqual(wrong.terms, { matched: 4, reference: 5, predicted: 4 })
  assert.deepEqual(wrong.quantities, { matched: 2, reference: 3, predicted: 3 })
  const extra = score([{ startMs: 0, text: '一个项目，周五四万元，五套设备。' }])
  assert.deepEqual(extra.quantities, { matched: 3, reference: 3, predicted: 4 })
  assert.deepEqual(extra.excludingYiGe, { matched: 3, reference: 3, predicted: 3 })
  assert.equal(score([{ startMs: 0, text: '四万元，五套设备，周五' }]).quantities.matched, 2)
})

test('声调对照组只变动是与十，独立复测使用其他句子和声音', async () => {
  const { toneProbes, scorePhrase } = await import('../scripts/evaluate-meeting-probes.mjs')
  const dev = toneProbes(false)
  const held = toneProbes(true)
  assert.equal(dev.length, 36)
  assert.equal(held.length, 54)
  assert.equal(
    held.some((h) => dev.some((d) => d.voice === h.voice || d.test[0] === h.test[0])),
    false,
  )
  for (const inputs of [dev, held]) {
    for (let i = 0; i < inputs.length; i += 2) {
      const [a, b] = inputs.slice(i, i + 2)
      assert.equal(a.voice, b.voice)
      assert.equal(a.rate, b.rate)
      assert.equal(a.test[0].replace('是', '十'), b.test[0])
      for (const [label, other] of [
        [a, b],
        [b, a],
      ]) {
        assert.deepEqual(scorePhrase(label.test, label.test[0]).numbers, [1, 1])
        assert.deepEqual(scorePhrase(label.test, other.test[0]).numbers, [0, 1])
      }
    }
  }
})

test('双人抢话按开始时间计字符错序，另查同一时段的相邻字覆盖且每次只算一次', async () => {
  const { pairCoverage } = await import('../scripts/evaluate-aishell4.mjs')
  const grid = [
    [1, 4, '甲乙丙'],
    [2, 5, '丁戊己'],
    [2, 5, '丁戊己'],
    [6, 8, '庚辛壬'],
  ]
    .map(([a, b, t]) => 'xmin = ' + a + '\nxmax = ' + b + '\ntext = "' + t + '"')
    .join('\n')
  const data = {
    durationMs: 10000,
    segments: [
      { startMs: 2000, endMs: 4000, text: '丁戊己，甲乙丙' },
      { startMs: 7000, endMs: 7900, text: '庚辛' },
      { startMs: 9000, endMs: 10000, text: '丁戊己辛壬' },
    ],
  }
  assert.ok(scoreText(data, grid).errors > 0)
  assert.deepEqual(pairCoverage(data, grid), {
    solo: { matched: 1, reference: 2 },
    overlapping: { matched: 4, reference: 6 },
  })
})

test('低声区确认组使用不同原句，两个数字读法严格成对，八种声音均衡覆盖', async () => {
  const { toneProbes, confirmationProbes, scorePhrase } =
    await import('../scripts/evaluate-meeting-probes.mjs')
  const prior = new Set([...toneProbes(false), ...toneProbes(true)].map((row) => row.test[0]))
  const inputs = confirmationProbes()
  assert.equal(inputs.length, 64)
  assert.deepEqual(
    Object.values(Object.groupBy(inputs, (r) => r.voice)).map((rows) => rows.length),
    Array(8).fill(8),
  )
  for (let i = 0; i < inputs.length; i++) {
    const row = inputs[i],
      mate = inputs[i ^ 1]
    assert.equal(prior.has(row.test[0]), false)
    assert.equal(row.voice, mate.voice)
    assert.equal(row.rate, mate.rate)
    assert.deepEqual(scorePhrase(row.test, row.test[0]).numbers, [1, 1])
    assert.deepEqual(scorePhrase(row.test, mate.test[0]).numbers, [0, 1])
  }
})

test('数字读错，即使有正确的候选也计错，发言人提示不能抵消漏报', async () => {
  const { scoreProbe } = await import('../scripts/evaluate-meeting-probes.mjs')
  const phrase = ['预算是九万元', '', '', '九万元']
  const score = (reviewReason) =>
    scoreProbe(phrase, {
      segments: [{ text: '预算十九万元。', alternativeText: phrase[0], reviewReason }],
    })
  assert.deepEqual(score('数字待复核').numbers, [0, 1])
  assert.equal(score('短发言 · 数字待复核').missedWithoutWarning, 0)
  assert.equal(score('短发言').missedWithoutWarning, 1)
  assert.equal(score('数量单位待复核').numberWarning, 1)
})

test('屏幕命中按每句说完后的时限计分，重复句话、空屏、迟到和未观测的字幕分别处理', async () => {
  const { visibleByDeadline } = await import('../scripts/evaluate-meeting.mjs')
  const grid = 'xmin = 0\nxmax = 1\ntext = "同意。"\nxmin = 2\nxmax = 3\ntext = "同意。"'
  const changes = [
    { atMs: 950, text: '同' },
    { atMs: 1800, text: '同意' },
    { atMs: 4100, text: '同意同意' },
  ]
  const score = (observedMs) => visibleByDeadline({ durationMs: 3000, observedMs, changes }, grid)
  assert.deepEqual(score(6200), [
    { delayMs: 0, matched: 1, reference: 4 },
    { delayMs: 1000, matched: 2, reference: 4 },
    { delayMs: 3000, matched: 4, reference: 4 },
  ])
  assert.equal(score(3100)[2].reference, 0)
  changes.splice(1, 0, { atMs: 985, text: '' })
  assert.equal(score(3000)[0].matched, 0)
})

test('报号与约数用固定音色和语速复测，完整保留前导零、重复位和组间顺序', async () => {
  const { numberProbes, numberHit } = await import('../scripts/meeting-number-probes.mjs')
  const { scoreProbe } = await import('../scripts/evaluate-meeting-probes.mjs')
  const voices = Array.from({ length: 8 }, (_, i) => String(i))
  for (const [mode, count] of [
    ['--codes', 32],
    ['--serials', 64],
    ['--estimates', 48],
  ]) {
    const cases = numberProbes(mode, voices)
    assert.equal(cases.length, count)
    for (const { test, voice, rate, target } of cases) {
      assert.ok(voices.includes(voice) && rate > 100)
      assert.deepEqual(scoreProbe(test, { segments: [{ text: test[0] }] }, target).numbers, [1, 1])
    }
  }
  const target = { kind: 'code', value: '零幺幺，五六七' }
  const label = '核对编号零幺幺，五六七。'
  assert.ok(numberHit(target, label, '核对编号 011，567。'))
  for (const heard of [
    '11567',
    '01567',
    '567011',
    'P011567',
    '011月567',
    '0115678',
    '十零幺幺五六七',
    '九个编号011567',
  ]) {
    assert.equal(numberHit(target, label, heard), false)
  }
  assert.ok(numberHit({ kind: 'exact', value: '十九年' }, '', '持续19年'))
  assert.equal(numberHit({ kind: 'approx', value: '十几年' }, '', '持续十九年'), false)
  assert.equal(numberHit({ kind: 'exact', value: '十九年' }, '', '持续十几年'), false)
})

test('报号与中英对照要核对完整字母和数字顺序，保留开头的零、重复和位值', async () => {
  const { spellingHit } = await import('../scripts/evaluate-meeting-probes.mjs')
  assert.equal(spellingHit('--mixed', '请核对WiFi', '核对一下 Wi-fi。'), true)
  assert.equal(spellingHit('--mixed-plain', '请核对HiFi', '核对 WiFi。'), false)
  assert.equal(spellingHit('--mixed', '查一下API', 'RAPID'), false)
  assert.equal(spellingHit('--letters', '机号Ｇ四零幺幺', '机号 G4011。'), true)
  for (const v of ['4011', 'G411', 'G401', 'G四十一一', 'G4011E', 'GG4011', '4011G']) {
    assert.equal(spellingHit('--letters', '机号G四零幺幺', v), false)
  }
  assert.equal(spellingHit('--opposed', '尾号E零七七', '尾号一零七七'), false)
  assert.equal(spellingHit('--opposed', '转分机三一零四', '转三七三一零四'), false)
})

test('读音对照要求相邻两个字能在最小编辑距离中对齐，句尾同词不能替代开头错字', async () => {
  const { alignedPair } = await import('../scripts/evaluate-meeting.mjs')
  assert.equal(alignedPair('结果是九台', '结果，是九台。', 2), true)
  assert.equal(alignedPair('结果是九台', '估算的结果，是九台。', 2), true)
  assert.equal(alignedPair('这次是九台，上次是九台', '这次十九台，上次是九台', 2), false)
  assert.equal(alignedPair('结果是九台', '结果是七台', 2), false)
  assert.equal(alignedPair('第二次', '第二次', 2), false)
})

test('far-field scoring keeps simultaneous tiers, omits empty gaps and rejects a split phrase', async () => {
  const { farFieldLabels } = await import('../scripts/evaluate-aishell4.mjs')
  const turn = (a, b, text) => `xmin = ${a}\nxmax = ${b}\ntext = "${text}"`
  const raw = [
    'item []:',
    'item [1]:',
    turn(0, 1, ''),
    turn(1, 3, '同时'),
    turn(6, 7, '下句'),
    'item [2]:',
    turn(0.3, 0.5, '  '),
    turn(1, 2, '另一位'),
    turn(3, 4, '收到'),
  ].join('\n')
  const { grid, rttm } = farFieldLabels('cut', raw, 5)
  assert.deepEqual(grid.match(/[\u3400-\u9fff]+/gu), ['另一位', '同时', '收到'])
  assert.deepEqual(rttm.match(/speaker\d+/gu), ['speaker1', 'speaker0', 'speaker1'])
  assert.throws(() => farFieldLabels('cut', raw, 2.9))
  assert.throws(() => farFieldLabels('cut', '', 5))
})

test('专名对照使用统一词表，整句必须保留易混词且不能引入无关人名', async () => {
  const { nameProbes, nameResult, nameVocabulary } = await import('../scripts/meeting-name-probes.mjs')
  const probes = nameProbes()
  const vocab = nameVocabulary.split('\n')
  assert.equal(new Set(vocab).size, 24)
  assert.equal(probes.length, 96)
  for (let i = 0; i < probes.length; i += 2) {
    const a = probes[i],
      b = probes[i + 1]
    assert.deepEqual([a.rate, a.voice], [b.rate, b.voice])
    assert.equal(a.group, 'mentions')
    assert.equal(b.group, 'controls')
    assert.ok(vocab.includes(a.test[1]))
    assert.ok(!vocab.some((t) => b.test[0].includes(t)))
    for (const row of [a, b]) {
      const heard = (text) => nameResult(row, { segments: [{ text }] })
      assert.ok(heard(row.test[0]).hit)
      assert.ok(!heard('').hit)
      assert.ok(!heard(row.test[0] + vocab.at(-1)).hit)
      assert.equal(heard(vocab.at(-1)).unrelatedName, 1)
    }
  }
  const [mention, control] = probes
  const missed = nameResult(mention, {
    segments: [{ text: control.test[0], alternativeText: mention.test[0] }],
  })
  assert.equal(missed.hit, false)
  assert.equal(missed.recoveredName, 1)
})

test('中英混说按汉字和英文单词计分，两种语言的独立错误不能相加', async () => {
  const { scoreCodeSwitch } = await import('../scripts/evaluate-meeting.mjs')
  const result = scoreCodeSwitch('先切换到Ｄｏｃｋｅｒ，再说 Zoom。', '先切换到 doctor，再说 zoom。')
  assert.deepEqual(result, {
    referenceChars: 16,
    errors: 2,
    tokens: 8,
    edits: 1,
    english: 2,
    englishEdits: 1,
    han: 6,
    hanEdits: 0,
  })
  const replaced = scoreCodeSwitch('好 OK', '好呢')
  assert.equal(replaced.edits, 1)
  assert.equal(replaced.hanEdits, 1)
  assert.equal(replaced.englishEdits, 1)
  const twice = scoreCodeSwitch("嗯 <noise> we're done，done。", "we're done")
  assert.equal(twice.tokens, 4)
  assert.equal(twice.edits, 2)
  assert.equal(twice.englishEdits, 1)
  assert.equal(scoreCodeSwitch('Word', '').han, 0)
  assert.equal(scoreCodeSwitch('开发', '开发 QA').englishEdits, 1)
  assert.equal(scoreCodeSwitch('17，nine', '十七 nine').tokens, 3)
  assert.throws(() => scoreCodeSwitch('', '不要忽略空白标注'))
})

test('环境声按片段计出字次数，短答分别计算空白和错词，不能把过滤成功当成答对', async () => {
  const { roomCounts } = await import('../scripts/evaluate-meeting-room.mjs')
  assert.deepEqual(roomCounts([{ text: '' }, { text: '嗯 嗯' }, { text: '?!' }]), {
    clips: 3,
    transcribed: 1,
  })
  const rows = [
    { truth: '好', text: '' },
    { truth: 'No', text: 'NO!' },
    { truth: '九', text: '久' },
  ]
  assert.deepEqual(roomCounts(rows), {
    clips: 3,
    transcribed: 2,
    empty: 1,
    exact: 1,
    errors: 2,
    referenceChars: 4,
    cer: 50,
  })
  assert.throws(() => roomCounts([]))
  assert.throws(() => roomCounts([...rows, { text: '噪声' }]))
})

test('环境声评估的额外样本不复用开发段，清单固定一百个不同的原始声音', async () => {
  const { readFile } = await import('node:fs/promises')
  const list = JSON.parse(await readFile(new URL('../docs/meeting-field.json', import.meta.url)))
  assert.equal(list.length, 100)
  assert.equal(new Set(list.map((r) => r.sha256)).size, list.length)
  assert.equal(new Set(list.map((r) => r.filename.split('-')[1])).size, list.length)
  for (const row of list) assert.match(row.sha256, /^[a-f0-9]{64}$/)
  for (const group of ['calibration', 'additional'])
    assert.equal(list.filter((r) => r.group === group).length, 50)
})

test('业务短句按原顺序核对金额、完整时刻和产品名，另外统计多写的值', async () => {
  const { businessResult } = await import('../scripts/evaluate-meeting-probes.mjs')
  const score = (label, text, test = 'quantity', reviewReason = '') =>
    businessResult(
      { test, phrase: label, kind: 'room' },
      { segments: [{ text, reviewReason }] },
      'GitHub\nDocker',
    )
  const v = score('首款四千元，尾款五千元，周三四点半。', '首款五千元，尾款四千元，周三四点。')
  assert.deepEqual(v.numbers, [2, 4])
  assert.equal(v.extra, 2)
  assert.equal(v.missedWithoutWarning, 1)
  assert.equal(v.hit, false)
  const w = score('库存四件，另有三件。', '库存四件，另有十件。', 'quantity', '数字待复核')
  assert.deepEqual(w.numbers, [1, 2])
  assert.equal(w.numberWarning, 1)
  assert.equal(w.missedWithoutWarning, 0)
  const r = score('开源项目放到 GitLab。', '开源项目放到 GitHub 和 GitLab。', 'control')
  assert.equal(r.hintedExtra, 1)
  assert.deepEqual(r.terms, [1, 1])
  assert.equal(r.extra, 1)
  assert.equal(r.hit, false)
  const a = score('GitHub 和 Docker。', 'github 和 docker。', 'positive')
  assert.equal(a.hit, true)
  assert.deepEqual(a.terms, [2, 2])
  assert.deepEqual(score('先交付四件，余下四件。', '先交付四件。').numbers, [1, 2])
})

test('双字姓名和同音普通词的正反例共用同一份词表，错加姓名也计错', async () => {
  const { nameProbes, nameResult, shortNameVocabulary } = await import('../scripts/meeting-name-probes.mjs')
  const probes = nameProbes(true)
  const names = shortNameVocabulary.split('\n')
  assert.equal(new Set(names).size, 24)
  assert.equal(probes.length, 144)
  for (let i = 0; i < probes.length; i += 2) {
    const mention = probes[i]
    const control = probes[i + 1]
    const target = mention.test[1]
    const word = control.test[2]
    assert.deepEqual([mention.rate, mention.voice], [control.rate, control.voice])
    assert.ok(names.includes(target) && target.length === 2 && word.length === 2)
    assert.ok(!names.some((t) => control.test[0].includes(t)))
    const hear = (item, text) => nameResult(item, { segments: [{ text }] })
    assert.ok(hear(mention, mention.test[0]).hit)
    assert.ok(hear(control, control.test[0]).hit)
    assert.ok(!hear(mention, word).hit)
    assert.ok(!hear(control, word + target).hit)
    assert.equal(hear(control, target).unrelatedName, 1)
    assert.equal(hear(mention, target + names.find((t) => t !== target)).unrelatedName, 1)
  }
})

test('真人姓名对照按固定词表计算，普通词、额外姓名和空白分别计数', async () => {
  const { readingResult } = await import('../scripts/meeting-name-probes.mjs')
  const terms = ['陈松', '石坚']
  const test = (phrase, target, text, confusable = '') =>
    readingResult({ phrase, terms, target, confusable }, { segments: [{ text, alternativeText: phrase }] })
  assert.deepEqual(test('我请陈松到场', '陈松', '我请陈松到场'), {
    mention: 1,
    correct: 1,
    ordinary: 0,
    preserved: 0,
    confused: 0,
    extra: 0,
    empty: 0,
  })
  assert.deepEqual(test('我请陈松到场', '陈松', ''), {
    mention: 1,
    correct: 0,
    ordinary: 0,
    preserved: 0,
    confused: 0,
    extra: 0,
    empty: 1,
  })
  assert.deepEqual(test('开会时间未定', '时间', '开会石坚未定', '石坚'), {
    mention: 0,
    correct: 0,
    ordinary: 1,
    preserved: 0,
    confused: 1,
    extra: 1,
    empty: 0,
  })
  assert.deepEqual(test('地点未定', '', '陈松，地点未定'), {
    mention: 0,
    correct: 0,
    ordinary: 0,
    preserved: 0,
    confused: 0,
    extra: 1,
    empty: 0,
  })
  assert.equal(test('开会时间未定', '时间', '开会时，间未定', '石坚').preserved, 1)
})

test('按人核对逐字稿时全场只能对应一次，允许交叠句对调与未知编号', () => {
  const grid = ['甲乙', '丙丁', '戊己']
    .map((text, i) => `xmin = ${i}\nxmax = ${i + 2}\ntext = "${text}"`)
    .join('\n')
  const rttm = [label(0, 2, 'a'), label(1, 2, 'b'), label(2, 2, 'a')].join('\n')
  const data = {
    durationMs: 4000,
    segments: [turn(2, 4, 7, '戊己'), turn(0, 2, -1, '丙丁'), turn(1, 2, 7, '甲 乙。')],
  }
  assert.ok(scoreText(data, grid).errors > 0)
  assert.deepEqual(scoreSpeakerText(data, grid, rttm), { speakerTextErrors: 0, cpCER: 0 })
  data.segments[0].speaker = -1
  assert.deepEqual(scoreSpeakerText(data, grid, rttm), { speakerTextErrors: 4, cpCER: 66.67 })
})

test('按人计分会保留冗余的声道和漏掉的发言，截断稿按录音末尾配对', () => {
  const grid = 'xmin = 0\nxmax = 2\ntext = "甲乙"\nxmin = 1\nxmax = 6\ntext = "丙丁"'
  const rttm = [label(0, 2, 'a'), label(1, 2.00005, 'b')].join('\n')
  const data = { durationMs: 3000, segments: [turn(0, 2, 3, '甲乙')] }
  assert.deepEqual(scoreSpeakerText(data, grid, rttm), { speakerTextErrors: 2, cpCER: 50 })
  data.segments.push(turn(1, 3, 1, '丙丁'), turn(0, 1, 5, '甲'), turn(3, 4, 5, '尾'))
  assert.deepEqual(scoreSpeakerText(data, grid, rttm), { speakerTextErrors: 1, cpCER: 25 })
  assert.equal(scoreSpeakerText(data, grid, rttm + '\n' + label(0, 2, 'c')), null)
  assert.equal(scoreSpeakerText(data, grid, label(0, 2, 'a')), null)
})

test('同一录音的片段须配对相应的文字、说话人和时间，标签变化不能静默计分', async () => {
  const { createHash } = await import('node:crypto')
  const { checkedLabels, excerptLabels } = await import('../scripts/evaluate-aishell4.mjs')
  const grid = 'xmin = 3\nxmax = 5\ntext = "会议开始"'
  const expected = excerptLabels(grid, label(3, 2, 'a'), 3, 5)
  const sha256Labels = createHash('sha256')
    .update(expected.grid + '\n\n' + expected.rttm)
    .digest('hex')
  const clip = { key: 'sample', sha256Labels }
  assert.deepEqual(checkedLabels(clip, expected), expected)
  for (const changed of [
    excerptLabels(grid.replace('开始', '结束'), label(3, 2, 'a'), 3, 5),
    excerptLabels(grid, label(3, 2, 'b'), 3, 5),
    excerptLabels(grid, label(3, 2, 'a'), 2, 4),
  ]) {
    assert.throws(() => checkedLabels(clip, changed), /标注校验失败/)
  }
  assert.throws(() => checkedLabels({ key: 'sample' }, expected), /标注校验失败/)
})
