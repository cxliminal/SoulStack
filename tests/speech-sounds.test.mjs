import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  configureMeetingSounds,
  setupMeetingSounds,
  setupSpeech,
  speechDir,
  speechStatus,
} from '../server/speech-models.mjs'

async function isolatedModels(t) {
  const work = await mkdtemp(join(tmpdir(), 'soulstack-sounds-'))
  const original = {
    SOUL_HOME: process.env.SOUL_HOME,
    SOULSTACK_SPEECH_DIR: process.env.SOULSTACK_SPEECH_DIR,
  }
  t.after(async () => {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(work, { force: true, recursive: true })
  })
  process.env.SOUL_HOME = work
  delete process.env.SOULSTACK_SPEECH_DIR
  const dir = speechDir()
  assert.equal(dir, join(work, 'speech-models', 'v1'))
  await mkdir(dir, { recursive: true })
  return dir
}

test('不在未准备好基础模型或只读的自定义目录中安装或写入环境声配置', async (t) => {
  const dir = await isolatedModels(t)
  await assert.rejects(setupMeetingSounds(dir), /基础语音模型/)
  assert.equal((await speechStatus()).events, false)
  process.env.SOULSTACK_SPEECH_DIR = dir
  await assert.rejects(setupMeetingSounds(dir), /自定义语音模型目录/)
  await assert.rejects(configureMeetingSounds(true), /自定义语音模型目录/)
  assert.deepEqual(await readdir(dir), [])
})

test(
  '本地环境声包独立校验、可关闭、损坏时回退，队列中后续的离线安装仍能成功',
  { skip: !process.env.SOULSTACK_TEST_SOUNDS },
  async (t) => {
    const installed = resolve(speechDir())
    const source = join(installed, 'meeting-sounds-v1')
    const dir = await isolatedModels(t)
    for (const name of [
      'model.int8.onnx',
      'tokens.txt',
      'speaker.onnx',
      'segmentation.onnx',
      'silero.onnx',
    ]) {
      await symlink(join(installed, name), join(dir, name))
    }
    const results = await Promise.allSettled([
      setupMeetingSounds(join(dir, 'missing')),
      setupSpeech(join(installed, 'zh-review'), true),
      setupMeetingSounds(source),
    ])
    assert.deepEqual(
      results.map((r) => r.status),
      ['rejected', 'fulfilled', 'fulfilled'],
    )
    const status = await speechStatus()
    assert.ok(status.review && status.events && status.eventsInstalled && !status.installing)
    await assert.rejects(configureMeetingSounds('yes'))
    const disabled = await configureMeetingSounds(false)
    assert.ok(!disabled.events && disabled.eventsInstalled && disabled.review)
    assert.equal((await configureMeetingSounds(true)).events, true)
    const model = 'model.int8.onnx'
    const file = join(dir, 'meeting-sounds-v1', model)
    await writeFile(file, 'damaged')
    const fallback = await speechStatus()
    assert.ok(fallback.ready && !fallback.events && !fallback.eventsInstalled)
    await assert.rejects(configureMeetingSounds(true))
    await assert.rejects(setupMeetingSounds(join(dir, 'missing')))
    assert.equal(await readFile(file, 'utf8'), 'damaged')
    assert.equal((await setupMeetingSounds(source)).events, true)
    const previous = (await readdir(join(dir, '..'))).find((s) => s.startsWith('previous-'))
    assert.ok(previous)
    assert.equal(await readFile(join(dir, '..', previous, model), 'utf8'), 'damaged')
  },
)
