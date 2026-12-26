import assert from 'node:assert/strict'
import { engine, measure, withWallpaperBrowser, writeReport } from './wallpaper-qa.mjs'

const fps = 30
const count = 60
const samples = [
  // Ordinary motion, a near-vertical turn, portrait and long-running windows.
  [480, 300, 4],
  [480, 300, 33.9],
  [300, 650, 599],
  [960, 540, 599],
  [480, 300, 3599],
]
export async function checkLake(page, version) {
  const checks = []
  for (const [width, height, startTime] of samples) {
    const times = Array.from({ length: count }, (_, i) => startTime + i / fps)
    const { lake: m } = await measure(page, ['lake'], width, height, times)
    checks.push({
      startTime,
      resolution: [width, height],
      frames: m.frames,
      meanFrameDelta: m.motion,
      maxFrameDelta: m.peakMotion,
      p95FrameDelta: m.p95Motion,
      maxChangedArea: m.maxChangedArea,
      continuous: m.minMotion > 0 && m.peakMotion < 2 && m.maxChangedArea < 0.02,
    })
  }
  const result = {
    checkedAt: new Date().toISOString(),
    engine,
    version,
    frames: count * checks.length,
    fpsStep: fps,
    maxFrameDelta: Math.max(...checks.map((m) => m.maxFrameDelta)),
    continuous: checks.every((m) => m.continuous),
    criteria:
      'No frozen frames, peak RGB delta < 2, fewer than 2% of pixels jumping by 32 or more channel values',
    samples: checks,
  }
  await writeReport('lake-continuity-' + engine, result)
  console.log(JSON.stringify(result))
  assert.equal(result.continuous, true, engine + ' lake continuity spike')
}

if (import.meta.main) await withWallpaperBrowser(checkLake)
