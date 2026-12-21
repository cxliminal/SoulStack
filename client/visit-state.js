import { useLayoutEffect, useRef, useState } from 'react'

// One in-memory entry per history visit. A new visit via the dock should
// still open the default view, even when the previous visit was filtered.
export function useVisitState(memory, key, initial) {
  const [value, set] = useState(() => memory?.[key] ?? initial)
  useLayoutEffect(() => {
    if (memory) memory[key] = value
  }, [memory, key, value])
  return [value, set]
}

export function useVisitScroll(memory) {
  useLayoutEffect(() => {
    if (!memory) return
    if (memory.offset) window.scrollTo({ top: memory.offset, behavior: 'instant' })
    const save = () => {
      memory.offset = window.scrollY
    }
    window.addEventListener('scroll', save, { passive: true })
    return () => window.removeEventListener('scroll', save)
  }, [memory])
}

// Remember both axes of the active view, including independent columns.
// Capture on departure, without storing a DOM reference or handling every
// scroll event. New visits have fresh memory, as do new filter results.
export function useVisitPanes(memory, view, filters) {
  const frame = useRef(null)
  useLayoutEffect(() => {
    if (!memory) return
    const root = frame.current
    const panes = () => [root, ...root.querySelectorAll('[data-scroll-pane]')]
    const offsets = (memory.panes ??= new Map())
    const previous = offsets.get(view)
    if (previous) {
      for (const node of panes()) {
        const position = previous.positions.get(node.dataset.scrollPane)
        if (filters === previous.filters && position) {
          node.scrollTo({ ...position, behavior: 'instant' })
        } else if (filters !== previous.filters) {
          node.scrollTop = 0
        }
      }
    }
    return () => {
      const positions = new Map()
      for (const node of panes()) {
        positions.set(node.dataset.scrollPane, { top: node.scrollTop, left: node.scrollLeft })
      }
      offsets.set(view, { filters, positions })
    }
  }, [memory, view, filters])
  return frame
}
