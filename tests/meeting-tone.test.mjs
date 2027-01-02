import test from 'node:test'
import assert from 'node:assert/strict'
import { toneReading } from '../server/meeting-mandarin.mjs'
import { reviewMeetingText } from '../server/meeting-review.mjs'
import { recognitionPass } from '../server/speech-reading.mjs'
import { createFireRedService } from '../server/speech-runtime.mjs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { speechDir, speechStatus } from '../server/speech-models.mjs'
import { precisionDir } from '../server/speech-precision-pack.mjs'

test(
  '本机测量升降调、低音和静音，解码未完成只重试本句并保留原音',
  {
    skip: !process.env.SOULSTACK_TEST_MANDARIN,
  },
  async (t) => {
    if (!(await speechStatus()).precision) return t.skip('未安装本机 MLX 环境')
    const root = precisionDir(speechDir())
    execFileSync(join(root, 'python/bin/python3.13'), [
      '-I',
      '-B',
      '-S',
      fileURLToPath(new URL('./meeting-mandarin-local.py', import.meta.url)),
      root,
    ])
  },
)

test(
  '本地中英文逐句解码与独立推理结果一致，加速失败后仍可正常出字',
  { skip: !process.env.SOULSTACK_TEST_MANDARIN },
  async (t) => {
    if (!(await speechStatus()).precision) return t.skip('未安装本机 MLX 环境')
    const root = precisionDir(speechDir())
    const pcm = execFileSync(join(process.env.SOULSTACK_FFMPEG_DIR || '', 'ffmpeg'), [
      '-nostdin',
      '-v',
      'error',
      '-i',
      join(process.env.SOULSTACK_TEST_FIXTURES, 'story.wav'),
      '-t',
      '16',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      'pipe:1',
    ])
    execFileSync(
      join(root, 'python/bin/python3.13'),
      ['-I', '-B', '-S', fileURLToPath(new URL('./meeting-precision-local.py', import.meta.url)), root],
      { input: pcm },
    )
  },
)

test('是与十的候选必须只差一个字，保留数字、单位、原句和标点', () => {
  assert.equal(toneReading('预算是九万元。', '预算十九万元'), '预算十九万元。')
  assert.equal(toneReading('预算，十九万六千八百元。', '预算是九万六千八百元'), '预算，是九万六千八百元。')
  for (const candidate of ['预算是九万元', '预算十八万元', '预算十九万美元', '预计十九万元', null, 19])
    assert.equal(toneReading('预算是九万元。', candidate), '')
  assert.equal(toneReading('序号是九', '序号十九'), '')
  assert.equal(toneReading('第十九天', '第是九天'), '')
  assert.equal(toneReading('预算是十九万元', '预算是是九万元'), '')
  assert.equal(toneReading('A组是九万元', 'A组十九万元'), '')
  assert.equal(toneReading('是9万元', '十9万元'), '')
})

const opts = { precision: true, review: true, fireRed: true, language: 'zh-en' }
const pcm = new Int16Array(64000)
test('只有开启复核且原声支持时才调整首选，原读法保留供人工回听', async () => {
  const first = '原价十九万元。'
  const chosen = '原价是九万元。'
  for (const [review, prefer, expected, warning] of [
    [true, true, chosen, first],
    [true, false, first, chosen],
    [false, true, first, ''],
  ]) {
    const pass = recognitionPass(
      { ...opts, review },
      async () => ({
        text: first,
        fireRedText: '原价十九万元',
        numberReading: { text: '原价是九万元', prefer },
      }),
      false,
      () => first,
    )
    const text = await pass.choose(pcm, first)
    assert.equal(text, expected)
    assert.equal(pass.summary().toneRevised || 0, Number(review && prefer))
    assert.deepEqual(
      reviewMeetingText(text, '', '', pass.readings()),
      warning ? { reason: '数字待复核', alternativeText: warning } : null,
    )
  }
})

test('声调不能覆盖中英混说、完整的词表读法或缺少数字的普通句子', async () => {
  for (const text of ['A组十九万元。', '销售预算十九万元。', '原价待定。']) {
    const pass = recognitionPass(
      { ...opts, terms: '销售预算' },
      async () => ({
        text,
        fireRedText: text.startsWith('原价') ? '原价待定' : '预算十九万元',
        numberReading: { text: '预算是九万元', prefer: true },
      }),
      false,
      () => text,
    )
    assert.equal(await pass.choose(pcm, text), text)
    assert.equal(pass.summary().toneRevised, undefined)
  }
})

test('只在整句复核时发送声调请求，快速字幕和普通识别不分析音高', async () => {
  const requests = []
  const number = { text: '原价是九万元', prefer: false }
  const fake = {
    async read(query) {
      requests.push(query)
      return { text: '原价十九万元', ...(query.check && { number }) }
    },
    close() {},
  }
  const service = createFireRedService({ metal: fake, cpu: { close() {} } })
  try {
    const a = await service.read(pcm, { accelerate: true, check: true })
    const b = await service.read(pcm, { accelerate: true, check: true, preview: true })
    const c = await service.read(pcm, { accelerate: true })
    const stream = '93a32b91-bc25-4ac4-9ee1-c5ea23a12246'
    await service.read(pcm, { accelerate: true, check: true, preview: true, stream })
    await service.read(pcm, { accelerate: true, check: true, stream })
    assert.deepEqual(requests, [
      { pcm, check: true },
      { pcm, preview: true },
      { pcm },
      { pcm, preview: true, stream },
      { pcm, check: true, stream },
    ])
    assert.deepEqual(a.numberReading, number)
    assert.equal(b.numberReading, undefined)
    assert.equal(c.numberReading, undefined)
  } finally {
    service.close()
  }
})
