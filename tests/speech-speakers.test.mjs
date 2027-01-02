import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { audioInputFlags } from '../server/speech-formats.mjs'
import { createPrecisionService, launchSpeakerReview } from '../server/speech-precision.mjs'
import { speechStatus } from '../server/speech-models.mjs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import {
  speakerWeights,
  speakerReviewStatus,
  installSpeakerReview,
  setSpeakerReview,
} from '../server/speech-speakers.mjs'

async function room(t) {
  const folder = await mkdtemp(join(tmpdir(), 'soulstack-speakers-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  return folder
}

test('an incomplete speaker pack is inert, even when the user asks to turn it on', async (t) => {
  const dir = await room(t)
  assert.equal((await speakerReviewStatus(dir)).speakerReviewInstalled, false)
  await mkdir(dirname(speakerWeights(dir)))
  await writeFile(speakerWeights(dir), 'incomplete')
  await assert.rejects(setSpeakerReview(dir, true), /未安装|请先安装/u)
  assert.equal((await speakerReviewStatus(dir)).speakerReview, false)
})

test('a failed local import preserves existing files and reports no audio, user paths or prompts', async (t) => {
  const dir = await room(t)
  const source = await room(t)
  await mkdir(dirname(speakerWeights(dir)))
  await writeFile(speakerWeights(dir), 'existing')
  await writeFile(join(source, 'model-00000-of-00001.safetensors'), 'untrusted')
  await assert.rejects(installSpeakerReview(dir, source), /校验失败|空间不足/u)
  const status = await speakerReviewStatus(dir)
  assert.equal(status.speakerReviewInstalled, false)
  assert.equal(status.speakerReviewProgress, null)
  assert.equal(JSON.stringify(status).includes(source), false)
  assert.equal(await readFile(speakerWeights(dir), 'utf8'), 'existing')
  assert.equal((await readdir(dir)).length, 1)
})
test(
  'explicit local speaker import is verified, reversible and can be resumed offline',
  { skip: !process.env.SOULSTACK_TEST_SPEAKER_REVIEW },
  async (t) => {
    const dir = await room(t)
    const previous = process.env.SOULSTACK_SPEECH_DIR
    t.after(() => {
      if (previous === undefined) delete process.env.SOULSTACK_SPEECH_DIR
      else process.env.SOULSTACK_SPEECH_DIR = previous
    })
    process.env.SOULSTACK_SPEECH_DIR = dir
    await installSpeakerReview(dir, process.env.SOULSTACK_TEST_SPEAKER_REVIEW)
    const live = await speechStatus({ interactive: true })
    assert.equal(live.speakerReview, false)
    assert.equal(live.speakerReviewInstalled, undefined)
    assert.equal((await speechStatus()).speakerReviewInstalled, true)
    assert.equal((await speakerReviewStatus(dir)).speakerReview, true)
    await setSpeakerReview(dir, false)
    const off = await speakerReviewStatus(dir)
    assert.equal(off.speakerReview, false)
    assert.equal(off.speakerReviewInstalled, true)
    await installSpeakerReview(dir)
    assert.equal((await speakerReviewStatus(dir)).speakerReview, true)
    await assert.rejects(setSpeakerReview(dir, 1))
    await setSpeakerReview(dir, false)
    await setSpeakerReview(dir, true)
    assert.equal((await speakerReviewStatus(dir)).speakerReview, true)
  },
)

test(
  '高密度抢话在第 828 个标记之后仍能完整返回最后一个时间戳',
  {
    skip: !process.env.SOULSTACK_TEST_SPEAKER_REVIEW || !process.env.SOULSTACK_TEST_AISHELL,
    timeout: 210000,
  },
  async (t) => {
    if (!(await speechStatus()).speakerReview) return t.skip('未启用说话人复核模型')
    const file = join(process.env.SOULSTACK_TEST_AISHELL, 'ali-R8007_M8010_MS803.wav')
    const bytes = execFileSync(
      join(process.env.SOULSTACK_FFMPEG_DIR || '', 'ffmpeg'),
      [
        '-nostdin',
        '-loglevel',
        'error',
        ...audioInputFlags,
        '-i',
        file,
        '-map',
        '0:a:0',
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-af',
        'highpass=f=65',
        '-f',
        'f32le',
        'pipe:1',
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    )
    // Filter the complete recording before selecting seconds 26–70.
    const clip = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4).subarray(
      26 * 16000,
      70 * 16000,
    )
    const pcm = Int16Array.from(clip, (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32768))))
    assert.equal(pcm.length, 44 * 16000)
    const service = createPrecisionService(launchSpeakerReview, 180000)
    t.after(() => service.close())
    const result = await service.read({ pcm })
    const tail = /\[(\d+(?:\.\d+)?)\]\s*$/u.exec(result?.text || '')
    assert.ok(tail && Number(tail[1]) > 43 && Number(tail[1]) <= 44.25)
    assert.ok((result.text.match(/\[S\d+\]/gu) || []).length > 15)
  },
)
