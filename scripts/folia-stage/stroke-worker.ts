/* Fit the open AnimCJK medians to the ink of the chosen font. No learned
   weights. Folia's own tracing, stroke masks and live drawing run downstream. */
import { buildFontStrokesGlyph, OUTLINE_SIDE } from './src/services/fontStrokes/fontStrokesOutline'

type Points = Array<[number, number]>
type Raster = { img: Float32Array; a: number; bx: number; by: number }
const side = OUTLINE_SIDE

function outline({ img, ...grid }: Raster, paths: Points[]) {
  const ink: number[] = []
  let x0 = side,
    x1 = 0,
    y0 = side,
    y1 = 0
  for (let i = 0; i < img.length; i++) {
    if (img[i] < 0.5) continue
    const x = i % side,
      y = (i - x) / side
    ink.push(i)
    x0 = Math.min(x0, x)
    x1 = Math.max(x1, x)
    y0 = Math.min(y0, y)
    y1 = Math.max(y1, y)
  }
  if (!ink.length || !paths.length) return null
  // Median endpoints stop just inside the printed glyph. Map both axes
  // independently so a single horizontal or vertical stroke stays thin.
  const points = paths.flat()
  function axis(k: number, min: number, max: number) {
    const values = points.map((p) => p[k])
    const low = Math.min(...values),
      high = Math.max(...values)
    const inset = Math.min((max - min) * 0.32, 6)
    const scale = (max - min - 2 * inset) / Math.max(high - low, 100)
    return (n: number) => (min + max) / 2 + (n - (low + high) / 2) * scale
  }
  const x = axis(0, x0, x1),
    y = axis(1, y0, y1)
  const owners = new Int8Array(img.length).fill(-1)
  const distances = new Float32Array(img.length).fill(Infinity)
  const pens = paths.map((path, k) => {
    const pen = new Float32Array(path.length * 2)
    for (let j = 0; j < path.length; j++) {
      const a = x(path[j][0]),
        b = y(path[j][1])
      pen[2 * j] = (a * 2) / side - 1
      pen[2 * j + 1] = (b * 2) / side - 1
      if (!j) continue
      const vx = x(path[j - 1][0]) - a,
        vy = y(path[j - 1][1]) - b
      const norm = vx * vx + vy * vy || 1
      for (const i of ink) {
        const dx = (i % side) - a,
          dy = Math.floor(i / side) - b
        const t = Math.min(1, Math.max(0, (dx * vx + dy * vy) / norm))
        const d = (dx - t * vx) ** 2 + (dy - t * vy) ** 2
        if (d < distances[i]) {
          distances[i] = d
          owners[i] = k
        }
      }
    }
    return pen
  })
  return buildFontStrokesGlyph(owners, pens, grid)
}

self.onmessage = ({ data }) => {
  const { raster, paths } = data
  self.postMessage(outline(raster, paths))
}
