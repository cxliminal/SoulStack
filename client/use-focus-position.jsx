import { useLayoutEffect, useRef, useState } from 'react'
import {
  clampPoint,
  defaultDock,
  dockPoint,
  focusBounds,
  nearestDock,
  validDock,
} from '../shared/focus-position.mjs'

const key = 'soulstack.focus.dock.v1'
function readDock() {
  try {
    const saved = JSON.parse(localStorage.getItem(key))
    if (validDock(saved)) return saved
  } catch {
    /* Storage can be disabled. */
  }
  return defaultDock
}

// Keep the edge preference intact when a narrow page needs the bottom
// of the viewport for the composer, task entry or mobile navigation.
const bottomControls = '.workbar .dock, main .composer, .page-today .quick'
function avoidControls(point, timer) {
  const { offsetHeight: height, offsetWidth: width } = timer
  let top = point.top
  const controls = Array.from(document.querySelectorAll(bottomControls), (el) => el.getBoundingClientRect())
  for (const box of controls.sort((a, b) => b.top - a.top)) {
    if (box.top < innerHeight * 0.4 || box.left >= point.left + width || box.right <= point.left) continue
    if (box.bottom > top && box.top < top + height + 8 && box.top >= height + 20) top = box.top - height - 8
  }
  return { ...point, top }
}

export function useFocusPosition(route) {
  const ref = useRef(null)
  const gesture = useRef(null)
  const [dock, setDock] = useState(readDock)
  const [dragging, setDragging] = useState(false)
  const bounds = () =>
    focusBounds(window.innerWidth, window.innerHeight, ref.current.offsetWidth, ref.current.offsetHeight)
  function place({ left, top }) {
    ref.current.style.left = Math.round(left) + 'px'
    ref.current.style.top = Math.round(top) + 'px'
  }
  const commit = (next) => {
    setDock(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {}
  }
  const reset = () => commit({ ...defaultDock })
  useLayoutEffect(() => {
    const reflow = () => {
      if (!ref.current || gesture.current) return
      place(avoidControls(dockPoint(dock, bounds()), ref.current))
    }
    reflow()
    const observer = new ResizeObserver(reflow)
    observer.observe(ref.current)
    document.querySelectorAll(bottomControls).forEach((el) => observer.observe(el))
    window.addEventListener('resize', reflow)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', reflow)
    }
  }, [dock, route])

  function down(event) {
    if (!event.isPrimary || event.button !== 0 || gesture.current) return
    const box = ref.current.getBoundingClientRect()
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = {
      pointer: event.pointerId,
      x: event.clientX - box.left,
      y: event.clientY - box.top,
      box,
    }
    setDragging(true)
  }
  function move(event) {
    const drag = gesture.current
    if (drag?.pointer !== event.pointerId) return
    place(clampPoint(event.clientX - drag.x, event.clientY - drag.y, bounds()))
  }
  function end(event) {
    const drag = gesture.current
    if (drag?.pointer !== event.pointerId) return
    gesture.current = null
    setDragging(false)
    const b = bounds()
    const point = clampPoint(event.clientX - drag.x, event.clientY - drag.y, b)
    if (event.type !== 'pointerup' || Math.hypot(point.left - drag.box.left, point.top - drag.box.top) < 3) {
      place(avoidControls(dockPoint(dock, b), ref.current))
      return
    }
    const next = nearestDock(point, b)
    const target = avoidControls(dockPoint(next, b), ref.current)
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      ref.current.animate(
        [
          { transform: `translate(${point.left - target.left}px, ${point.top - target.top}px)` },
          { transform: 'translate(0,0)' },
        ],
        { duration: 180, easing: 'ease-out' },
      )
    }
    commit(next)
  }
  function keyDown(event) {
    if (event.ctrlKey || event.metaKey || event.altKey || gesture.current) return
    const side = { ArrowRight: 'right', ArrowLeft: 'left', ArrowDown: 'bottom', ArrowUp: 'top' }[event.key]
    if (!side && event.key !== 'Home') return
    event.preventDefault()
    event.stopPropagation()
    if (side) commit(nearestDock(ref.current.getBoundingClientRect(), bounds(), side))
    else reset()
  }
  return {
    ref,
    dragging,
    handleProps: {
      tabIndex: 0,
      role: 'group',
      title: '拖动贴边 · 双击回到右下角',
      'aria-label': '移动计时器，使用方向键贴边，Home 键回到右下角',
      onPointerDown: down,
      onPointerMove: move,
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
      onDoubleClick: reset,
      onKeyDown: keyDown,
    },
  }
}
