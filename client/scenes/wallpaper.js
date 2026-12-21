import { useEffect, useRef } from 'react'

// The GL canvas is independent of React's render cycle. Freeze its last
// frame when paused. Build a new one only on a theme change or resize.
function start(canvas, initialSettings) {
  const root = document.documentElement
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const opaque = matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)')
  const events = new AbortController()
  const on = (node, event, fn) => node.addEventListener(event, fn, { signal: events.signal })
  let current,
    renderer,
    api,
    frame,
    then = 0,
    seconds = 4,
    version = 0,
    prepared,
    pending,
    failed = false,
    dirty = true
  let quality = 1,
    slow = 0,
    slowUntil = 0
  const enabled = () => current.motion !== 'still' && !motion.matches && !opaque.matches
  function refresh() {
    cancelAnimationFrame(frame)
    const playing = enabled()
    const visible = !document.hidden && !opaque.matches
    root.dataset.background = !playing ? 'still' : failed ? 'drift' : prepared ? 'live' : 'loading'
    then = 0
    if (visible && playing && !prepared && !failed) load()
    else if (!visible || !prepared || !renderer) return
    else if (playing || dirty) frame = requestAnimationFrame(draw)
  }
  function draw(now) {
    if (!renderer || !prepared || document.hidden) return
    const interval = now < slowUntil ? 67 : current.motion === 'gentle' ? 41 : 32
    if (enabled()) frame = requestAnimationFrame(draw)
    const delta = now - then
    if (then && delta < interval - 1 && !dirty) return
    if (then) {
      seconds += Math.min(90, delta) * 0.001 * (current.motion === 'gentle' ? 0.52 : 1)
      if (delta > interval * 1.65) slow++
      else slow = Math.max(slow - 1, 0)
      if (slow > 9 && quality > 0.61) {
        quality *= 0.84
        dirty = true
        slow = 0
      }
    }
    then = now
    if (dirty) {
      const w = innerWidth,
        h = innerHeight
      const limit = matchMedia('(pointer:coarse)').matches ? 1000000 : 1850000
      const dpr = Math.min(devicePixelRatio, Math.sqrt(limit / (w * h))) * quality
      renderer.resize(Math.max(2, w * dpr), Math.max(2, h * dpr))
      dirty = false
    }
    renderer.frame(seconds)
    if (canvas.dataset.scene !== prepared) canvas.dataset.scene = prepared
  }

  async function load() {
    const id = current.scene
    if (pending === id) return
    pending = id
    const key = ++version
    try {
      api ||= await import('./stage')
      if (key !== version) return
      renderer ||= api.createStage(canvas)
      if (!renderer) throw Error('WebGL2 unavailable')
      const image = await api.sceneImage(id)
      if (key !== version) return
      renderer.mount(id, image)
      pending = null
      prepared = id
      seconds = 4
      quality = 1
      dirty = true
      slow = 0
      failed = false
      refresh()
    } catch {
      if (key !== version) return
      pending = null
      prepared = null
      failed = true
      delete canvas.dataset.scene
      refresh()
    }
  }
  function update(settings) {
    if (settings.scene !== current?.scene) {
      version++
      cancelAnimationFrame(frame)
      pending = null
      prepared = null
      delete canvas.dataset.scene
      failed = false
      current = settings
      if (!document.hidden && !opaque.matches && (enabled() || renderer)) load()
      else root.dataset.background = 'still'
      return
    }
    current = settings
    refresh()
  }
  on(window, 'resize', () => {
    dirty = true
    refresh()
  })
  on(document, 'visibilitychange', () => update(current))
  on(motion, 'change', () => update(current))
  on(opaque, 'change', () => update(current))
  on(canvas, 'webglcontextlost', (e) => {
    e.preventDefault()
    version++
    failed = true
    renderer = null
    pending = null
    prepared = null
    delete canvas.dataset.scene
    refresh()
  })
  on(canvas, 'webglcontextrestored', () => {
    failed = false
    refresh()
  })
  // Leave more of the frame budget for scrolling, navigation and dragging.
  const interact = () => {
    slowUntil = performance.now() + 430
  }
  for (const name of ['scroll', 'pointerdown', 'keydown', 'wheel'])
    document.addEventListener(name, interact, { passive: true, capture: true, signal: events.signal })
  update(initialSettings)
  return {
    update,
    destroy() {
      version++
      events.abort()
      cancelAnimationFrame(frame)
      renderer?.dispose()
      delete root.dataset.background
    },
  }
}

export function useWallpaper(scene, motion) {
  const canvas = useRef(null)
  const pipeline = useRef(null)
  useEffect(() => {
    pipeline.current = start(canvas.current, { scene, motion })
    return () => pipeline.current.destroy()
  }, [])
  useEffect(() => {
    pipeline.current.update({ scene, motion })
  }, [scene, motion])
  return canvas
}
