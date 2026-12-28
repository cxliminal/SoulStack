import { useSyncExternalStore } from 'react'
import { StageWorker } from './stage-worker'
import StrokeWorker from './stroke-worker?worker&inline'
import { loadNebbiaStrokes, getNebbiaStrokeMedians } from './src/components/visualizer/nebbia/nebbiaStrokes'
import { fontStackOfKey, fontWeightOfKey } from './src/services/fontStrokes/fontStrokesKey'
import { FontStrokesMemory } from './src/services/fontStrokes/fontStrokesMemory'
import { renderCanon, isModelChar } from './src/services/fontStrokes/fontStrokesRaster'
export * from './src/services/fontStrokes/fontStrokesKey'
export { isModelChar }
export { EM_UNITS } from './src/services/fontStrokes/fontStrokesOutline'

// Glyphs are computed on demand in an isolated worker. Stay one glyph in
// flight, yield for rendering, and cancel a previous song's remaining work.
const memory = new FontStrokesMemory(1500)
type Job = { fontKey: string; chars: Set<string> }
const jobs = new Set<Job>()
let worker: StageWorker | undefined
let scheduled = false
let failed = false

// Folia intentionally decides each word's drawing method only once while
// singing. With the clock stopped a late glyph would otherwise never appear.
let focus = ''
let paused = true
let revision = 0
let redraw: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function prioritize(job: Job) {
  job.chars = new Set([...Array.from(focus).filter((ch) => job.chars.has(ch)), ...job.chars])
}
function refreshStill() {
  if (!paused || redraw) return
  redraw = setTimeout(() => {
    redraw = undefined
    if (!paused) return
    revision++
    for (const listener of listeners) listener()
  }, 120)
}
export function setStrokePosition(text: string, stopped: boolean) {
  if (focus === text && paused === stopped) return
  focus = text
  paused = stopped
  for (const job of jobs) prioritize(job)
  refreshStill()
}
export function usePausedStrokeRevision(enabled: boolean) {
  return useSyncExternalStore(subscribe, () => (enabled ? revision : 0))
}

function schedule() {
  if (scheduled || !jobs.size || failed) return
  scheduled = true
  if ('requestIdleCallback' in window) requestIdleCallback(next, { timeout: 60 })
  else requestAnimationFrame(next)
}
function next() {
  for (const { fontKey, chars } of jobs) {
    for (const ch of chars) {
      chars.delete(ch)
      if (memory.has(fontKey, ch)) continue
      const paths = getNebbiaStrokeMedians(ch)
      const stack = fontStackOfKey(fontKey)
      if (!paths || !stack) continue
      const raster = renderCanon(ch, stack, fontWeightOfKey(fontKey) ?? 400)
      if (!raster) continue
      try {
        worker ??= new StageWorker(
          () => new StrokeWorker(),
          () => import('./stroke-worker.ts?cpu'),
        )
        worker.onmessage = ({ data }) => {
          memory.setMany(fontKey, [[ch, data]])
          if (focus.includes(ch)) refreshStill()
          scheduled = false
          schedule()
        }
        worker.onerror = () => {
          failed = true
          worker?.terminate()
        }
        worker.postMessage({ paths, raster }, [raster.img.buffer])
      } catch {
        failed = true
      }
      return
    }
  }
  scheduled = false
}
export function registerFontStrokesConsumer({ fontKey, chars = '' }: { fontKey: string; chars?: string }) {
  const job = { fontKey, chars: new Set(Array.from(chars).filter(isModelChar)) }
  let live = true
  if (job.chars.size)
    void loadNebbiaStrokes().then(async (data) => {
      if (!live || !data) return
      await document.fonts.ready
      if (live) {
        prioritize(job)
        jobs.add(job)
        schedule()
      }
    })
  return () => {
    live = false
    jobs.delete(job)
  }
}
export const getFontStrokes = (fontKey: string, ch: string) => memory.get(fontKey, ch)
export const subscribeFontStrokes = (listener: (fontKey: string) => void) => memory.subscribe(listener)
