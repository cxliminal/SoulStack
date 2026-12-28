import { useEffect, useRef } from 'react'

// The content and CSS glass must be usable before the GPU compiles the
// decorative edge shaders. An inactive tab can wait until its next paint.
function afterPaint(canvas) {
  let cancelled = false
  let idle, dispose
  async function start() {
    const module = await import('./optics').catch(() => null)
    if (!cancelled && module) dispose = module.optics(canvas)
  }
  const frame = requestAnimationFrame(() => {
    if (window.requestIdleCallback) idle = window.requestIdleCallback(start, { timeout: 700 })
    else start()
  })
  return () => {
    cancelled = true
    cancelAnimationFrame(frame)
    if (idle !== undefined) window.cancelIdleCallback(idle)
    dispose?.()
  }
}

export function useOptics() {
  const canvas = useRef(null)
  useEffect(() => {
    if (!window.WebGL2RenderingContext) return
    const reduce = matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)')
    let stop
    function sync() {
      stop?.()
      stop = reduce.matches ? undefined : afterPaint(canvas.current)
    }
    sync()
    reduce.addEventListener('change', sync)
    return () => {
      reduce.removeEventListener('change', sync)
      stop?.()
    }
  }, [])
  return canvas
}
