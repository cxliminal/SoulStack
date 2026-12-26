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
    const { landscape } = await import('/scripts/pet-landscapes.mjs')
    const { paintPets } = await import('/client/scenes/pets/stage.js')
    const { sceneBounds } = await import('/client/scenes/catalog.js')
    window.petPlate = (id) => {
      const bg = document.createElement('canvas')
      bg.width = 2880
      bg.height = 1800
      landscape(bg.getContext('2d', { willReadFrequently: true }), id)
      const sample = document.createElement('canvas')
      sample.width = 300
      sample.height = 207
      const c = sample.getContext('2d')
      const image = { naturalWidth: bg.width, naturalHeight: bg.height }
      c.drawImage(bg, ...sceneBounds(sample, image, id))
      paintPets(c, id, 0, 300, 207, { thumb: true, x: 150, bottom: 207 * 0.91, size: 207 * 0.947 })
      return [bg, sample].map((el, i) => el.toDataURL('image/jpeg', i ? 0.96 : 0.902).split(',')[1])
    }
    const stage = createStage(canvas)
    window.renderScene = async (id, width, height, t, quality) => {
      if (!stage) throw Error('WebGL2 required to render theme previews')
      stage.mount(id, await sceneImage(id))
      stage.resize(width, height)
      stage.frame(t)
      return canvas.toDataURL('image/jpeg', quality).split(',')[1]
    }
  })
  for (const [id, scene] of Object.entries(scenes)) {
    if (process.argv.includes('--refresh') && !scene.params && id !== 'lake') continue
    if (process.argv.includes('--pets') && !scene.pet) continue
    if (scene.pet) {
      const [plate, sample] = await page.evaluate((name) => window.petPlate(name), id)
      await writeFile(out + '/' + id + '.jpg', Buffer.from(plate, 'base64'))
      await writeFile(out + '/samples/' + id + '.jpg', Buffer.from(sample, 'base64'))
      console.log(id, sample.length)
      continue
    }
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
