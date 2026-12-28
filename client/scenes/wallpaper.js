import { useEffect, useRef } from 'react'
import { posters } from './posters'

// The background canvas is independent of React's render cycle. Freeze its last
// frame when paused. Build a new one only on a theme change or resize.
function start(canvas, initialSettings) {
  const illustrated = posters[initialSettings.scene].pet
  const root = document.documentElement
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const opaque = matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)')
  const events = new AbortController()
  const on = (node, event, fn, capture = false) =>
    node.addEventListener(event, fn, { signal: events.signal, capture })
  let current,
    renderer,
    api,
    frame,
    then = 0,
    seconds = 4,
    frameCount = 0,
    version = 0,
    prepared,
    pending,
    playing = false,
    failed = false,
    dirty = true
  let quality = 1,
    slow = 0,
    stable = 0,
    slowUntil = 0
  const enabled = () => current.motion !== 'still' && !motion.matches && !opaque.matches
  function refresh() {
    cancelAnimationFrame(frame)
    // Apply media changes to the frame loop and the UI together. Polling
    // MediaQueryList.matches in draw can stop the loop before change fires.
    playing = enabled()
    const visible = !document.hidden && !opaque.matches
    root.dataset.background = !playing ? 'still' : failed ? 'drift' : prepared ? 'live' : 'loading'
    then = 0
    if (visible && (playing || illustrated) && !prepared && !failed) load()
    else if (!visible || !prepared || !renderer) return
    else if (playing || dirty) frame = requestAnimationFrame(draw)
  }
  function draw(now) {
    if (!renderer || !prepared || document.hidden) return
    // Keep the swimming cadence through clicks and keystrokes. WebKit can
    // report a 15 ms tick followed by an 18 ms tick on a 60 Hz display.
    // Follow every refresh in live mode and allow for jitter in gentle mode.
    const pond = current.scene === 'lake'
    const interval = !pond && now < slowUntil ? 67 : current.motion === 'gentle' ? 33.4 : 16.7
    const everyRefresh = pond && current.motion === 'live'
    if (playing) frame = requestAnimationFrame(draw)
    const delta = then ? Math.min(90, Math.max(0, now - then)) : 0
    if (then && !everyRefresh && delta < interval - (pond ? 3.4 : 1) && !dirty) return
    if (then) {
      // Scene periods are independent. A shared modulo used to teleport
      // every subject when a window stayed open for ten minutes.
      seconds += delta * 0.001 * (current.motion === 'gentle' ? 0.52 : 1)
      frameCount++
      if (delta > interval * 1.65) slow++
      else slow = Math.max(slow - 1, 0)
      if (slow > 6 && quality > 0.61) {
        quality *= 0.84
        dirty = true
        slow = 0
        stable = 0
      } else if (slow === 0) {
        stable++
        if (stable > 150 && frameCount % 180 === 0 && quality < 1) {
          quality = Math.min(1, quality * 1.06)
          dirty = true
          stable = 0
        }
      } else {
        stable = 0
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
    renderer.frame(illustrated && !playing ? 0 : seconds, current.preview)
    if (canvas.dataset.scene !== prepared) canvas.dataset.scene = prepared
    if (canvas.dataset.source !== current.source) canvas.dataset.source = current.source
  }

  async function load() {
    const id = current.scene
    if (pending === id) return
    pending = id
    const key = ++version
    try {
      api ||= await (illustrated ? import('./pets/stage') : import('./stage'))
      if (key !== version) return
      renderer ||= api.createStage(canvas)
      if (!renderer) throw Error('Wallpaper renderer unavailable')
      const image = await api.sceneImage(id)
      if (key !== version) return
      renderer.mount(id, image)
      pending = null
      prepared = id
      seconds = illustrated ? 0 : 4
      frameCount = 0
      quality = 1
      dirty = true
      slow = 0
      stable = 0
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
    if (settings.scene !== current?.scene || settings.source !== current?.source) {
      version++
      cancelAnimationFrame(frame)
      pending = null
      prepared = null
      delete canvas.dataset.scene
      failed = false
      current = settings
      if (!document.hidden && !opaque.matches && (enabled() || renderer || illustrated)) load()
      else root.dataset.background = 'still'
      return
    }
    if (illustrated && (settings.preview !== current.preview || !enabled())) dirty = true
    current = settings
    refresh()
  }
  // A still pet still needs to follow the available space by the clock.
  if (illustrated) {
    const reposition = () => {
      if (current && !enabled() && !current.preview) {
        dirty = true
        refresh()
      }
    }
    const observer = new ResizeObserver(reposition)
    const watchClock = () => {
      observer.disconnect()
      const clock = document.querySelector('.day-clock')
      if (clock) {
        observer.observe(clock)
        if (clock.closest('.overview')) observer.observe(clock.closest('.overview'))
      }
      reposition()
    }
    const pages = new MutationObserver(watchClock)
    pages.observe(canvas.parentNode, { childList: true })
    events.signal.addEventListener('abort', () => {
      pages.disconnect()
      observer.disconnect()
    })
    on(document, 'scroll', reposition, true)
    watchClock()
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

export function useWallpaper(scene, motion, preview, source) {
  const illustrated = posters[scene].pet
  const canvas = useRef(null)
  const pipeline = useRef(null)
  useEffect(() => {
    pipeline.current = start(canvas.current, { scene, motion, preview, source })
    return () => pipeline.current.destroy()
  }, [illustrated])
  useEffect(() => {
    pipeline.current.update({ scene, motion, preview, source })
  }, [scene, motion, preview, source])
  return canvas
}
