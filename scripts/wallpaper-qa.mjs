// Measure frames inside the browser. Only two RGBA buffers are retained,
// regardless of the number of themes, instead of transferring hundreds of
// megabytes of base64 frames over the browser automation connection.
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium, firefox, webkit } from 'playwright-core'
import { createServer } from 'vite'

export const engine = process.env.WALLPAPER_ENGINE || 'chrome'

export async function writeReport(name, data) {
  await mkdir('output/wallpapers', { recursive: true })
  await writeFile('output/wallpapers/' + name + '.json', JSON.stringify(data, null, 2) + '\n')
}

export async function withWallpaperBrowser(run) {
  const type = { chrome: chromium, webkit, firefox }[engine]
  if (!type) throw new Error('Unsupported WALLPAPER_ENGINE ' + engine)
  const server = await createServer({
    server: { host: '127.0.0.1', port: 0, open: false },
    logLevel: 'error',
  })
  let browser
  try {
    await server.listen()
    const options =
      engine === 'chrome' ? { channel: 'chrome' } : { executablePath: process.env.UI_EXECUTABLE }
    browser = await type.launch(options)
    const page = await browser.newPage({ viewport: { width: 960, height: 600 } })
    await page.route('**/__wallpaper-check', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }),
    )
    await page.goto(server.resolvedUrls.local[0] + '__wallpaper-check')
    return await run(page, browser.version())
  } finally {
    await browser?.close()
    await server.close()
  }
}

export async function measure(page, ids, width, height, times) {
  const payload = { ids, width, height, times }
  if (page.measure) return page.measure(payload)
  return page.evaluate(async (args) => {
    const { collect } = await import('/scripts/wallpaper-metrics.js')
    return collect(args)
  }, payload)
}
