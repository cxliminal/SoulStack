// Local microbenchmark for representative real shader paths. Frame intervals
// include the display scheduler. The forced one-pixel readback is conservative.
import { withWallpaperBrowser, engine, writeReport } from './wallpaper-qa.mjs'
import assert from 'node:assert/strict'

await withWallpaperBrowser(async (page, version) => {
  const measurements = await page.evaluate(async () => {
    const { createStage, sceneImage } = await import('/client/scenes/stage.js')
    const canvas = document.createElement('canvas')
    document.body.append(canvas)
    const stage = createStage(canvas)
    const gl = canvas.getContext('webgl2')
    const next = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const pixel = new Uint8Array(4)
    const quantile = (samples, percent) =>
      Number([...samples].sort((a, b) => a - b)[Math.floor(samples.length * percent)].toFixed(2))
    const measurements = []
    try {
      for (const [id, width, height] of [
        ['lake', 1280, 800],
        ['teahouse', 1280, 800],
        ['zodiac_dragon', 1280, 800],
        ['zodiac_goat', 1280, 800],
        ['zodiac_dragon', 390, 844],
        ['zodiac_rabbit', 390, 844],
      ]) {
        stage.mount(id, await sceneImage(id, width / height))
        stage.resize(width, height)
        const intervals = []
        const costs = []
        let previous = await next()
        for (let pass = -8; pass < 36; pass++) {
          const now = await next()
          const start = performance.now()
          stage.frame(4 + now / 1000)
          gl.readPixels(width >> 1, height >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
          if (gl.getError() || gl.isContextLost()) throw new Error(id + ' unavailable')
          if (pass >= 0) {
            intervals.push(now - previous)
            costs.push(performance.now() - start)
          }
          previous = now
        }
        measurements.push({
          id,
          resolution: [width, height],
          frames: intervals.length,
          medianInterval: quantile(intervals, 0.5),
          p95Interval: quantile(intervals, 0.95),
          medianDraw: quantile(costs, 0.5),
          p95Draw: quantile(costs, 0.95),
          meanFps: Number(((1000 * intervals.length) / intervals.reduce((s, x) => s + x, 0)).toFixed(1)),
        })
      }
      return measurements
    } finally {
      stage.dispose()
      canvas.remove()
    }
  })
  console.table(measurements)
  assert.ok(measurements.every((m) => m.meanFps > 0 && Number.isFinite(m.meanFps)))
  await writeReport('wallpaper-performance-' + engine, {
    engine,
    version,
    checkedAt: new Date().toISOString(),
    scope:
      'Headless local shader benchmark in milliseconds with synchronous readback. Portrait denotes a canvas size on the same machine. No full-app UI or device performance guarantee.',
    measurements,
  })
})
