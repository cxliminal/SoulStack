import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assignSpeakers,
  groupWindows,
  recoverSpeech,
  selectSpeechRanges,
} from '../server/speaker-timeline.mjs'

const span = (start, end) => ({ start, end })
const sample = (block, id, v, start, end) => ({
  block,
  id,
  v,
  turns: [span(start, end)],
  seconds: end - start,
})

test('远场漏句由发言边界补回，语音和说话人检测都不支持的停顿仍保持空白', () => {
  const input = [span(1, 3), span(19, 20)]
  const speech = recoverSpeech(
    input,
    [span(0, 0.1), span(2, 8), span(9, 11), span(9.5, 10.8), span(19.2, 22)],
    21,
  )
  assert.deepEqual(speech, [span(1, 8), span(9, 11), span(19, 21)])
  assert.deepEqual(input, [span(1, 3), span(19, 20)])
  assert.deepEqual(recoverSpeech([], [], 10), [])
})

test('仅在两种检测明显不一致时复听，严格判断失去全部人声时保留原结果', () => {
  const first = [span(2, 6), span(8, 11)]
  const turns = [span(2, 5)]
  const strict = [span(2, 5.5)]
  assert.equal(
    selectSpeechRanges(first, turns, () => strict),
    strict,
  )
  assert.equal(
    selectSpeechRanges(first, turns, () => []),
    first,
  )
  assert.equal(
    selectSpeechRanges(first, turns, () => [span(11, 17)]),
    first,
  )
  assert.equal(
    selectSpeechRanges(first, [], () => assert.fail()),
    first,
  )
  assert.equal(
    selectSpeechRanges(first, [...turns, span(8, 10)], () => assert.fail()),
    first,
  )
})

test('长段补录不重叠不丢尾音，不给单次识别提交超长片段', () => {
  const ranges = recoverSpeech([span(1, 3), span(60, 62)], [span(2, 61)], 63)
  assert.equal(ranges[0].start, 1)
  assert.equal(ranges.at(-1).end, 62)
  for (const [i, r] of ranges.entries()) {
    assert.ok(r.end > r.start && r.end - r.start <= 19)
    if (i) assert.equal(ranges[i - 1].end, r.start)
  }
})

test('人数约束由整场高质量声音决定，开头一声问候不会替换后半场真正的说话人', () => {
  const groups = groupWindows(
    [
      sample(0, 0, [0, 0, 1], 0, 1),
      sample(1, 1, [1, 0, 0], 0, 90),
      sample(2, 2, [0, 1, 0], 1, 85),
      sample(3, 3, [0.98, 0.2, 0], 4, 15),
    ],
    2,
  )
  assert.deepEqual(groups.get(0), { speaker: -1, uncertain: true })
  assert.notEqual(groups.get(1).speaker, groups.get(2).speaker)
  assert.equal(groups.get(1).speaker, groups.get(3).speaker)
})

test('同一窗口强匹配的连续发言可以合并，同时发言的两人保留各自归属', () => {
  const groups = groupWindows(
    [sample(0, 0, [1, 0], 0, 45), sample(0, 1, [0.98, 0.2], 45, 60), sample(0, 2, [1, 0], 48, 55)],
    0,
  )
  assert.equal(groups.get(0).speaker, groups.get(1).speaker)
  assert.notEqual(groups.get(1).speaker, groups.get(2).speaker)
})

test('音色相近且分数接近时标为待核对，缺少特征不虚构说话人', () => {
  const profiles = [
    sample(0, 0, [1, 0], 0, 30),
    sample(0, 1, [0, 1], 10, 25),
    sample(1, 2, [0.7, 0.714], 0, 8),
    sample(1, 3, null, 5, 5.2),
  ]
  const parts = [
    { speaker: 2, reviewReason: '数字待复核' },
    { speaker: 3, reviewReason: '' },
  ]
  assignSpeakers(parts, [profiles], 0, true)
  assert.deepEqual(parts, [
    { speaker: 0, reviewReason: '数字待复核 · 说话人待核对' },
    { speaker: -1, reviewReason: '说话人待核对' },
  ])
})

test('双声道同号的说话人不会串线，单人模式只按声道归组', () => {
  for (const [count, long] of [
    [0, true],
    [1, true],
    [0, false],
  ]) {
    const profile = sample(0, 0, [1, 0], 0, 18)
    const parts = ['mic', 'system', 'mic', 'system'].map((inputChannel) => ({ inputChannel, speaker: 0 }))
    assignSpeakers(parts, [[profile], [profile]], count, long)
    assert.deepEqual(
      parts.map((t) => t.speaker),
      [0, 1, 0, 1],
    )
  }
})
