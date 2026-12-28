import React, { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { lyricFrame, lyricLeadMs } from './music-lyrics.mjs'
import { readTunings, saveTuning, stageAsset } from './music-stage-storage.mjs'
import { inMacApp } from './desktop.js'

// WKWebView accepts document previews and downloads from the local API.
// Other clients, including paired phones, load the public stage directly.
export const stageRoot = inMacApp ? '/api/music/stage' : '/folia-stage'

// The script-only frame has an opaque origin. Accept one private channel
// from that specific window, never session IDs, playback URLs or raw media.
export function StageFrame({
  song,
  cover,
  mediaRef,
  localFile,
  trackId,
  analysisRetry,
  analyser,
  options,
  editing,
  hidden,
  offset,
  onMessage,
}) {
  const frame = useRef(null)
  const version = useRef(0)
  const [port, setPort] = useState(null)
  const [needs, setNeeds] = useState(null)
  const receive = useEffectEvent((message) => {
    if (message?.sequence != null && message.sequence !== version.current) return
    if (message?.type === 'analysis-needs') return setNeeds(message)
    onMessage(message)
  })

  useLayoutEffect(() => {
    let channel
    const timeout = window.setTimeout(() => receive({ type: 'error' }), 12000)
    function ready(event) {
      if (
        channel ||
        event.origin !== 'null' ||
        event.source !== frame.current?.contentWindow ||
        event.data !== 'folia-stage:ready' ||
        event.ports.length !== 1
      )
        return
      clearTimeout(timeout)
      channel = event.ports[0]
      channel.onmessage = async ({ data }) => {
        if (data?.type === 'image') {
          const reply = { type: 'imageResult', id: data.id }
          try {
            const value = await stageAsset(data)
            channel.postMessage({ ...reply, ok: true, value })
          } catch {
            channel.postMessage({ ...reply, ok: false })
          }
          return
        }
        if (data?.type === 'tuning' && data.key !== 'partitaTuning') return saveTuning(data.key, data.value)
        receive(data)
      }
      channel.postMessage({ type: 'preferences', tunings: readTunings() })
      setPort(channel)
    }
    window.addEventListener('message', ready)
    return () => {
      clearTimeout(timeout)
      window.removeEventListener('message', ready)
      channel?.close()
    }
  }, [])

  useEffect(() => {
    port?.postMessage({
      type: 'options',
      ...options,
      editing,
      smartBeat: localFile ? options.smartBeat : 'off',
    })
  }, [port, options, editing, localFile])
  useEffect(() => {
    port?.postMessage({ type: 'chrome', hidden })
  }, [port, hidden])

  const lead = lyricLeadMs(options.lyricLeadMs)
  const sample = useEffectEvent((blocked, interval, previous) =>
    lyricFrame(mediaRef.current, offset, document.hidden || blocked, interval, previous, lead),
  )
  useEffect(() => {
    if (!port) return
    port.postMessage({
      type: 'song',
      sequence: ++version.current,
      song,
      ...sample(),
    })
  }, [port, song, mediaRef])

  useEffect(() => {
    if (!port || !localFile || !needs || needs.sequence !== version.current) return
    const { sequence, beats, stems } = needs
    const mode = options.smartBeat
    const status = (text, error = false) =>
      receive({ type: 'analysis-status', sequence, trackId, text, error })
    if (options.reduced || mode === 'off' || (!beats && !stems)) {
      status('当前样式和背景无需预分析。')
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    function deliver(result) {
      if (!signal.aborted && sequence === version.current)
        port.postMessage({ type: 'analysis', sequence, result })
    }
    status('正在读取本机缓存…')
    import('./music-stage-analysis.mjs')
      .then(({ localEvents }) =>
        localEvents({
          file: localFile,
          trackId,
          duration: song.duration,
          beats,
          stems,
          mode,
          signal,
          deliver,
          status: (...args) => {
            if (!signal.aborted) status(...args)
          },
        }),
      )
      .catch(() => {
        if (!signal.aborted) status('未能启动动感分析。', true)
      })
    return () => controller.abort()
  }, [port, needs, trackId, song, localFile, options.smartBeat, options.reduced, analysisRetry])

  useEffect(() => {
    if (!port || !cover || options.reduced) return
    const sequence = version.current
    const controller = new AbortController()
    // A protected cover URL can contain a short-lived source handle. Give the
    // sandbox an image only, and let the host's paired fetch handle access.
    async function sendCover() {
      const url = new URL(cover, document.baseURI)
      if (url.origin !== location.origin && url.origin !== 'https://is1-ssl.mzstatic.com') return
      const response = await fetch(url, { signal: controller.signal })
      const limit = 8 * 1024 * 1024
      if (!response.ok || Number(response.headers.get('Content-Length')) > limit) return
      const blob = await response.blob()
      if (
        !controller.signal.aborted &&
        blob.size <= limit &&
        /^image\/(jpeg|png|webp|avif|gif)$/.test(blob.type)
      )
        port.postMessage({ type: 'cover', sequence, blob })
    }
    sendCover().catch(() => {})
    return () => controller.abort()
  }, [port, song, cover, options.reduced])

  useEffect(() => {
    const media = mediaRef.current
    if (!port || !media || options.reduced) return
    let frameId
    let lastFrameTime
    let previous
    let blocked = false
    let bins
    function tick(timestamp) {
      cancelAnimationFrame(frameId)
      const interval = timestamp > lastFrameTime ? (timestamp - lastFrameTime) / 1000 : undefined
      lastFrameTime = timestamp
      previous = sample(blocked, interval, interval ? previous : undefined)
      const clock = { type: 'clock', sequence: version.current, ...previous }
      const node = analyser.current
      if (node && !clock.paused && node.context.state === 'running') {
        bins ??= new Uint8Array(node.frequencyBinCount)
        node.getByteFrequencyData(bins)
        clock.latency = (node.context.outputLatency || 0) + (node.context.baseLatency || 0)
        clock.spectrum = bins
        clock.hz = node.context.sampleRate / node.fftSize
      }
      port.postMessage(clock)
      if (!clock.paused) frameId = requestAnimationFrame(tick)
    }
    const sync = (event) => {
      if (['waiting', 'seeking', 'emptied'].includes(event.type)) blocked = true
      if (['playing', 'seeked', 'canplay', 'loadedmetadata'].includes(event.type)) blocked = false
      tick()
    }
    const events = [
      'pause',
      'ratechange',
      'playing',
      'waiting',
      'seeking',
      'seeked',
      'ended',
      'emptied',
      'canplay',
      'loadedmetadata',
    ]
    events.forEach((name) => media.addEventListener(name, sync))
    document.addEventListener('visibilitychange', sync)
    tick()
    return () => {
      cancelAnimationFrame(frameId)
      events.forEach((name) => media.removeEventListener(name, sync))
      document.removeEventListener('visibilitychange', sync)
    }
  }, [port, song, mediaRef, analyser, offset, lead, options.reduced])

  return (
    <iframe
      className="mp-stage-frame"
      ref={frame}
      title="Folia 歌词动效"
      src={stageRoot + '/index.html'}
      sandbox="allow-scripts"
      style={{ colorScheme: options.palette === 'day' ? 'light' : 'dark' }}
      tabIndex={editing ? 0 : -1}
      aria-hidden={!editing}
    />
  )
}
