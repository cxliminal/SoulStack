import { useLayoutEffect, useRef } from 'react'

const clamp = (x, min, max) => Math.max(min, Math.min(max, x))

// Keep the DOM near the trigger when callers need form context. The browser's
// top layer still escapes clipped panes and nested backdrop filters.
export function useAnchoredPopover({
  open = true,
  anchor,
  popup,
  dismiss,
  initialFocus = 'button',
  sheet = false,
  suggestions = false,
}) {
  const close = useRef(dismiss)
  close.current = dismiss
  useLayoutEffect(() => {
    const node = popup.current
    const target = anchor.current
    if (!open || !node || !target) return
    const viewport = window.visualViewport
    const gap = 10
    const events = new AbortController()
    const options = { signal: events.signal, passive: true }
    function position() {
      const r = target.getBoundingClientRect()
      const w = viewport?.width || innerWidth,
        h = viewport?.height || innerHeight
      const dy = viewport?.offsetTop || 0,
        dx = viewport?.offsetLeft || 0
      const above = r.top - dy - gap * 2
      const below = h + dy - r.bottom - gap * 2
      if (suggestions) {
        // A listbox belongs to the text input. Keep the caret in view and
        // leave focus there, even when a mobile keyboard shrinks the viewport.
        node.style.width = Math.min(r.width, w - gap * 2) + 'px'
        node.style.maxHeight = Math.max(48, Math.min(330, Math.max(above, below))) + 'px'
      } else node.style.maxHeight = Math.max(80, h - gap * 2) + 'px'
      const { offsetWidth: pw, offsetHeight: ph } = node
      let x = r.left,
        y = r.bottom + gap
      if (suggestions) {
        if (above >= ph || above >= below) y = r.top - ph - gap
      } else if (sheet && w <= 600) {
        x = dx + (w - pw) / 2
        y = dy + h - ph - 14
      } else if (y + ph > h + dy - gap) {
        if (r.top - ph - 2 * gap >= dy) y = r.top - ph - gap
        else {
          if (r.right + pw + 2 * gap < w + dx) x = r.right + gap
          else if (r.left - pw - 2 * gap > dx) x = r.left - pw - gap
          y = r.top + r.height / 2 - ph / 2
        }
      }
      const left = clamp(x, dx + gap, dx + w - pw - gap)
      node.style.left = left + 'px'
      node.style.top = clamp(y, dy + gap, dy + h - ph - gap) + 'px'
      node.style.setProperty(
        '--picker-origin',
        clamp(r.left + r.width / 2 - left, 0, pw) + 'px ' + (y > r.top ? '0%' : '100%'),
      )
    }
    const key = (e) => {
      if (e.isComposing || e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close.current()
    }
    const followAnchor = (e) => {
      if (e.target === document || e.target.contains?.(target)) position()
    }
    node.addEventListener(
      'toggle',
      (e) => {
        if (e.newState === 'closed') close.current(false)
      },
      options,
    )
    window.addEventListener('keydown', key, { capture: true, signal: events.signal })
    window.addEventListener('resize', position, options)
    window.addEventListener('scroll', followAnchor, { ...options, capture: true })
    viewport?.addEventListener('resize', position, options)
    viewport?.addEventListener('scroll', position, options)
    if (node.showPopover) node.showPopover()
    // Manual popovers need the same outside-press behavior as the fallback
    // path. Keeping this listener for manual mode also prevents a browser's
    // auto-popover light-dismiss from racing a React option click.
    if (!node.showPopover || node.getAttribute('popover') === 'manual') {
      document.addEventListener(
        'pointerdown',
        (event) => {
          if (!node.contains(event.target) && !target.contains(event.target)) close.current(false)
        },
        options,
      )
    }
    position()
    const resize = new ResizeObserver(position)
    resize.observe(node)
    resize.observe(target)
    if (!suggestions) {
      const focus = node.querySelector(initialFocus) || node.querySelector('button:enabled')
      focus?.focus({ preventScroll: true })
    }
    return () => {
      events.abort()
      resize.disconnect()
      if (node.hidePopover && node.matches(':popover-open')) node.hidePopover()
    }
  }, [open, anchor, popup, initialFocus, sheet, suggestions])
}
