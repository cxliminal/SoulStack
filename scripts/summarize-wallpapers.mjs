import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { scenes } from '../client/scenes/catalog.js'
import { writeReport } from './wallpaper-qa.mjs'

const engines = process.argv.slice(2)
assert.ok(engines.length > 0, 'Pass the engines that were tested')
const reports = {}
const versions = {}
const dates = {}
const ids = Object.keys(scenes)
const scenarios = {}
let lowest = 100
for (const engine of engines) {
  const name = 'wallpaper-iteration-report-' + engine + '.json'
  const report = JSON.parse(await readFile('output/wallpapers/' + name))
  assert.equal(report.engine, engine)
  assert.equal(report.rounds.length, 10)
  assert.equal(new Set(report.rounds.map((r) => r.label)).size, 10)
  for (const round of report.rounds) {
    const result = (scenarios[round.label] ??= {
      resolution: round.resolution,
      times: round.times,
      passed: {},
    })
    assert.deepEqual(round.times, result.times)
    assert.deepEqual(round.resolution, result.resolution)
    result.passed[engine] = round.scenes.filter((s) => s.score === 100).length
    assert.deepEqual(
      round.scenes.map((s) => s.id),
      ids,
    )
    assert.ok(round.scenes.every((s) => s.metrics.frames === 10))
    lowest = Math.min(lowest, ...round.scenes.map((s) => s.score))
  }
  dates[engine] = report.checkedAt
  versions[engine] = report.version
  reports[engine] = name
}
assert.equal(Object.keys(scenarios).length, 10)
const summary = {
  engines,
  versions,
  dates,
  themes: ids.length,
  passesPerTheme: 10,
  framesPerPass: 10,
  framesMeasured: engines.length * ids.length * 100,
  scenarios,
  score: lowest,
  scope: 'Lowest technical pass rate across themes, engines and scenarios. No subjective quality score.',
  reports,
}
await writeReport('wallpaper-cross-browser-summary', summary)
console.log(summary)
assert.equal(lowest, 100, 'See detailed wallpaper reports for failed criteria')
