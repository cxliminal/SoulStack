import { useLayoutEffect, useRef } from 'react'

// Both transcript renderers follow the latest turn until the reader scrolls
// away. Resizing the window or growing a draft can also move the bottom.
export function useTranscriptScroll(threadId, count, status, version) {
  const transcript = useRef(null)
  const following = useRef(true)

  useLayoutEffect(() => {
    const pane = transcript.current
    if (!pane || !threadId || !count) return
    following.current = true
    let width, height, contentHeight
    function resize() {
      width = pane.clientWidth
      height = pane.clientHeight
      contentHeight = pane.scrollHeight
      if (following.current) pane.scrollTop = contentHeight
    }
    function scroll() {
      // A resize can itself emit a scroll event before ResizeObserver runs.
      if (width !== pane.clientWidth || height !== pane.clientHeight || contentHeight !== pane.scrollHeight) {
        resize()
        return
      }
      following.current = contentHeight - height - pane.scrollTop < 48
    }
    const observer = new ResizeObserver(resize)
    observer.observe(pane)
    const last = pane.querySelector('.turn:last-of-type')
    if (last) observer.observe(last)
    pane.addEventListener('scroll', scroll, { passive: true })
    resize()
    return () => {
      observer.disconnect()
      pane.removeEventListener('scroll', scroll)
    }
  }, [threadId, count])

  useLayoutEffect(() => {
    const pane = transcript.current
    if (pane && threadId && following.current) pane.scrollTop = pane.scrollHeight
  }, [threadId, status, version])

  return { transcript, following }
}
