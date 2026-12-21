import { useEffect } from 'react'

// iOS shrinks the visual viewport, while Chromium can also resize the
// layout viewport. Reserve only the part still obscured by the keyboard.
export function useKeyboardInset() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const root = document.documentElement
    const softKeyboard = matchMedia('(max-width:860px), (pointer:coarse)')
    const events = new AbortController()
    const options = { passive: true, signal: events.signal }
    let frame,
      baseline = viewport.height,
      layoutWidth = innerWidth
    function update() {
      frame = 0
      // A keyboard can make a tall tablet viewport wider than it is high.
      // Only rebase on an actual change of layout width, such as rotation.
      if (Math.abs(layoutWidth - innerWidth) > 40) {
        layoutWidth = innerWidth
        baseline = Math.max(innerHeight, viewport.height)
      }
      const field = document.activeElement
      const typing = field?.matches(
        'textarea,input:not([type="button"],[type="checkbox"],[type="radio"],[type="range"],[type="file"],[type="submit"]),[contenteditable="true"]',
      )
      if (!typing || !softKeyboard.matches) baseline = Math.max(innerHeight, viewport.height)
      const inset = Math.round(Math.max(0, innerHeight - viewport.height - viewport.offsetTop))
      const open =
        typing &&
        softKeyboard.matches &&
        Math.abs(viewport.scale - 1) < 0.02 &&
        Math.max(baseline, innerHeight) - viewport.height > 100
      if (!open) {
        root.removeAttribute('data-keyboard')
        root.style.removeProperty('--keyboard-inset')
        return
      }
      root.setAttribute('data-keyboard', '')
      root.style.setProperty('--keyboard-inset', inset + 'px')
    }
    function schedule() {
      frame ||= requestAnimationFrame(update)
    }
    document.addEventListener('focusin', schedule, options)
    document.addEventListener('focusout', schedule, options)
    viewport.addEventListener('resize', schedule, options)
    viewport.addEventListener('scroll', schedule, options)
    window.addEventListener('resize', schedule, options)
    update()
    return () => {
      cancelAnimationFrame(frame)
      events.abort()
      root.removeAttribute('data-keyboard')
      root.style.removeProperty('--keyboard-inset')
    }
  }, [])
}
