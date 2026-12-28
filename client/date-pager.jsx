import { useLayoutEffect, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import { useReducedMotion } from './transitions'

const settle = { duration: 340, easing: 'cubic-bezier(.19, .8, .25, 1)' }
const gutter = 14

// Only the current grid participates in layout and keyboard navigation.
// The adjacent page exists just while following a finger or settling.
export function DatePager({ value, unit, onChange, className = '', children }) {
  const track = useRef(null)
  const gesture = useRef(null)
  const keyboardTarget = useRef(null)
  const suppressClick = useRef(false)
  const [neighbor, setNeighbor] = useState(null)
  const still = useReducedMotion()
  const settling = useRef(null)
  const date = DateTime.fromISO(value, { zone: 'Asia/Shanghai' })
  const period = date.startOf(unit).toISODate()
  const last = useRef({ value, unit, period })

  function focusDay(iso) {
    track.current.querySelector('[data-date="' + iso + '"]')?.focus({ preventScroll: true })
  }

  // On a phone a four-row February should ease into a six-row March.
  // Desktop's compact week instead uses the height reserved by its parent.
  useLayoutEffect(() => {
    const node = track.current
    const frame = node.parentElement
    const measure = () => {
      const h = node.offsetHeight
      if (h) frame.style.setProperty('--date-height', h)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => {
      observer.disconnect()
      settling.current?.cancel()
    }
  }, [])

  function rest(offset) {
    const node = track.current
    settling.current?.cancel()
    node.style.transform = ''
    const next = node.animate(
      [{ transform: 'translateX(' + offset + 'px)' }, { transform: 'none' }],
      settle,
    )
    settling.current = next
    next.onfinish = () => {
      if (settling.current === next) setNeighbor(null)
    }
  }

  // Rebase the rail on the new live grid before paint. Swiping, pressing
  // the arrows, and crossing a boundary with the keyboard share this path.
  useLayoutEffect(() => {
    const old = last.current
    last.current = { value, unit, period }
    // Adjacent months may share a DOM button for the old date. Transfer
    // focus in this commit so a second arrow key starts on the new day.
    if (keyboardTarget.current === value) focusDay(value)
    keyboardTarget.current = null
    if (still || unit !== old.unit) {
      gesture.current = null
      settling.current?.cancel()
      track.current.style.transform = ''
      setNeighbor(null)
    } else if (old.period !== period) {
      const side = old.period < period ? 1 : -1
      const distance = track.current.offsetWidth + gutter
      const carried = gesture.current?.commit ? -side * gesture.current.distance : 0
      gesture.current = null
      setNeighbor({ value: old.value, side: -side })
      rest(side * distance + carried)
    }
  }, [value, unit, period, still])

  function start(e) {
    if (!e.isPrimary || e.button !== 0 || e.target.closest('[draggable="true"]')) return
    suppressClick.current = false
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: e.timeStamp }
  }

  function move(e) {
    const g = gesture.current
    if (g?.id !== e.pointerId) return
    const dx = e.clientX - g.x
    const dy = e.clientY - g.y
    if (!g.width) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return
      if (Math.abs(dy) > Math.abs(dx)) {
        gesture.current = null
        return
      }
      e.currentTarget.setPointerCapture(e.pointerId)
      g.width = track.current.offsetWidth + gutter
      suppressClick.current = true
      settling.current?.cancel()
    }
    const side = dx > 0 ? -1 : 1
    if (side !== g.side) {
      g.side = side
      g.next = date.plus({ [unit]: side }).toISODate()
      if (!still) setNeighbor({ value: g.next, side })
    }
    g.distance = Math.min(Math.abs(dx), g.width)
    if (!still) track.current.style.transform = 'translateX(' + -side * g.distance + 'px)'
  }

  function end(e) {
    const g = gesture.current
    if (g?.id !== e.pointerId || g.commit) return
    if (g.width && e.type === 'pointerup') {
      const flick = g.distance > 30 && g.distance / Math.max(1, e.timeStamp - g.start) > 0.48
      if (flick || g.distance >= Math.min(85, g.width * 0.2)) {
        g.commit = true
        onChange(g.next)
        return
      }
    }
    gesture.current = null
    if (g.width && !still) rest(-g.side * g.distance)
  }

  function keys(event) {
    const cell = event.target
    if (!cell.dataset.date || event.altKey || event.metaKey || event.ctrlKey) return
    const day = DateTime.fromISO(cell.dataset.date, { zone: 'Asia/Shanghai' })
    const delta = {
      ArrowLeft: { days: -1 },
      ArrowRight: { days: 1 },
      ArrowDown: { days: 7 },
      ArrowUp: { days: -7 },
      PageDown: { [unit]: 1 },
      PageUp: { [unit]: -1 },
      Home: { days: 1 - day.weekday },
      End: { days: 7 - day.weekday },
    }[event.key]
    if (!delta) return
    event.preventDefault()
    const next = day.plus(delta).toISODate()
    if (next === value) return focusDay(next)
    keyboardTarget.current = next
    onChange(next)
  }

  return (
    <div
      className={'date-window ' + className}
      data-turning={neighbor ? '' : undefined}
      style={{ '--date-gap': gutter + 'px' }}
      onPointerDown={start}
      onKeyDown={keys}
      onPointerMove={move}
      onPointerCancel={end}
      onPointerUp={end}
      onPointerLeave={(e) => {
        if (!gesture.current?.width) end(e)
      }}
      onLostPointerCapture={(e) => {
        if (e.target === e.currentTarget) end(e)
      }}
      onClickCapture={(e) => {
        if (suppressClick.current && e.detail) {
          e.preventDefault()
          e.stopPropagation()
        }
      }}
    >
      <div ref={track} className="date-track">
        {children(value, false)}
        {neighbor && (
          <div className="date-preview" inert aria-hidden="true" data-side={neighbor.side}>
            {children(neighbor.value, true)}
          </div>
        )}
      </div>
    </div>
  )
}
