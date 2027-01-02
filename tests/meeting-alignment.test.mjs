import test from 'node:test'
import assert from 'node:assert/strict'
import { placeDialogue } from '../server/meeting-alignment.mjs'

function segment(text, startMs, endMs, inputChannel, tokens = '', times = []) {
  return {
    text,
    originalText: text,
    startMs,
    endMs,
    inputChannel,
    speaker: inputChannel === 'mic' ? 3 : 7,
    clock: { tokens: [...tokens], timestamps: times.map((t) => t / 1000), originMs: 0 },
  }
}

const remote = () => segment('我们收到了。', 3000, 4700, 'system')
const local = () =>
  segment(
    '资料已发，请看邮件。',
    1000,
    6600,
    'mic',
    '资料已发请看邮件。',
    [1180, 1320, 1500, 1740, 5000, 5300, 5460, 5820, 6600],
  )

test('一条声道的两句被连在一起时，按独立对齐的长停顿排入另一条发言', () => {
  const first = local()
  const saved = structuredClone(first)
  const rows = placeDialogue([first, remote()])
  assert.deepEqual(
    rows.map((r) => [r.text, r.speaker, r.inputChannel]),
    [
      ['资料已发，', 3, 'mic'],
      ['我们收到了。', 7, 'system'],
      ['请看邮件。', 3, 'mic'],
    ],
  )
  assert.equal(rows[2].startMs, 4840)
  assert.equal(rows[0].endMs, rows[2].startMs)
  assert.equal(rows[2].endMs, saved.endMs)
  assert.equal(rows[0].originalText + rows[2].originalText, saved.originalText)
  assert.deepEqual(first, saved)
  for (const r of rows) assert.equal('clock' in r, false)
})

test('不拆没有跨声道插话的停顿，不拆备用读法、手写替换或不能唯一定位的内容', () => {
  const a = local()
  const b = remote()
  for (const [first, other] of [
    [a, { ...b, inputChannel: 'mic' }],
    [a, { ...b, startMs: 7000, endMs: 8100 }],
    [{ ...a, alternativeText: '请看附件。' }, b],
    [{ ...a, originalText: '资料未发，请看邮件。' }, b],
    [{ ...a, text: '资料已发请看邮件。', originalText: '资料已发请看邮件。' }, b],
    [{ ...a, text: '资料已发，请看邮件，请看邮件。', originalText: '资料已发，请看邮件，请看邮件。' }, b],
    [{ ...a, clock: { ...a.clock, tokens: [...'他没确认请看邮件。'] } }, b],
    [{ ...a, clock: { ...a.clock, timestamps: [1] } }, b],
    [{ ...a, clock: { ...a.clock, timestamps: a.clock.timestamps.toSpliced(3, 1, NaN) } }, b],
    [{ ...a, clock: { ...a.clock, timestamps: a.clock.timestamps.toSpliced(3, 1, -1) } }, b],
    [{ ...a, clock: { ...a.clock, timestamps: a.clock.timestamps.toSpliced(3, 1, 6) } }, b],
    [{ ...a, clock: null }, b],
    [{ ...a, clock: { ...a.clock, timestamps: a.clock.timestamps.toSpliced(3, 1, 4.8) } }, b],
  ]) {
    const rows = placeDialogue([first, other])
    assert.equal(rows.length, 2)
    assert.equal(rows[0].text, first.text)
    assert.equal(rows[0].startMs, first.startMs)
    for (const row of rows) assert.equal('clock' in row, false)
  }
})

test('只有麦克风的多余前缀和同期系统声吻合才移动时间，不修改录音和文字', () => {
  const words = '我们收到了明天下午再看'
  const mic = segment(
    '明天下午再看。',
    2900,
    6300,
    'mic',
    words,
    [3010, 3230, 3320, 3490, 3720, 5050, 5210, 5400, 5580, 5700, 5900],
  )
  const a = remote()
  const b = placeDialogue([mic, a])
  assert.deepEqual(
    b.map((s) => s.inputChannel),
    ['system', 'mic'],
  )
  assert.equal(b[1].startMs, 4890)
  assert.equal(b[1].text, mic.text)
  assert.equal(b[1].endMs, mic.endMs)
  for (const r of [
    { ...a, text: '稍后再说。', originalText: '稍后再说。' },
    { ...a, startMs: 700, endMs: 2000 },
    { ...a, inputChannel: 'mic' },
  ]) {
    assert.equal(placeDialogue([mic, r]).find((t) => t.speaker === 3).startMs, 2900)
  }
})

test('声道内长停顿两边都有独立字时标和人声才重新断句，轻微底噪不影响断点', async () => {
  const { wordPause } = await import('../server/meeting-alignment.mjs')
  const clock = local().clock
  const detector = Float32Array.from({ length: 112000 }, (_, i) => {
    const t = i / 16000
    return 0.0006 + ((t > 1 && t < 2.1) || (t > 4.85 && t < 6.3) ? 0.008 * Math.sin(i) : 0)
  })
  const piece = { start: 1, end: 6.6 }
  const original = detector.slice()
  const split = wordPause(piece, detector, clock)
  assert.ok(split > 2.1 && split < 4.85)
  assert.deepEqual(detector, original)
  assert.equal(wordPause(piece, detector.slice().fill(0.03), clock), undefined)
  assert.equal(wordPause(piece, detector.slice().fill(0), clock), undefined)
  assert.equal(wordPause(piece, detector, { ...clock, tokens: clock.tokens.map(() => '。') }), undefined)
  assert.equal(wordPause(piece, detector, { ...clock, timestamps: [] }), undefined)
  assert.equal(wordPause({ start: 2.25, end: 6.5 }, detector, clock), undefined)
  assert.equal(wordPause({ start: 1.4, end: 4.5 }, detector, clock), undefined)
  assert.equal(wordPause(piece, detector, null), undefined)
})
