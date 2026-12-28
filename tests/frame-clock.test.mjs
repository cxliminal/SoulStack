import assert from 'node:assert/strict'
import test from 'node:test'
import { frameClock } from '../scripts/folia-stage/frame-clock.mjs'

test('舞台计时器首次绘制从零开始，暂停和手动推进不会累加后台时间', () => {
  let now = 7
  let previous
  let delta
  const clock = frameClock({
    reset() {
      previous = now
    },
    update() {
      delta = now - previous
      previous = now
    },
    getDelta: () => delta,
  })
  assert.equal(clock.getDelta(), 0)
  now += 0.25
  assert.equal(clock.getDelta(), 0.25)
  now += 0.125
  clock.stop()
  now += 120
  assert.equal(clock.getElapsedTime(), 0.375)
  clock.elapsedTime = 4
  assert.equal(clock.getDelta(), 0)
  assert.equal(clock.elapsedTime, 4)
  clock.start()
  now += 0.5
  assert.equal(clock.getElapsedTime(), 0.5)
})
