import test from 'node:test'
import assert from 'node:assert/strict'
import { reviewSpeakers, attributeRows } from '../server/meeting-attribution.mjs'

const request = { language: 'zh-en', precision: true, speakerReview: true, terms: '项目\n名字' }
const audio = new Float32Array(25 * 16000)
const rows = [
  {
    startMs: 1000,
    endMs: 7500,
    originalText: '我们周日把报告发出来。',
    text: '我们周日把报告发出来。',
    speaker: 0,
    alternativeText: '我们周一把报告发出来。',
  },
  {
    startMs: 8500,
    endMs: 15500,
    originalText: '请大家按时参加会议。',
    text: '请各位按时参加会议。',
    speaker: 1,
  },
  {
    startMs: 15800,
    endMs: 24990,
    originalText: '好的，我今天就联系他们。',
    text: '好的，我今天就联系他们。',
    speaker: 2,
  },
]
const valid =
  '[1.00][S01]我们周日把报告发出来。[7.60]\n[8.68][S02]请大家按时参加会议。[15.16]\n[15.70][S01]好的，我今天就联系她们。[25.02]'
test('只取本地复核的声源区间，保留所有逐字稿、校对、备选读法和时间', async () => {
  const before = structuredClone(rows)
  const calls = []
  audio[0] = 1.1
  audio[1] = -1.1
  audio[2] = 0.125
  const { turns: intervals } = await reviewSpeakers(audio, rows, request, async (q) => {
    calls.push(q)
    return { text: valid }
  })
  assert.equal(calls.length, 1)
  assert.deepEqual(Object.keys(calls[0]).sort(), ['pcm', 'speakerReview'])
  assert.deepEqual(Array.from(calls[0].pcm.subarray(0, 3)), [32767, -32768, 4096])
  assert.deepEqual(intervals, [
    { start: 1, end: 7.6, speaker: 1 },
    { start: 8.68, end: 15.16, speaker: 2 },
    { start: 15.7, end: 25, speaker: 1 },
  ])
  assert.deepEqual(rows, before)
})
test('识别不完整、标签无效、越界、无关或没有足够声音覆盖时整段沿用原分组', async () => {
  for (const text of [
    undefined,
    '正文',
    valid.slice(0, -2),
    '摘要' + valid,
    valid + '其他文字',
    valid.replace('S01', 'S00'),
    valid.replace('S01', 'S33'),
    valid.replace('[1.00]', '[8.00]'),
    valid.replace('25.02', '25.5'),
    valid.replace('8.68', '0.88'),
    valid.replace(/\p{Script=Han}/gu, '好'),
    valid.replace('15.16', '8.90').replace('7.60', '1.50'),
    valid.replaceAll('S02', 'S01'),
    valid + valid.repeat(128),
  ])
    assert.equal(
      await reviewSpeakers(audio, rows, request, async () => ({ text })),
      undefined,
      String(text).slice(0, 20),
    )
  assert.equal(
    await reviewSpeakers(audio, rows, request, async () => {
      throw Error('离线模型不可用')
    }),
    undefined,
  )
})
test('手选人数、分轨、非中文、预览和缺少本机依赖时不请求额外模型', async () => {
  let called = 0
  const run = async () => {
    called++
    return { text: valid }
  }
  for (const extras of [
    { speakerReview: false },
    { speakerReview: undefined },
    { precision: false },
    { trackWords: true },
    { separateInputs: true },
    { speakers: 1 },
    { speakers: 3 },
    { preview: true },
    { caption: true },
    { language: 'en' },
    { language: 'yue' },
  ])
    assert.equal(await reviewSpeakers(audio, rows, { ...request, ...extras }, run), undefined)
  await reviewSpeakers(audio.subarray(0, 10 * 16000), rows, request, run)
  await reviewSpeakers(audio, rows.slice(0, 1), request, run)
  await reviewSpeakers(
    audio,
    rows.map((r) => ({ ...r, originalText: 'Hello team, are you ready?' })),
    request,
    run,
  )
  assert.equal(called, 0)
})

test('attribution checks only labels and speaker warnings, preserving the primary hearing and evidence', async () => {
  const { turns } = await reviewSpeakers(audio, rows, request, async () => ({ text: valid }))
  const input = rows.map((r, i) => ({ ...r, reviewReason: i === 2 ? '编号待复核' : '' }))
  const before = structuredClone(input)
  const actual = attributeRows(input, turns)
  assert.deepEqual(
    actual.map((r) => r.speaker),
    [1, 2, 1],
  )
  assert.deepEqual(input, before)
  for (const [i, row] of actual.entries()) assert.deepEqual({ ...row, speaker: before[i].speaker }, before[i])
  assert.equal(attributeRows(input, undefined), input)
})

test('a gap cannot inherit the old speaker index from a different timeline', () => {
  const input = [{ ...rows[0], speaker: 2, reviewReason: '发音待复核' }]
  const out = attributeRows(input, [{ speaker: 2, start: 10, end: 11 }])
  assert.equal(out[0].speaker, -1)
  assert.match(out[0].reviewReason, /声源不清/u)
  assert.match(out[0].reviewReason, /发音待复核/u)
  assert.equal(out[0].text, input[0].text)
})

test('抢话时可借助同一声源的明确发言，保留原有的交叠提示', () => {
  const words = [
    { speaker: 6, startMs: 0, endMs: 8000 },
    { speaker: 6, startMs: 9200, endMs: 10200 },
    { speaker: 3, startMs: 12000, endMs: 15800 },
  ]
  const turns = [
    { speaker: 2, start: 0, end: 8 },
    { speaker: 2, start: 9.1, end: 9.9 },
    { speaker: 7, start: 9.2, end: 16 },
  ]
  const output = attributeRows(words, turns)
  assert.deepEqual(
    output.map((r) => r.speaker),
    [2, 2, 7],
  )
  assert.match(output[1].reviewReason, /多人声音交叠/u)
  words[1].reviewReason = '多人声音交叠'
  assert.equal(attributeRows(words, turns)[1].speaker, 7)
  words[1].reviewReason = ''
  words[0].endMs = 1100
  assert.equal(attributeRows(words, turns)[1].speaker, 7)
  words[0].endMs = 8000
  turns[1].end = 9.15
  assert.equal(attributeRows(words, turns)[1].speaker, 7)
})
test('只有同窗的明确对应关系才可弥补复听区间的缺口', () => {
  const words = [
    { speaker: 2, startMs: 0, endMs: 900 },
    { speaker: 2, startMs: 3000, endMs: 11900 },
    { speaker: 2, startMs: 12000, endMs: 15100 },
  ]
  const turns = [
    { speaker: 9, start: 3, end: 11.9 },
    { speaker: 3, start: 12, end: 15.1 },
  ]
  assert.equal(attributeRows(words, turns)[0].speaker, -1)
  words[2].speaker = 8
  const first = attributeRows(words, turns)[0]
  assert.equal(first.speaker, 9)
  assert.match(first.reviewReason, /声源不清/u)
})

test('多人重叠使复听偏长时需多处交叠和原文覆盖，不能添加复听的文字', async () => {
  const lines = [
    ['1.00', '01', '我们周日把报告发出来。', '7.60'],
    ['2.50', '03', '我会参加。', '4.20'],
    ['8.68', '02', '请大家按时参加会议。', '15.16'],
    ['9.20', '01', '再确认下。', '12.30'],
    ['15.70', '01', '好的，我今天就联系他们。', '25.02'],
    ['18.22', '02', '最好早点儿。', '20.50'],
  ]
  const propose = (items) =>
    reviewSpeakers(audio, rows, request, async () => ({
      text: items.map(([a, s, t, b]) => '[' + a + '][S' + s + ']' + t + '[' + b + ']').join(''),
    }))
  const { turns, rows: confirmed } = await propose(lines)
  assert.equal(turns?.length, 6)
  assert(!JSON.stringify(turns).includes('再确认下'))
  assert.deepEqual(
    confirmed.map((r) => r.text),
    rows.map((r) => r.text),
  )
  const solo = structuredClone(lines)
  solo[1][1] = '01'
  solo[3][1] = '02'
  solo[5][1] = '01'
  assert.equal(await propose(solo), undefined)
  const unrelated = structuredClone(lines)
  unrelated[0][2] = '茶馆旁边刚开了一家店。'
  assert.equal(await propose(unrelated), undefined)
  assert.equal(await propose([...lines, ['19.20', '02', '另外一个无关的长发言。', '24.70']]), undefined)
})

const reviewGroup = async (text, parts, changes = {}) => {
  const group = [
    { startMs: 500, endMs: 11000, originalText: text, text, speaker: 5, ...changes },
    { startMs: 13000, endMs: 24000, originalText: '会议到这里结束。', text: '会议到这里结束。', speaker: 6 },
  ]
  const snapshot = structuredClone(group)
  const reply = parts + '[13.00][S02]会议到这里结束。[24.20]'
  const result = await reviewSpeakers(audio, group, request, async () => ({ text: reply }))
  assert.deepEqual(group, snapshot)
  assert.ok(result?.rows)
  assert.equal(result.rows.map((r) => r.text).join(''), group.map((r) => r.text).join(''))
  assert.equal(result.rows.map((r) => r.originalText).join(''), group.map((r) => r.originalText).join(''))
  return result.rows.slice(0, -1)
}

test('两种识别都在同一标点分出交接，保留原文并将多人轮流发言分别归属', async () => {
  const result = await reviewGroup(
    '我负责采购。 下一位是我，我负责排期。',
    '[0.6][S01]我负责采购。[4.2][4.6][S02]下一位是我。[7.2][7.4][S03]我负责排期。[10.9]',
  )
  assert.ok(result.every((r) => !r.reviewReason))
  assert.deepEqual(
    result.map((r) => [r.speaker, r.startMs, r.endMs, r.text]),
    [
      [1, 500, 4400, '我负责采购。 '],
      [2, 4400, 7300, '下一位是我，'],
      [3, 7300, 11000, '我负责排期。'],
    ],
  )
})
test('有校对内容、数字争议、发言交叠、相同声源或换句位置不唯一时不拆开', async () => {
  const text = '我负责采购。下一位是我。'
  const valid = '[0.5][S01]我负责采购。[4.5][4.6][S02]下一位是我。[10.9]'
  for (const extra of [
    { alternativeText: '我负责采购。下一位是他。' },
    { reviewReason: '金额待复核' },
    { originalText: '我负责采购。下一位是她。' },
  ]) {
    const [kept, ...others] = await reviewGroup(text, valid, extra)
    assert.equal(others.length, 0)
    for (const [k, v] of Object.entries(extra)) {
      if (k === 'reviewReason') assert.ok(kept.reviewReason.split(' · ').includes(v))
      else assert.equal(kept[k], v)
    }
  }
  for (const [source, timing] of [
    [text, valid.replace('[4.5]', '[7.0]')],
    [text, valid.replace('[S02]', '[S01]')],
    [text, valid.replace('下一位', '下一名')],
    [text.replace('。', ''), valid],
    [
      text + text,
      valid + valid.replace('[0.5]', '[5.0]').replace('[4.5]', '[8.0]').replace('[4.6]', '[8.1]'),
    ],
    ['金额是100,000元整。', '[0.5][S01]金额是100。[4.5][4.6][S02]000元整。[10.9]'],
  ])
    assert.equal((await reviewGroup(source, timing)).length, 1)
})
