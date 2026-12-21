import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { renderSound, sampleRate } from '../shared/sounds.mjs'

function peak(samples) {
  return samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0)
}

test('轻触、秒针和完成提示由轻到重，到点铃声更长，首尾无爆音且有混音余量', () => {
  const tick = renderSound('tick')
  const tap = renderSound('tap')
  const done = renderSound('complete')
  const due = renderSound('reminder')
  const focus = renderSound('phaseEnd')
  const other = ['tock', 'hour', 'create', 'step', 'reopen', 'cancel', 'remove', 'schedule', 'start', 'pause']
  for (const clip of [tick, tap, done, due, focus, ...other.map(renderSound)]) {
    assert.ok(clip instanceof Float32Array)
    assert.ok(peak(clip) > 0.01 && peak(clip) < 0.8)
    assert.ok(Math.abs(clip[0]) < 0.0001 && Math.abs(clip.at(-1)) < 0.0001)
  }
  assert.ok(tap.length < sampleRate * 0.09 && tick.length < sampleRate * 0.06)
  assert.ok(peak(tick) < peak(tap) && peak(tap) < peak(done) && peak(done) < peak(due))
  assert.ok(done.length < sampleRate * 0.8)
  assert.ok(due.length > sampleRate && due.length < sampleRate * 3)
  assert.notDeepEqual(due, focus)
})

test('通知助手和菜单栏各自只打包所需的声音，波形与网页一致', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'soulstack-sounds-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const build = fileURLToPath(new URL('../native/build-sounds.mjs', import.meta.url))
  const alerts = join(dir, 'alerts')
  const menu = join(dir, 'menu')
  execFileSync(process.execPath, [build, alerts])
  execFileSync(process.execPath, [build, menu, '--menubar'])
  assert.deepEqual((await readdir(alerts)).sort(), ['focus.wav', 'task.wav'])
  assert.deepEqual((await readdir(menu)).sort(), ['complete.wav', 'create.wav', 'start.wav'])
  for (const [file, name] of [
    [join(alerts, 'task.wav'), 'reminder'],
    [join(alerts, 'focus.wav'), 'phaseEnd'],
    [join(menu, 'create.wav'), 'create'],
    [join(menu, 'complete.wav'), 'complete'],
    [join(menu, 'start.wav'), 'start'],
  ]) {
    const wav = await readFile(file)
    const samples = renderSound(name)
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    assert.equal(wav.readUInt32LE(4), wav.length - 8)
    assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ')
    assert.equal(wav.readUInt16LE(20), 1)
    assert.equal(wav.readUInt16LE(22), 1)
    assert.equal(wav.readUInt32LE(24), sampleRate)
    assert.equal(wav.readUInt16LE(34), 16)
    assert.equal(wav.toString('ascii', 36, 40), 'data')
    assert.equal(wav.readUInt32LE(40), samples.length * 2)
    assert.equal(wav.length, 44 + samples.length * 2)
    samples.forEach((value, i) =>
      assert.ok(Math.abs(value - wav.readInt16LE(44 + i * 2) / 32767) <= 1 / 65534),
    )
  }
})
