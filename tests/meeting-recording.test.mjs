import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { writeFile, mkdtemp, rm, link } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { recordingScore, referenceWarnings } from '../scripts/evaluate-recording.mjs'

const row = (startMs, text) => ({ startMs, text })

test('纯文本评测按起点计分，区别复读和遗漏，仅返回汇总', () => {
  const heard = [row(400, '拨款三万元'), row(0, '松塔松塔'), row(900, '松塔')]
  const counts = recordingScore('松塔\n拨款三万元', heard, '松塔\n孤帆')
  assert.deepEqual(counts.terms, { matched: 1, reference: 1, predicted: 3 })
  assert.deepEqual(counts.quantities, { matched: 1, reference: 1, predicted: 1 })
  assert.equal(counts.errors, 4)
  assert.equal(counts.referenceChars, 7)
  assert.equal(counts.cer, 57.14)
  assert.equal(heard[0].startMs, 400)
  assert.doesNotMatch(JSON.stringify(counts), /松塔|孤帆|拨款|万元/)
  const silence = recordingScore('稿件', [])
  assert.equal(silence.cer, 100)
  assert.equal(silence.terms, undefined)
})

test('专名只统计显式词表，最长匹配，忽略英文大小写并检查边界', () => {
  const heard = [row(0, '地球仪 RAIN，C++ 和 e.mail，松塔')]
  const counts = recordingScore('地球仪 AI c++ 和 e.mail，松塔', heard, '地球;地球仪;AI;C++;e.mail;送他=松塔')
  assert.deepEqual(counts.terms, { matched: 4, reference: 5, predicted: 4 })
  assert.equal(recordingScore('松塔', [row(0, '送他')], '松塔').terms.matched, 0)
  assert.equal(recordingScore('甲方和乙方', [row(0, '乙方和甲方')], '甲方，乙方').terms.matched, 1)
})

test('参考范围检查独立于模型输出，对明显长于录音的稿子只作提醒', () => {
  assert.deepEqual(referenceWarnings('项目'.repeat(108), 75300), [])
  assert.deepEqual(referenceWarnings('请开始', 180000), [])
  assert.deepEqual(referenceWarnings('a very short yes', 650), [])
  assert.deepEqual(referenceWarnings('testing'.repeat(140), 75300), [])
  // A 75 s clip accidentally paired with the full 38 min transcript.
  for (const text of ['甲乙'.repeat(3913), 'mixed words'.repeat(850)]) {
    const [warning] = referenceWarnings(text, 75300)
    assert.match(warning, /同一时间段/u)
    assert.doesNotMatch(warning, /甲乙|mixed/u)
  }
})

test('本机评测拒绝空稿、无效文件、将参考稿同时作为提示及多余参数，输出不含输入路径或原文', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'local-meeting-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const file = (name) => join(dir, '临时名称' + name)
  const audio = file('.wav')
  const label = file('.txt')
  const alias = file('.link')
  await writeFile(audio, 'mock')
  async function fails(re, ...args) {
    await assert.rejects(
      promisify(execFile)(process.execPath, ['scripts/evaluate-recording.mjs', audio, label, ...args]),
      (e) => {
        assert.equal(e.code, 1)
        assert.match(e.stderr, re)
        assert.equal(e.stdout, '')
        assert.doesNotMatch(e.stderr, /临时名称|私有稿件|local-meeting-|file:\/\//)
        return true
      },
    )
  }
  await fails(/参考/)
  await writeFile(label, Buffer.from([0xc0, 0x80]))
  await fails(/UTF-8/)
  await writeFile(label, ' 。')
  await fails(/参考/)
  for (const content of [
    'File type = "ooTextFile"\nObject class = "TextGrid"\n私有稿件',
    'WEBVTT\n\n00:00.200 --> 00:01.200\n私有稿件',
    '1\n00:00:00,100 --> 00:00:02,600\n私有稿件',
  ]) {
    await writeFile(label, content)
    await fails(/纯文本/)
  }
  await writeFile(label, '私有稿件')
  await link(label, alias)
  await fails(/参考/, '--terms', alias)
  await fails(/用法/, '--私有稿件')
  await writeFile(alias + 'x', '私有稿件'.repeat(610))
  await fails(/2400/, '--terms', alias + 'x')
})
