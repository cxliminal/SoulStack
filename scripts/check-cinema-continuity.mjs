import assert from 'node:assert/strict'
import { scenes } from '../client/scenes/catalog.js'
import { engine, measure, withWallpaperBrowser, writeReport } from './wallpaper-qa.mjs'

const ids = Object.keys(scenes).filter((id) => scenes[id].params)
const fps = 30
const count = 60
const width = 320
const height = 200
// Cover the ten-minute boundary at which the old live clock reset.
const times = Array.from({ length: count }, (_, i) => 599 + i / fps)

export async function checkMovies(page, version) {
  const report = await measure(page, ids, width, height, times)
  const checkedAt = new Date().toISOString()
  for (const [family, filter] of [
    ['cinema', (scene) => !scene.shader],
    ['zodiac', (scene) => scene.shader === 'zodiac3d'],
  ]) {
    const members = ids.filter((id) => filter(scenes[id]))
    assert.equal(members.length, family === 'cinema' ? 20 : 12, family + ' catalog incomplete')
    const results = {}
    for (const id of members) {
      const m = report[id]
      results[id] = {
        maxFrameDelta: m.peakMotion,
        meanFrameDelta: m.motion,
        minFrameDelta: m.minMotion,
        maxChangedArea: m.maxChangedArea,
        continuous: m.minMotion > 0 && m.peakMotion < 5 && m.maxChangedArea < 0.035,
      }
    }
    await writeReport(family + '-continuity-' + engine, {
      checkedAt,
      engine,
      version,
      frames: count,
      fpsStep: fps,
      startTime: times[0],
      resolution: [width, height],
      criteria:
        'No frozen frames, peak RGB delta < 5, fewer than 3.5% of pixels jumping by 32 or more channel values',
      scenes: results,
    })
    for (const [id, m] of Object.entries(results)) {
      assert.equal(m.continuous, true, id + ' failed continuity: ' + JSON.stringify(m))
    }
    console.log(engine, members.length, family, 'scenes continuous over', count, 'frames each')
  }
}

if (import.meta.main) await withWallpaperBrowser(checkMovies)
