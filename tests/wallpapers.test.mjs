import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { scenes, poster } from '../client/scenes/catalog.js'
import { posters, faces, sceneBounds } from '../client/scenes/posters.js'
import { createShoal, koiPaths, segments } from '../client/scenes/koi-paths.js'
import { reliefWidth, reliefHeight, reliefStrip } from '../client/scenes/relief.js'

const themes = Object.keys(scenes)
const carvings = themes.filter((id) => scenes[id].shader === 'zodiac3d')
const projectAsset = (path) => new URL('../public' + path, import.meta.url)

test('first-frame settings cover the entire gallery without loading effect data', () => {
  assert.deepEqual(Object.keys(posters).sort(), [...themes].sort())
  for (const [id, surface] of Object.entries(posters)) {
    assert.ok(['light', 'dark'].includes(surface.tone), id)
    assert.match(surface.color, /^#[0-9a-f]{6}$/i)
    assert.ok(Object.hasOwn(faces, surface.clock), id)
    for (const key of ['movement', 'sample', 'cinema', 'params', 'paletteA', 'paletteB']) {
      assert.ok(!Object.hasOwn(surface, key), id + ' eager ' + key)
    }
    assert.ok(scenes[id].movement && scenes[id].cinema.length === 4, id)
    const [x, y, w, h] = sceneBounds(
      { width: 390, height: 844 },
      { naturalWidth: 1920, naturalHeight: 1080 },
      id,
    )
    assert.ok(x <= 0 && y <= 0 && x + w >= 390 && y + h >= 844, id + ' leaves a gap')
  }
})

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
    // 20 minutes, sampled at 30 Hz. Compare the exact path derivatives used by
    // the rig with positions half a frame either side, including t=600s.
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
        // Retain the previous minimum spacing envelope in addition to
        // the articulated body checks below.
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

test('the articulated carp steer nose first and coast without stretching or flipping', () => {
  for (const aspect of [0.4, 0.7, 1.6, 21 / 9]) {
    const shoal = createShoal()
    const previous = new Float64Array(12)
    const strokes = shoal.poses.map(() => ({ left: 0, right: 0, glide: 0 }))
    // More than one full circuit, including the turns through ±pi.
    for (let frame = 0; frame < 80 * 60; frame++) {
      shoal.update(frame / 60, aspect)
      for (const [i, pose] of shoal.poses.entries()) {
        const { bones, length } = pose
        const j = i * 4
        const x = shoal.fish[j] + length * bones[0]
        const y = shoal.fish[j + 1] + length * bones[1]
        if (frame) {
          const dx = x - previous[j],
            dy = y - previous[j + 1]
          const forward = dx * bones[2] + dy * bones[3]
          assert.ok(forward > 0.89 * Math.hypot(dx, dy), 'nose slid sideways or backwards')
          assert.ok(
            previous[j + 2] * bones[2] + previous[j + 3] * bones[3] > Math.cos(Math.PI / 180),
            'skull snapped',
          )
        }
        previous.set([x, y, bones[2], bones[3]], j)
        // Measure the actual angle of the tail tip relative to the stalk.
        // A rigid fish could still report a convincing range of effort.
        const tip = segments * 4
        const stalk = 4 * Math.round(0.69 * segments)
        const sweep = bones[stalk + 2] * bones[tip + 3] - bones[stalk + 3] * bones[tip + 2]
        const stroke = strokes[i]
        if (pose.effort < 0.3) stroke.glide = Math.max(stroke.glide, Math.abs(sweep))
        if (pose.effort > 0.7) {
          stroke.left = Math.max(stroke.left, -sweep)
          stroke.right = Math.max(stroke.right, sweep)
        }
        for (let k = 4; k < bones.length; k += 4) {
          const link = Math.hypot(bones[k] - bones[k - 4], bones[k + 1] - bones[k - 3])
          assert.ok(Math.abs(link - 1 / segments) < 1e-6)
          assert.ok(bones[k - 2] * bones[k + 2] + bones[k - 1] * bones[k + 3] > 0.96, 'body folded back')
          assert.ok(Math.abs(shoal.fish[j] + length * bones[k]) < aspect / 2)
          assert.ok(Math.abs(shoal.fish[j + 1] + length * bones[k + 1]) < 0.5)
        }
      }
    }
    for (const { left, right, glide } of strokes) {
      assert.ok(Math.min(left, right) > 0.6, 'missing a left or right power stroke')
      assert.ok(glide > 0 && glide < 0.6, 'tail did not relax between strokes')
    }
  }
})

test('each koi loads into a turn, releases the tail later and glides between bouts', () => {
  const shoal = createShoal()
  const hz = 60
  const rad = Math.PI / 180
  const samples = shoal.poses.map(() => [])
  const angle = (b, from, to) => {
    const a = 4 * from + 2,
      c = 4 * to + 2
    return Math.atan2(b[a] * b[c + 1] - b[a + 1] * b[c], b[a] * b[c] + b[a + 1] * b[c + 1])
  }
  // Observe the actual joint angles and the velocity at the nose. A change
  // in the controller's effort alone should never make this test pass.
  for (let f = 0; f < 76 * hz; f++) {
    shoal.update(f / hz, 1.6)
    for (const [i, { bones: b, length, stroke, effort }] of shoal.poses.entries()) {
      const x = shoal.fish[4 * i] + length * b[0],
        y = shoal.fish[4 * i + 1] + length * b[1]
      const last = samples[i].at(-1)
      const speed = last ? (hz * Math.hypot(x - last.x, y - last.y)) / length : 0
      const yaw = last ? hz * Math.asin(last.tx * b[3] - last.ty * b[2]) : 0
      samples[i].push({
        x,
        y,
        tx: b[2],
        ty: b[3],
        speed,
        yaw,
        stroke,
        effort,
        bend: angle(b, 22, 0),
        flex: angle(b, 22, segments),
        tail: angle(b, 12, segments),
      })
    }
  }
  for (const frames of samples) {
    let still = 0,
      glides = 0,
      turns = 0,
      surges = 0
    for (let f = hz; f < frames.length - hz; f++) {
      const { speed, yaw, bend, flex, tail, stroke, effort } = frames[f]
      if (Math.abs(flex) < 8 * rad && Math.abs(tail) < 12 * rad && speed > 0.06 && effort < 0.24) {
        if (++still === hz / 2) glides++
      } else still = 0

      // On an intentional turn, the head leads the C-bend. The trunk
      // opens again while the last rays are still catching up.
      const side = Math.sign(bend)
      const peak = Math.abs(bend)
      if (
        peak > 36 * rad &&
        flex * side > 8 * rad &&
        side * frames[f - 1].bend < peak &&
        side * frames[f + 1].bend <= peak
      ) {
        const entry = frames
          .slice(f - 48, f - 14)
          .some((m) => m.yaw * side > 12 * rad && (bend - m.bend) * side > 14 * rad)
        const release = frames
          .slice(f + 9, f + 47)
          .some((m) => m.flex * side < -14 * rad && (bend - m.bend) * side > 13 * rad)
        if (entry && release) turns++
      }
      if (
        stroke !== frames[f - 1].stroke &&
        effort > 0.65 &&
        speed > 1.05 * Math.max(frames[f - 43].speed, frames[f + 28].speed)
      )
        surges++
      assert.ok(Math.abs(yaw) < 60 * rad)
    }
    assert.ok(glides >= 6, 'no sustained relaxed coasting')
    assert.ok(turns >= 5, 'trunk and tail moved as a rigid unit')
    assert.ok(surges >= 5, 'power strokes missing forward impulse or deceleration')
  }
})

test('a stroke leaves a stationary wake and the same pose can be reconstructed after a seek or resize', () => {
  const shoal = createShoal()
  const origin = createShoal()
  for (const t of [4, 599.99, 1006, 3600, 43200, 4]) {
    shoal.update(t, 0.7)
    const previous = shoal.wakes.slice()
    const directions = shoal.directions.slice()
    shoal.update(t + 1 / 60, 0.7)
    for (let i = 0; i < previous.length; i += 8) {
      // Rewind to the push and check that the ripple began at that tail.
      origin.update(t - previous[i + 2] * 2.15, 0.7)
      const { length, bones } = origin.poses[i / 8]
      const tail = (segments - 2) * 4
      for (const axis of [0, 1]) {
        const position = origin.fish[i / 2 + axis] + bones[tail + axis] * length
        assert.ok(Math.abs(previous[i + axis] - position) < 1e-6)
      }
      // If a new wave started, the previous one moved to the older slot.
      const j = shoal.wakes[i + 2] < previous[i + 2] ? i + 4 : i
      assert.ok(shoal.wakes[j + 2] > previous[i + 2])
      assert.equal(shoal.wakes[j], previous[i])
      assert.equal(shoal.wakes[j + 1], previous[i + 1])
      assert.ok(Math.abs(Math.hypot(directions[i / 2], directions[i / 2 + 1]) - 1) < 1e-6)
      assert.equal(shoal.directions[j / 2], directions[i / 2])
      assert.equal(shoal.directions[j / 2 + 1], directions[i / 2 + 1])
    }
    shoal.update(t + 12, 1.6)
    shoal.update(t, 0.7)
    const fresh = createShoal()
    fresh.update(t, 0.7)
    assert.deepEqual(shoal.wakes, previous)
    assert.deepEqual(shoal.directions, directions)
    assert.deepEqual(shoal.poses, fresh.poses)
    assert.deepEqual(shoal.fish, fresh.fish)
  }
})
