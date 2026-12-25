import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspectEncoder } from '../server/encoder-process.mjs'

async function fakeTools(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ss-encoder-tools-'))
  const write = (name, command) => writeFile(join(dir, name), '#!/bin/sh\n' + command + '\n', { mode: 0o700 })
  const env = { SOULSTACK_FFMPEG_DIR: dir, SOULSTACK_MEDIA_PYTHON: join(dir, 'python3') }
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [name, value] of Object.entries(env)) {
    const prev = process.env[name]
    t.after(() => {
      if (prev === undefined) delete process.env[name]
      else process.env[name] = prev
    })
    process.env[name] = value
  }
  await write('python3', 'echo 3.12.0')
  await write(
    'ffmpeg',
    'if [ "$1" = "-version" ]; then echo "ffmpeg version 7.1"; else echo "V libx264 libx265 aac audio"; fi',
  )
  await write('ffprobe', 'echo "ffprobe version 9.0"')
  return write
}

test('单个组件启动失败时指出组件和原因，恢复后普通轮询也能立即识别', async (t) => {
  const write = await fakeTools(t)
  await write('ffprobe', 'exit 7')
  const failed = await inspectEncoder()
  assert.equal(failed.ready, false)
  assert.equal(failed.ffmpeg, '7.1')
  assert.match(failed.error, /FFprobe.*退出.*7/)
  assert.doesNotMatch(failed.error, /FFmpeg/)
  await write('ffprobe', 'echo "ffprobe version 9.0"')
  assert.equal((await inspectEncoder()).ready, true)
})

test('日常刷新复用成功结果，手动重新检测立即读取同一路径的新版本', async (t) => {
  const write = await fakeTools(t)
  assert.equal((await inspectEncoder()).ffprobe, '9.0')
  await write('ffprobe', 'echo "ffprobe  version  9.1" >&2')
  assert.equal((await inspectEncoder()).ffprobe, '9.0')
  assert.equal((await inspectEncoder(true)).ffprobe, '9.1')
})

test('无法读取编码器列表时不误报缺少编解码器', async (t) => {
  const write = await fakeTools(t)
  await write('ffmpeg', '[ "$1" = "-version" ] || exit 3; echo "ffmpeg version 7.1"')
  const info = await inspectEncoder()
  assert.equal(info.ready, false)
  assert.match(info.error, /FFmpeg.*编码器列表.*退出.*3/)
})
