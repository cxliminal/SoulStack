// Export an actual frame for reduced-motion and non-WebGL browsers. No
// application data, API server, or application state is required.
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { writeFile, mkdir } from 'node:fs/promises'
import { scenes } from '../client/scenes/catalog.js'

const out = 'public/scenes'
await mkdir(out + '/samples', { recursive: true })
const server = await createServer({ server: { host: '127.0.0.1', port: 0, open: false }, logLevel: 'error' })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage()
  await page.route('**/__gallery', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }),
  )
  await page.goto(server.resolvedUrls.local[0] + '__gallery')
  await page.evaluate(async () => {
    const { createStage, sceneImage } = await import('/client/scenes/stage.js')
    const canvas = document.querySelector('canvas')
    const stage = createStage(canvas)
    if (!stage) throw Error('WebGL2 required to render theme previews')
    window.renderScene = async (id, width, height, t, quality) => {
      stage.mount(id, await sceneImage(id))
      stage.resize(width, height)
      stage.frame(t)
      return canvas.toDataURL('image/jpeg', quality).split(',')[1]
    }
  })
  for (const [id, scene] of Object.entries(scenes)) {
    const render = async (w, h, q) =>
      Buffer.from(
        await page.evaluate((options) => window.renderScene(...options), [id, w, h, 4, q]),
        'base64',
      )
    if (!scene.source) await writeFile(out + '/' + id + '.jpg', await render(2048, 1280, 0.94))
    const thumb = await render(300, 207, 0.9)
    await writeFile(out + '/samples/' + id + '.jpg', thumb)
    console.log(id, thumb.length)
  }
} finally {
  await browser?.close()
  await server.close()
}
