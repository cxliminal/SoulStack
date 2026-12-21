import { useLayoutEffect, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import { animate, motion, useMotionValue, useReducedMotion } from 'motion/react'

const settle = { type: 'spring', stiffness: 326, damping: 33, mass: 0.93 }
const gutter = 14

// Only the current grid participates in layout and keyboard navigation.
// The adjacent page exists just while following a finger or settling.
export function DatePager({ value, unit, onChange, className = '', children }) {
  const track = useRef(null)
  const gesture = useRef(null)
  const suppressClick = useRef(false)
  const [neighbor, setNeighbor] = useState(null)
  const still = useReducedMotion()
  const x = useMotionValue(0)
  const height = useMotionValue('auto')
  const date = DateTime.fromISO(value, { zone: 'Asia/Shanghai' })
  const period = date.startOf(unit).toISODate()
  const last = useRef({ value, unit, period })

  // On a phone a four-row February should ease into a six-row March.
  // Desktop's compact week instead uses the height reserved by its parent.
  useLayoutEffect(() => {
    const node = track.current
    const measure = () => {
      const h = node.offsetHeight
      if (!h || h === height.get()) return
      if (still || height.get() === 'auto') height.jump(h)
      else animate(height, h, settle)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => {
      observer.disconnect()
      height.stop()
    }
  }, [height, still])

  function rest() {
    animate(x, 0, { ...settle, onComplete: () => setNeighbor(null) })
  }

  // Rebase the rail on the new live grid before paint. Swiping, pressing
  // the arrows, and crossing a boundary with the keyboard share this path.
  useLayoutEffect(() => {
    const old = last.current
    last.current = { value, unit, period }
    if (still || unit !== old.unit) {
      gesture.current = null
      x.jump(0)
      setNeighbor(null)
    } else if (old.period !== period) {
      const side = old.period < period ? 1 : -1
      const distance = track.current.offsetWidth + gutter
      const carried = gesture.current?.commit ? x.get() : 0
      gesture.current = null
      setNeighbor({ value: old.value, side: -side })
      x.jump(side * distance + carried)
      rest()
    }
  }, [value, unit, period, still, x])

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
      x.stop()
    }
    const side = dx > 0 ? -1 : 1
    if (side !== g.side) {
      g.side = side
      g.next = date.plus({ [unit]: side }).toISODate()
      if (!still) setNeighbor({ value: g.next, side })
    }
    g.distance = Math.min(Math.abs(dx), g.width)
    if (!still) x.set(-side * g.distance)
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
    if (g.width && !still) rest()
  }

  function keys(event) {
    const cell = event.target
    if (!cell.dataset.date || event.altKey || event.metaKey || event.ctrlKey) return
    if ((event.key === 'Enter' || event.key === ' ') && cell.getAttribute('role') === 'button') {
      event.preventDefault()
      cell.click()
      return
    }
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
    onChange(next)
    requestAnimationFrame(() => track.current?.querySelector('[data-date="' + next + '"]')?.focus())
  }

  return (
    <motion.div
      className={'date-window ' + className}
      data-turning={neighbor ? '' : undefined}
      style={{ '--date-height': height, '--date-gap': gutter + 'px' }}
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
      <motion.div ref={track} className="date-track" style={{ x }}>
        {children(value, false)}
        {neighbor && (
          <div className="date-preview" inert aria-hidden="true" data-side={neighbor.side}>
            {children(neighbor.value, true)}
          </div>
        )}
      </motion.div>
    </motion.div>
  )
}
