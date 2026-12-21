import assert from 'node:assert/strict'
import test from 'node:test'
import { ambiences, renderAmbience } from '../shared/focus-ambience.mjs'

test('40 款音景标识唯一，各自生成可用的立体声音频', () => {
  assert.equal(ambiences.length, 40)
  assert.equal(new Set(ambiences.map((t) => t.id)).size, ambiences.length)
  assert.equal(new Set(ambiences.map((t) => t.title)).size, ambiences.length)
  assert.equal(new Set(ambiences.map((t) => t.category)).size, 6)
  for (const track of ambiences) {
    const { id } = track
    assert.match(id, /^amb-[a-z]+$/)
    assert.equal(track.kind, 'ambience')
    assert.ok(track.title && track.description)
    const [l, r] = renderAmbience(id, 24000, 1.75, 819)
    assert.ok(l instanceof Float32Array && r instanceof Float32Array)
    assert.equal(l.length, 42000)
    assert.equal(l.length, r.length)
    let ll = 0,
      rr = 0,
      lr = 0,
      peak = 0
    for (let i = 0; i < l.length; i++) {
      const a = l[i],
        b = r[i]
      peak = Math.max(peak, Math.abs(a), Math.abs(b))
      ll += a * a
      rr += b * b
      lr += a * b
    }
    assert.ok(peak > 0.04 && peak < 0.8, id)
    for (const sum of [ll, rr]) {
      const rms = Math.sqrt(sum / l.length)
      assert.ok(0.008 < rms && rms < 0.11, id)
    }
    const correlation = lr / Math.sqrt(ll * rr)
    assert.ok(correlation > -0.1 && correlation < 0.96, id)
  }
})

// Compare average spectral power at several frequencies in each octave
// without relying on a specific user's speakers, EQ or audio devices.
function octavePower(samples, frequency, rate) {
  let power = 0
  for (let probe = 0; probe < 10; probe++) {
    const c = 2 * Math.cos((2 * Math.PI * frequency * (1 + probe * 0.07)) / rate)
    let last = 0,
      prior = 0
    for (let i = 0; i < samples.length; i++) {
      const next = samples[i] + c * last - prior
      prior = last
      last = next
      if (i % 1200 === 1199) {
        power += last * last + prior * prior - c * last * prior
        last = prior = 0
      }
    }
  }
  return 10 * Math.log10(power)
}

test('白噪音频谱平坦，粉红与棕色噪音分别呈约 3 dB 和 6 dB 的倍频程衰减', () => {
  const rate = 24000
  for (const [name, expected] of [
    ['white', 0],
    ['pink', 3],
    ['brown', 6],
  ]) {
    const [l] = renderAmbience('amb-' + name, rate, 3, 1836)
    const low = octavePower(l, 200, rate)
    const middle = octavePower(l, 800, rate)
    const high = octavePower(l, 3200, rate)
    for (const slope of [(low - middle) / 2, (middle - high) / 2]) {
      assert.ok(Math.abs(slope - expected) < 0.9, name + ' ' + slope)
    }
  }
})

test('离线重建不依赖全局状态，不同种子可换一版风雨细节', () => {
  const generate = (seed) => renderAmbience('amb-shore', 44100, 0.5, seed)
  const first = generate(0)
  assert.notDeepEqual(generate(9), first)
  assert.deepEqual(generate(0), first)
  assert.equal(first[0].length, 22050)
  assert.throws(() => renderAmbience('unknown', 24000, 1), RangeError)
  assert.throws(() => renderAmbience('amb-fan', 24000, -1), RangeError)
  assert.throws(() => renderAmbience('amb-white', Infinity, Infinity), RangeError)
})
