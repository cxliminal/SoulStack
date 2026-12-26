import assert from 'node:assert/strict'
import { scenes } from '../client/scenes/catalog.js'
import { engine, measure, withWallpaperBrowser, writeReport } from './wallpaper-qa.mjs'

const ids = Object.keys(scenes)
const frameCount = 10
// Each pass exercises the entire gallery with a different crop or clock.
// The tests deliberately cross former reset points at 600 and 3600 seconds.
const variants = [
  ['desktop', 480, 300, 4],
  ['wide', 576, 243, 15],
  ['tablet', 400, 300, 29],
  ['square', 340, 340, 66],
  ['portrait-tablet', 288, 360, 117],
  ['phone', 195, 422, 205],
  ['narrow', 160, 325, 318],
  ['ten-minutes', 448, 252, 598.3],
  ['one-hour', 203, 360, 3598.3],
  ['twelve-hours', 400, 250, 43198.3],
]
const criteria = {
  complete: '10 rendered frames in this scenario',
  usableSignal: 'RGB range >= 30 and average luma between 3 and 252',
  cinematicContrast: 'luma standard deviation >= 8 on every frame',
  naturalMotion: 'mean RGB delta >= 0.03 and peak delta < 32 per 0.42s step',
  noClipping: 'fewer than 5% nearly black or nearly white pixels in each frame',
}

export async function checkIterations(page, version) {
  const rounds = []
  const failures = []
  for (const [label, width, height, start] of variants) {
    const times = Array.from({ length: frameCount }, (_, i) => start + i * 0.42)
    const report = await measure(page, ids, width, height, times)
    const entries = ids.map((id) => {
      const m = report[id]
      const checks = {
        complete: m.frames === times.length,
        usableSignal: m.max - m.min >= 30 && m.luma >= 3 && m.luma <= 252,
        cinematicContrast: m.contrast >= 8,
        naturalMotion: m.motion >= 0.03 && m.peakMotion < 32,
        noClipping: m.maxClippedFraction < 0.05,
      }
      const values = Object.values(checks)
      if (values.includes(false)) failures.push({ id, label, checks, metrics: m })
      return { id, score: (100 * values.filter(Boolean).length) / values.length, checks, metrics: m }
    })
    rounds.push({ label, resolution: [width, height], times, scenes: entries })
    console.log(
      engine,
      label,
      width + '×' + height,
      'passed',
      entries.filter((e) => e.score === 100).length + '/' + entries.length,
    )
  }
  const summaries = ids.map((id, i) => {
    const samples = rounds.map((round) => round.scenes[i])
    const checks = Object.fromEntries(
      Object.keys(criteria).map((key) => [key, samples.every((s) => s.checks[key])]),
    )
    const score = Math.min(...samples.map((s) => s.score))
    return { id, score, checks, metrics: samples[0].metrics }
  })
  const score = Math.min(...summaries.map((s) => s.score))
  const output = {
    checkedAt: new Date().toISOString(),
    engine,
    version,
    passesPerScene: rounds.length,
    framesPerPass: frameCount,
    score,
    scope:
      'Lowest technical pass rate across scenarios. Scene summaries include first-pass measurements. Does not measure visual realism, artistic quality or live frame rate.',
    scenes: summaries,
    criteria,
    rounds,
  }
  await writeReport('wallpaper-iteration-report-' + engine, output)
  if (engine === 'chrome') await writeReport('wallpaper-iteration-report', output)
  assert.deepEqual(failures, [], engine + ' wallpaper QA failed: ' + JSON.stringify(failures))
  console.log(
    engine,
    ids.length,
    'scenes ×',
    rounds.length,
    'scenarios ×',
    frameCount,
    'frames. Technical checks passed:',
    score + '/100',
  )
}

if (import.meta.main) await withWallpaperBrowser(checkIterations)
