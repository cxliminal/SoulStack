// Browser-only renderer shared by installed Safari and Playwright.
export async function collect({ ids, width, height, times }) {
  const { scenes, decodedPoster, sceneBounds } = await import('/client/scenes/catalog.js')
  const landscape = await import('/client/scenes/stage.js')
  const pets = await import('/client/scenes/pets/stage.js')
  const stages = {}
  const results = {}
  const pixels = width * height
  const round = (x) => Number(x.toFixed(5))
  const mean = (a) => a.reduce((sum, x) => sum + x, 0) / a.length
  let current = new Uint8Array(pixels * 4)
  let previous = new Uint8Array(pixels * 4)
  try {
    for (const id of ids) {
      const pet = !!scenes[id].pet
      const api = pet ? pets : landscape
      if (!stages[pet]) {
        const canvas = document.createElement('canvas')
        document.body.append(canvas)
        const stage = api.createStage(canvas)
        if (!stage) throw new Error(id + ' renderer unavailable')
        const context = canvas.getContext(pet ? '2d' : 'webgl2')
        stages[pet] = { stage, context, canvas }
      }
      const { stage, context, canvas } = stages[pet]
      stage.mount(id, await api.sceneImage(id, width / height))
      stage.resize(width, height)
      if (canvas.width !== width || canvas.height !== height) throw new Error(id + ' incorrect viewport size')
      // Pet canvases contain only the foreground. Measure it over the CSS
      // poster, exactly as the application composites it.
      const backdrop = pet ? await decodedPoster(id) : null
      const deltas = [],
        brightness = [],
        contrast = [],
        clipped = []
      let min = 255,
        max = 0,
        maxChangedArea = 0
      for (const time of times) {
        stage.frame(time, true)
        if (pet) {
          context.save()
          context.globalCompositeOperation = 'destination-over'
          context.drawImage(backdrop, ...sceneBounds(canvas, backdrop, id))
          context.restore()
          current.set(context.getImageData(0, 0, width, height).data)
        } else {
          context.readPixels(0, 0, width, height, context.RGBA, context.UNSIGNED_BYTE, current)
          const error = context.getError()
          if (error || context.isContextLost()) throw new Error(id + ' WebGL error ' + error)
        }
        let sum = 0,
          square = 0,
          clippedPixels = 0,
          delta = 0,
          changed = 0
        for (let i = 0; i < current.length; i += 4) {
          const r = current[i],
            g = current[i + 1],
            b = current[i + 2]
          const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
          sum += luma
          square += luma * luma
          min = Math.min(min, r, g, b)
          max = Math.max(max, r, g, b)
          if (luma < 1 || luma > 254) clippedPixels++
          if (brightness.length > 0) {
            const dr = Math.abs(r - previous[i])
            const dg = Math.abs(g - previous[i + 1])
            const db = Math.abs(b - previous[i + 2])
            delta += dr + dg + db
            if (Math.max(dr, dg, db) >= 32) changed++
          }
        }
        if (brightness.length > 0) {
          deltas.push(delta / (3 * pixels))
          maxChangedArea = Math.max(maxChangedArea, changed / pixels)
        }
        const average = sum / pixels
        brightness.push(average)
        contrast.push(Math.sqrt(Math.max(0, square / pixels - average * average)))
        clipped.push(clippedPixels / pixels)
        const swap = previous
        previous = current
        current = swap
      }
      const sorted = [...deltas].sort((a, b) => a - b)
      results[id] = {
        frames: brightness.length,
        min,
        max,
        luma: round(mean(brightness)),
        contrast: round(Math.min(...contrast)),
        maxClippedFraction: round(Math.max(...clipped)),
        motion: round(mean(deltas)),
        peakMotion: round(Math.max(...deltas)),
        minMotion: round(Math.min(...deltas)),
        p95Motion: round(sorted[Math.floor(sorted.length * 0.95)]),
        maxChangedArea: round(maxChangedArea),
      }
    }
    return results
  } finally {
    for (const { stage, canvas, context } of Object.values(stages)) {
      stage.dispose()
      context.getExtension?.('WEBGL_lose_context')?.loseContext()
      canvas.remove()
    }
  }
}
