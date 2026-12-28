import { useEffect, useRef } from 'react'

// Keep the clock on the media element even on engines that do not expose
// spectrum data. Cross-origin streams must never be routed into Web Audio.
export function useStageSpectrum(mediaRef, open, mediaKey, trackId) {
  const tap = useRef(null)
  const analyser = useRef(null)
  useEffect(
    () => () => {
      tap.current?.context.close().catch(() => {})
      tap.current = null
    },
    [mediaKey],
  )

  useEffect(() => {
    const media = mediaRef.current
    if (!open || !media || mediaKey === 'remote' || !window.AudioContext) return
    let disposed = false
    let captured
    let node
    let source
    const streamOf = media.captureStream || media.mozCaptureStream
    const context = tap.current?.context || createContext()
    if (!context) return
    function createContext() {
      try {
        return new AudioContext()
      } catch {
        return null
      }
    }
    function attach() {
      if (disposed || context.state !== 'running' || node) return
      try {
        if (streamOf) {
          // Capture a copy. The original media element stays directly audible.
          captured = streamOf.call(media)
          const audio = captured.getAudioTracks()
          if (!audio.length) {
            captured.getTracks().forEach((track) => track.stop())
            return
          }
          source = context.createMediaStreamSource(new MediaStream(audio))
        } else {
          // WebKit can attach only once. Keep its output connected across
          // openings, and disconnect just the analyser when the stage closes.
          if (!tap.current) {
            const input = context.createMediaElementSource(media)
            input.connect(context.destination)
            tap.current = { context, input }
          }
          source = tap.current.input
        }
        node = context.createAnalyser()
        node.fftSize = 2048
        node.smoothingTimeConstant = 0.6
        source.connect(node)
        analyser.current = node
      } catch {
        // Playback and lyric timing are independent of optional analysis.
      }
    }
    function resume() {
      if (context.state === 'running') attach()
      else
        context
          .resume()
          .then(attach)
          .catch(() => {})
    }
    media.addEventListener('playing', resume)
    media.addEventListener('canplay', resume)
    document.addEventListener('pointerdown', resume, true)
    if (media.readyState >= 2) resume()
    return () => {
      disposed = true
      media.removeEventListener('playing', resume)
      media.removeEventListener('canplay', resume)
      document.removeEventListener('pointerdown', resume, true)
      captured?.getTracks().forEach((track) => track.stop())
      if (node) {
        try {
          source.disconnect(node)
        } catch {}
        node.disconnect()
      }
      analyser.current = null
      if (context !== tap.current?.context && context.state !== 'closed') context.close().catch(() => {})
    }
  }, [open, mediaKey, trackId, mediaRef])
  return analyser
}
