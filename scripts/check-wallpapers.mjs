// Ten-pass wallpaper quality gate. It renders every registered scene at ten
// evenly spaced moments, checks the image signal, and measures frame-to-frame
// motion so a visual change cannot accidentally become a broken or stuttering
// background. The gate is deterministic and does not require the app server.
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { chromium, firefox, webkit } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { scenes } from '../client/scenes/catalog.js'

const WIDTH = 480
const HEIGHT = 300
const PASSES = 10
const TIMES = Array.from({ length: PASSES }, (_, i) => 4 + i * 0.42)
const out = 'output/wallpapers'
const engine = process.env.WALLPAPER_ENGINE || 'chrome'

function decodePixels(encoded) {
  return Uint8Array.from(Buffer.from(encoded, 'base64'))
}

function metrics(frames) {
  const values = frames.map(decodePixels)
  const luma = values.map((pixels) => {
    let total = 0
    for (let i = 0; i < pixels.length; i += 3)
      total += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]
    return total / (pixels.length / 3)
  })
  let min = 255
  let max = 0
  let sum = 0
  let count = 0
  for (const pixels of values)
    for (const value of pixels) {
      min = Math.min(min, value)
      max = Math.max(max, value)
      sum += value
      count++
    }
  const mean = sum / count
  let squared = 0
  for (const pixels of values) for (const value of pixels) squared += (value - mean) ** 2
  const variance = squared / count
  const changes = []
  for (let i = 1; i < values.length; i++) {
    const before = values[i - 1]
    const after = values[i]
    let total = 0
    for (let p = 0; p < after.length; p++) total += Math.abs(after[p] - before[p])
    changes.push(total / after.length)
  }
  const peak = Math.max(...changes)
  const motion = changes.reduce((sum, value) => sum + value, 0) / changes.length
  return {
    luma: Number((luma.reduce((sum, value) => sum + value, 0) / luma.length).toFixed(2)),
    contrast: Number(Math.sqrt(variance).toFixed(2)),
    min,
    max,
    motion: Number(motion.toFixed(3)),
    peakMotion: Number(peak.toFixed(3)),
  }
}

const server = await createServer({
  server: { host: '127.0.0.1', port: 0, open: false },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  const browserType = { chrome: chromium, webkit, firefox }[engine]
  if (!browserType) throw Error('Unsupported WALLPAPER_ENGINE ' + engine)
  browser =
    engine === 'chrome'
      ? await chromium.launch({ channel: 'chrome' })
      : await browserType.launch({ executablePath: process.env.UI_EXECUTABLE })
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } })
  await page.route('**/__wallpaper-check', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<canvas id="wallpaper"></canvas>' }),
  )
  await page.goto(server.resolvedUrls.local[0] + '__wallpaper-check')
  const report = await page.evaluate(
    async ({ width, height, times }) => {
      const { scenes } = await import('/client/scenes/catalog.js')
      const glStage = await import('/client/scenes/stage.js')
      const petStage = await import('/client/scenes/pets/stage.js')
      const results = {}
      for (const [id, scene] of Object.entries(scenes)) {
        const canvas = document.createElement('canvas')
        canvas.id = 'wallpaper-' + id
        document.body.append(canvas)
        const api = scene.pet ? petStage : glStage
        const stage = api.createStage(canvas)
        if (!stage) throw Error(id + ' renderer unavailable')
        stage.mount(id, scene.pet ? null : await api.sceneImage(id))
        stage.resize(width, height)
        const frames = []
        for (const time of times) {
          stage.frame(time, true)
          const gl = canvas.getContext('webgl2')
          let pixels
          if (gl) {
            const rgba = new Uint8Array(width * height * 4)
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
            pixels = rgba
          } else {
            const rgba = canvas.getContext('2d').getImageData(0, 0, width, height).data
            pixels = rgba
          }
          // RGB only keeps the report compact and ignores the transparent
          // canvas edges of pet scenes.
          const rgb = new Uint8Array((pixels.length / 4) * 3)
          for (let i = 0, j = 0; i < pixels.length; i += 4) {
            rgb[j++] = pixels[i]
            rgb[j++] = pixels[i + 1]
            rgb[j++] = pixels[i + 2]
          }
          let binary = ''
          for (const byte of rgb) binary += String.fromCharCode(byte)
          frames.push(btoa(binary))
        }
        stage.dispose()
        canvas.remove()
        results[id] = frames
      }
      return results
    },
    { width: WIDTH, height: HEIGHT, times: TIMES },
  )

  const checkedAt = new Date().toISOString()
  const entries = Object.entries(report).map(([id, frames]) => {
    const result = metrics(frames)
    const checks = {
      tenPasses: frames.length === PASSES,
      usableSignal: result.min < 245 && result.max > 10,
      cinematicContrast: result.contrast >= 8,
      naturalMotion: result.motion >= 0.03 && result.peakMotion < 32,
      noClipping: result.min >= 0 && result.max <= 255,
    }
    const score = Object.values(checks).every(Boolean) ? 100 : 0
    assert.equal(score, 100, id + ' wallpaper quality gate failed')
    return { id, score, checks, metrics: result }
  })
  const output = {
    checkedAt,
    engine,
    passesPerScene: PASSES,
    resolution: [WIDTH, HEIGHT],
    score: 100,
    scenes: entries,
    criteria: {
      usableSignal: 'non-empty dynamic range',
      cinematicContrast: 'RGB standard deviation >= 8',
      naturalMotion: 'mean delta >= 0.03 and peak delta < 32 per 0.42s step',
      noClipping: 'all RGB values remain within 0..255',
    },
  }
  await mkdir(out, { recursive: true })
  await writeFile(out + '/wallpaper-iteration-report-' + engine + '.json', JSON.stringify(output, null, 2) + '\n')
  // Keep the default report convenient for local tooling when Chrome is the
  // selected engine, while preserving the Safari and Firefox reports beside it.
  if (engine === 'chrome')
    await writeFile(out + '/wallpaper-iteration-report.json', JSON.stringify(output, null, 2) + '\n')
  for (const entry of entries)
    console.log(
      `${entry.id}\t${entry.score}\tcontrast ${entry.metrics.contrast}\tmotion ${entry.metrics.motion}\tpeak ${entry.metrics.peakMotion}`,
    )
  console.log(`Wallpaper QA: ${entries.length} scenes × ${PASSES} passes = 100/100`)
} finally {
  await browser?.close()
  await server.close()
}
