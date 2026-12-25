import test from 'node:test'
import assert from 'node:assert/strict'
import { scoreSpeakers, scoreText } from '../scripts/evaluate-meeting.mjs'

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
