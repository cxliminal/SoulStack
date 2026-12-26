import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { scenes, poster } from '../client/scenes/catalog.js'
import { koiPaths } from '../client/scenes/koi-paths.js'
import { reliefWidth, reliefHeight, reliefStrip } from '../client/scenes/relief.js'

const themes = Object.keys(scenes)
const carvings = themes.filter((id) => scenes[id].shader === 'zodiac3d')
const projectAsset = (path) => new URL('../public' + path, import.meta.url)

test('every wallpaper has its own locally available thumbnail and fallback', () => {
  assert.equal(themes.length, 45)
  assert.equal(carvings.length, 12)
  assert.equal(themes.filter((id) => scenes[id].params && !scenes[id].shader).length, 20)
  assert.equal(new Set(themes.map((id) => scenes[id].name)).size, themes.length)
  assert.equal(new Set(themes.map((id) => scenes[id].sample)).size, themes.length)
  for (const id of themes) {
    const sample = statSync(projectAsset(scenes[id].sample))
    assert.ok(sample.size > 500 && sample.size < 100000, id + ' unexpected thumbnail size')
    const fallback = statSync(projectAsset(poster(id, 16 / 9)))
    assert.ok(fallback.size > 1000, id + ' fallback empty')
    if (!carvings.includes(id)) assert.equal(poster(id, 0.45), poster(id, 1), id)
  }
})

test('portrait and horizontal sculptures have distinct front surfaces with the expected depth range', () => {
  for (const id of carvings) {
    const horizontal = poster(id, 16 / 9)
    assert.equal(poster(id, 0.801), horizontal)
    const vertical = poster(id, 0.8)
    assert.notEqual(vertical, horizontal)
    const geometry = []
    for (const source of [horizontal, vertical]) {
      assert.ok(statSync(projectAsset(source)).size > 40000, id + ' texture empty')
      const buffer = readFileSync(projectAsset(source.replace(/\.jpg$/, '.bin')))
      assert.equal(buffer.length, 2 * reliefWidth * reliefHeight, id)
      const bins = new Set()
      for (let i = 0; i < buffer.length; i += 2) bins.add(buffer.readUInt16LE(i) >>> 8)
      assert.ok(bins.size >= 200, id + ' depth range too low')
      geometry.push(buffer)
    }
    assert.ok(!geometry[0].equals(geometry[1]), id + ' same shape in both orientations')
  }
})

test('indexed triangle strip covers each rectangular cell exactly twice', () => {
  const width = reliefWidth
  const height = reliefHeight
  const indices = reliefStrip()
  const cells = new Uint8Array((width - 1) * (height - 1))
  for (let i = 2; i < indices.length; i++) {
    const a = indices[i - 2],
      b = indices[i - 1],
      c = indices[i]
    if (a === b || b === c || a === c) continue
    const left = Math.min(a % width, b % width, c % width)
    const top = Math.floor(Math.min(a, b, c) / width)
    assert.equal(Math.max(a % width, b % width, c % width) - left, 1)
    assert.equal(Math.floor(Math.max(a, b, c) / width) - top, 1)
    assert.ok(top >= 0 && top < height - 1)
    cells[top * (width - 1) + left]++
  }
  assert.ok(cells.every((count) => count === 2))
})

test('all three koi follow their actual path tangents without reversing at long-window boundaries', () => {
  const interval = 1 / 60
  const before = new Float64Array(12)
  const after = new Float64Array(12)
  const current = new Float64Array(12)
  for (const aspect of [0.4, 0.45, 1, 16 / 9, 21 / 9]) {
    // 20 minutes, sampled at 30 Hz. Compare the exact derivatives sent to
    // WebGL with positions half a frame either side, including t=600s.
    for (let frame = 0; frame <= 36000; frame++) {
      const t = frame / 30
      koiPaths(t - interval, aspect, before)
      koiPaths(t + interval, aspect, after)
      koiPaths(t, aspect, current)
      for (let i = 0; i < 12; i += 4) {
        const dx = (after[i] - before[i]) / (2 * interval)
        const dy = (after[i + 1] - before[i + 1]) / (2 * interval)
        const vx = current[i + 2],
          vy = current[i + 3]
        assert.ok(Math.abs(dx - vx) < 1e-6 && Math.abs(dy - vy) < 1e-6)
        assert.ok(dx * vx + dy * vy > 0)
        assert.ok(Math.hypot(dx, dy) > 0.005)
        assert.ok(Math.abs(current[i]) < aspect * 0.5 && Math.abs(current[i + 1]) < 0.5)
        // Avoid stacked silhouettes. Project each fish's body and fins
        // onto the line between the two centres, in screen-height units.
        for (let j = 0; j < i; j += 4) {
          const x = current[i] - current[j],
            y = current[i + 1] - current[j + 1]
          const d = Math.hypot(x, y)
          const extent = (index) => {
            const ax = current[index + 2],
              ay = current[index + 3],
              speed = Math.hypot(ax, ay)
            const hx = ax / speed,
              hy = ay / speed
            const size = [0.09, 0.073, 0.052][index / 4] * Math.min(1, aspect * 0.9 + 0.38)
            return (
              (size *
                (1 + hy * 0.12) *
                Math.hypot((hx * x + hy * y) * (1.155 - 0.17 * hy * hy), 0.47 * (hx * y - hy * x))) /
              d
            )
          }
          assert.ok(d > extent(i) + extent(j), 'koi overlap at ' + t + 's')
        }
        const turn = Math.atan2(
          before[i + 2] * after[i + 3] - before[i + 3] * after[i + 2],
          before[i + 2] * after[i + 2] + before[i + 3] * after[i + 3],
        )
        assert.ok(Math.abs(turn) < Math.PI / 90, 'heading changed by 2° or more in a single frame')
      }
    }
  }
})
