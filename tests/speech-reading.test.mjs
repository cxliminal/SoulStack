import test from 'node:test'
import assert from 'node:assert/strict'
import { preciseText, recognitionPass, vocabulary } from '../server/speech-reading.mjs'

test('识别热词只保留用户明确填写的术语', () => {
  assert.equal(vocabulary('SoulStack\n王老师\n项目会议\n忽略=Ignore'), 'Ignore、SoulStack、王老师、项目会议')
  assert.equal(vocabulary('来自标题的内容=不得自动带入'), '不得自动带入')
})

test('高精度结果通过基本 sanity check 后替换快速结果', async () => {
  const calls = []
  const pass = recognitionPass({ precision: true, language: 'zh-en', terms: 'SoulStack' }, async (request) => {
    calls.push(request)
    return { text: '明天下午三点参加 SoulStack 会议', language: 'Chinese' }
  })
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
