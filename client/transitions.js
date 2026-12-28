import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

// The OS preference can change while the desktop window is still open.
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
function listen(update) {
  reduced.addEventListener('change', update)
  return () => reduced.removeEventListener('change', update)
}
export const reduceMotion = () => reduced.matches
export const useReducedMotion = () => useSyncExternalStore(listen, reduceMotion)

// Move the surface, never its hit target. Only transforms change while it
// settles, even when crossing between controls of very different widths.
export function slideFrom(node, from) {
  if (!from?.width || !from.height || reduced.matches) return
  const to = node.getBoundingClientRect()
  if (!to.width || !to.height) return
  const x = from.left - to.left
  const y = from.top - to.top
  if (!x && !y && to.width === from.width && to.height === from.height) return
  return node.animate(
    [
      {
        transformOrigin: '0 0',
        transform:
          'translate(' +
          x +
          'px,' +
          y +
          'px) scale(' +
          from.width / to.width +
          ',' +
          from.height / to.height +
          ')',
      },
      { transformOrigin: '0 0', transform: 'none' },
    ],
    { duration: 360, easing: 'cubic-bezier(.2, .9, .25, 1.06)' },
  )
}

// Attach the ref only to the outgoing element. Retain it until its CSS
// animation finishes or is cancelled. Without animation it leaves before paint.
export function useOutgoing(value) {
  const [previous, setPrevious] = useState(value)
  const ref = useRef(null)
  useLayoutEffect(() => {
    if (previous === value) return
    const animations = ref.current?.getAnimations()
    if (!animations?.length) {
      setPrevious(value)
      return
    }
    let active = true
    Promise.allSettled(animations.map((a) => a.finished)).then(() => {
      if (active) setPrevious(value)
    })
    return () => {
      active = false
    }
  }, [value, previous])
  return [previous === value ? null : previous, ref]
}
