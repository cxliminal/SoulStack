/* Standalone Folia renderer, adapted for a host media clock. AGPL-3.0. */
import React, { useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import VisualizerRenderer from './src/components/visualizer/VisualizerRenderer'
import {
  backgroundTuningConfig,
  collectVisualizerTunings,
  getVisualizerTuning,
} from './src/components/visualizer/tuningRegistry'
import { getVisualizerRegistryEntry } from './src/components/visualizer/registry'
import { buildVisualizerTheme } from './src/components/app/presentation/buildVisualizerTheme'
import { useVisualizerStyleAssets } from './src/components/visualizer/useVisualizerStyleAssets'
import { useVisualizerAssetStore } from './src/stores/useVisualizerAssetStore'
import { restoreTunings, setPartita, useTunings } from './tunings'
import { setStrokePosition } from './strokes'
import { restoreBeatSettings, setBeatMode } from './beat-settings'
import { beginTrack, receiveAnalysis, syncBeats, useBeatClock } from './beat-clock'
import { connectAssets, useAssets } from './assets'
import { restoreTypography, useTypography, useFaces, type TypeLayer } from './typography'

import { isBuiltinVisualizerMode, isBuiltinVisualizerBackgroundMode } from './src/types/visualizerModes'
import { setSurfacePictureIn, setSurfaceBoxShown } from './src/components/app/playback/surface/surfaceShowing'
import { findLatestActiveLineIndex } from './src/utils/appPlaybackHelpers'
import { isInterludeLine } from './src/utils/lyrics/parserCore'
import { audioPower, audioBands, currentTime, lyricCurrentTime } from './src/stores/motionSignals'
import { DEFAULT_THEME, DAYLIGHT_THEME } from './src/services/baseThemes'
import type { VisualizerMode, VisualizerBackgroundMode, Theme, Line } from './src/types'
import { lyricSchedule } from './lyric-clock'
import { timeline, type Song } from './timing'
import './src/index.css'
import './stage.css'

const NativePanel = React.lazy(() => import('./native-panel'))

i18n.use(initReactI18next).init({
  lng: 'zh-CN',
  resources: {
    'zh-CN': {
      translation: { ui: { waitingForMusic: '等待音乐…', noTrack: '暂无曲目', backToHome: '返回' } },
    },
  },
  interpolation: { escapeValue: false },
  initAsync: false,
})

const twilight: Theme = {
  name: '午夜流光',
  backgroundColor: '#111827',
  primaryColor: '#e2e8f0',
  accentColor: '#fbbf24',
  secondaryColor: '#38bdf8',
  fontStyle: 'serif',
  fontFamilyStack: ['獅尾四季春加糖SC', 'Folia Noto Serif SC'],
  fontWeight: 500,
  animationIntensity: 'normal',
  lyricsIcons: ['Moon', 'Star', 'Cloud', 'Wind', 'Sparkles'],
}
const narrow = matchMedia('(max-width: 600px), (max-height: 490px)')
const { port1: host, port2: remote } = new MessageChannel()
const send = (type: string, payload: object = {}) => host.postMessage({ type, ...payload })
const listeners = new Set<() => void>()
let state = {
  sequence: 0,
  song: null as Song | null,
  lines: [] as Line[],
  schedule: null as ReturnType<typeof lyricSchedule> | null,
  coverUrl: null as string | null,
  paused: true,
  active: -1,
  hidden: false,
  mode: 'partita' as VisualizerMode,
  partita: { avoidOverlap: null as boolean | null },
  editing: null as 'style' | 'background' | TypeLayer | null,
  backdrop: 'latent' as VisualizerBackgroundMode,
  theme: DEFAULT_THEME,
  scale: 1,
  videoOpacity: 1,
  audioOpacity: 1,
  subtitles: true,
  reduced: false,
}
function update(change: Partial<typeof state>) {
  state = { ...state, ...change }
  for (const listener of listeners) listener()
}
narrow.addEventListener('change', () => {
  setPartita(state.partita, narrow.matches)
})
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// Folia's five bands, with bin boundaries mapped to the actual device sample rate.
function frequencies(data: Uint8Array | undefined, hz: number) {
  if (!data?.length) {
    const breath = (Math.sin(Date.now() / 2000) + 1) * 20
    audioPower.set(breath)
    for (const band of ['bass', 'lowMid', 'mid', 'vocal', 'treble'] as const) audioBands[band].set(breath)
    if (audioBands.spectrum.get().length) audioBands.spectrum.set(new Uint8Array(0))
    return
  }
  audioBands.spectrum.set(data)
  function energy(min: number, max: number) {
    const first = Math.floor(min / hz)
    const last = Math.min(data.length - 1, Math.floor(max / hz))
    let sum = 0
    for (let bin = first; bin <= last; bin++) sum += data[bin]
    return sum / Math.max(1, last - first + 1) / 255
  }
  const bass = energy(20, 150)
  const low = energy(150, 400)
  audioPower.set(255 * ((bass + low) / 2) ** 3)
  audioBands.bass.set(255 * bass ** 1.8)
  audioBands.lowMid.set(255 * low ** 2)
  audioBands.mid.set(255 * energy(400, 1200) ** 2)
  audioBands.vocal.set(255 * energy(1000, 3500) ** 1.5)
  audioBands.treble.set(255 * energy(3500, 12000) ** 2)
}

interface MediaClock {
  time: number
  paused: boolean
  position?: number
  latency?: number
  rate?: number
}

function sync({ time, paused, position = time, latency = 0, rate = 1 }: MediaClock) {
  syncBeats(position, paused, latency)
  currentTime.set(position)
  let schedule = state.schedule
  if (schedule?.mode !== state.mode || schedule.rate !== rate)
    schedule = lyricSchedule(state.lines, state.mode, rate)
  const visualTime = paused ? time : schedule.clock(time)
  lyricCurrentTime.set(visualTime)
  const active = findLatestActiveLineIndex(paused ? state.lines : schedule.entrances, visualTime)
  setStrokePosition(state.lines[active]?.fullText ?? '', paused)
  if (active !== state.active || paused !== state.paused || schedule !== state.schedule)
    update({ active, paused, schedule })
}

function selectTheme(name: string, accent: string) {
  if (name === 'day') return DAYLIGHT_THEME
  if (name === 'ink') return DEFAULT_THEME
  if (name === 'song' && /^#[a-f0-9]{6}$/i.test(accent)) return { ...twilight, accentColor: accent }
  return twilight
}

host.onmessage = ({ data }) => {
  if (data.type === 'preferences') {
    restoreTunings(data.tunings, (key, value) => {
      if (key === 'partitaTuning') state = { ...state, partita: value as typeof state.partita }
      send('tuning', { key, value })
    })
    restoreBeatSettings(data.tunings?.smartBeatTuning, (value) =>
      send('tuning', { key: 'smartBeatTuning', value }),
    )
    connectAssets(host)
    restoreTypography(data.tunings?.typographyTuning, (value) =>
      send('tuning', { key: 'typographyTuning', value }),
    )
  } else if (data.type === 'song') {
    const { song, sequence, paused } = data
    let parsed
    try {
      parsed = timeline(song)
    } catch {
      parsed = { lines: [], timing: 'invalid' }
    }
    const { lines, timing } = parsed
    const video = Boolean(song.video)
    setSurfacePictureIn(video)
    setSurfaceBoxShown(video)
    document.body.classList.toggle('video', video)
    if (state.coverUrl) URL.revokeObjectURL(state.coverUrl)
    beginTrack(sequence)
    update({ song, sequence, lines, schedule: null, coverUrl: null, paused, active: -1 })
    sync(data)
    send('lyrics', {
      sequence,
      timing,
      rows: lines
        .filter((line) => !isInterludeLine(line))
        .map((line) => [line.startTime, line.fullText, line.translation]),
    })
  } else if (data.type === 'options') {
    const { mode, backdrop, palette, accent, scale, subtitles, reduced, partita } = data
    if (!isBuiltinVisualizerMode(mode) || !isBuiltinVisualizerBackgroundMode(backdrop) || backdrop === 'url')
      return
    setBeatMode(data.smartBeat ?? 'off')
    if (partita) setPartita(partita, narrow.matches)
    update({
      editing: data.editing || null,
      mode,
      backdrop,
      theme: selectTheme(palette, accent),
      videoOpacity: data.opacity ?? 1,
      audioOpacity: data.audioOpacity ?? 1,
      scale,
      subtitles,
      reduced,
      partita: partita ?? state.partita,
    })
  } else if (data.type === 'chrome') {
    if (state.hidden !== data.hidden) update({ hidden: data.hidden })
    document.documentElement.classList.toggle('cursor-auto-hidden', data.hidden)
  } else if (data.sequence === state.sequence) {
    if (data.type === 'clock') {
      frequencies(data.spectrum, data.hz)
      sync(data)
    } else if (data.type === 'analysis') {
      receiveAnalysis(data.result)
    } else if (data.type === 'cover' && data.blob instanceof Blob) {
      if (state.coverUrl) URL.revokeObjectURL(state.coverUrl)
      update({ coverUrl: URL.createObjectURL(data.blob) })
    }
  }
}

const seek = (time: number) => send('seek', { time, sequence: state.sequence })

// Loading a settings chunk must never tear down a running canvas.
class PanelBoundary extends React.Component<React.PropsWithChildren> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <button className="native-panel panel-error" onClick={() => send('close-settings', { back: true })}>
        参数载入失败，返回样式
      </button>
    ) : (
      this.props.children
    )
  }
}

function Stage() {
  const {
    song,
    sequence,
    paused,
    hidden,
    editing,
    mode,
    backdrop,
    theme,
    scale,
    videoOpacity,
    audioOpacity,
    subtitles,
    reduced,
    active,
    lines,
    schedule,
    coverUrl,
  } = useSyncExternalStore(subscribe, () => state)
  const opacity = song?.video ? videoOpacity : audioOpacity
  const playback = { paused, playbackRate: schedule?.rate ?? 1 }
  const settings = useTunings()
  const { common, subtitle } = useTypography()
  const faces = useFaces()
  useAssets()
  const { beats, stems } = useBeatClock(
    { ...settings, visualizerMode: mode, visualizerBackgroundMode: backdrop, pageTransparent: !!song?.video },
    reduced,
  )
  useLayoutEffect(() => {
    if (song) send('analysis-needs', { sequence, beats, stems })
  }, [sequence, beats, stems, song])
  const assets = useVisualizerStyleAssets()
  const customImage = useVisualizerAssetStore((s) => s.monetBackgroundImage)
  const background = useMemo(
    () => ({
      mode: backdrop,
      transparent: !!song?.video,
      common: settings.common,
      customImage,
      ...backgroundTuningConfig(settings),
    }),
    [backdrop, song?.video, settings, customImage],
  )
  const activeTunings = useMemo(() => collectVisualizerTunings(settings), [settings])
  const config = getVisualizerTuning(mode)
  const entry = getVisualizerRegistryEntry(mode)
  const isDaylight = theme === DAYLIGHT_THEME
  const { visualizerTheme, visualizerSubtitleTheme, visualizerGeometrySeed } = useMemo(
    () =>
      buildVisualizerTheme({
        theme,
        appStyle: {},
        lyricsFontStyle: common.style ?? theme.fontStyle,
        lyricsFontWeight: common.weight ?? theme.fontWeight,
        lyricsCustomFontFamily: faces.common?.font.family ?? null,
        lyricsFontFallbackFamilies: common.fallbacks.length
          ? common.fallbacks
          : common.style
            ? []
            : (theme.fontFamilyStack ?? []),
        subtitleFontInheritsLyrics: subtitle.inherit,
        subtitleFontStyle: subtitle.style ?? 'sans',
        subtitleFontWeight: subtitle.weight,
        subtitleFontFamily: faces.subtitle?.font.family ?? null,
        subtitleFontFallbackFamilies: subtitle.fallbacks,
        visualizerMode: mode,
        currentSongId: song ? song.artist + '/' + song.title : undefined,
      }),
    [theme, mode, song, common, faces, subtitle.inherit, subtitle.style, subtitle.weight, subtitle.fallbacks],
  )
  useLayoutEffect(() => {
    const root = document.documentElement
    for (const [name, value] of Object.entries({
      '--bg-color': theme.backgroundColor,
      '--text-primary': theme.primaryColor,
      '--text-secondary': theme.secondaryColor,
      '--accent-color': theme.accentColor,
      '--paper': theme.backgroundColor,
      '--ink': theme.primaryColor,
    }))
      root.style.setProperty(name, value)
    root.style.colorScheme = isDaylight ? 'light' : 'dark'
    root.dataset.mode = mode
    root.dataset.line = String(active)
    root.dataset.paused = String(paused)
    root.dataset.backdrop = backdrop
  }, [theme, mode, active, paused, backdrop, isDaylight])
  const visibleBackground = entry.background !== false && (entry.showsBackground?.(activeTunings) ?? true)
  useLayoutEffect(() => {
    send('capabilities', { mode, tuning: Boolean(entry.renderSettingsPanel), background: visibleBackground })
  }, [mode, entry, visibleBackground])
  if (!song || reduced) return null
  return (
    <>
      {(!song.video || lines.length > 0) && (
        <VisualizerRenderer
          mode={mode}
          animateStyleSwitch
          currentTime={lyricCurrentTime}
          currentLineIndex={active}
          lines={schedule?.mode === mode ? schedule.display : lines}
          duration={song.duration}
          songTitle={song.title}
          songArtist={song.artist}
          songAlbum={song.album}
          seed={visualizerGeometrySeed}
          coverUrl={coverUrl}
          theme={visualizerTheme}
          subtitleTheme={visualizerSubtitleTheme}
          isDaylight={isDaylight}
          audioPower={audioPower}
          audioBands={audioBands}
          background={background}
          visualizerTunings={activeTunings}
          onVisualizerTuningChange={config && settings[config.settingsSetterKey]}
          onMonetTuningChange={settings.handleSetMonetTuning}
          {...assets}
          lyricsFontScale={scale}
          visualizerOpacity={!song.video || editing ? opacity : 1}
          subtitleFontScale={subtitle.scale}
          subtitleOverlayLayout={subtitle.layout}
          subtitleOverlayOpacity={subtitle.opacity}
          subtitleOverlayBackground={subtitle.background}
          subtitleUpcomingLyricsBlur={subtitle.blur}
          hideTranslationSubtitle={!subtitles || subtitle.hidden}
          showSubtitleTranslation={subtitles && subtitle.content !== 'none'}
          showHarmonySubtitle={subtitles && subtitle.harmony}
          harmonySubtitleBackground={subtitle.harmonyBackground}
          subtitleContentMode={subtitles ? subtitle.content : 'none'}
          isPlayerChromeHidden={hidden}
          showText={!!lines.length}
          {...playback}
          onLyricLineSeek={entry.seeksOnLineClick ? seek : undefined}
        />
      )}
      {!lines.length && !song.video && (
        <div className="title" key={sequence}>
          <strong>{song.title}</strong>
          <span>{song.artist}</span>
        </div>
      )}
      {editing && (
        <PanelBoundary key={editing + mode + backdrop}>
          <React.Suspense fallback={null}>
            <NativePanel
              mode={mode}
              background={background}
              layer={editing}
              display={{ scale, opacity, subtitles, change: (patch) => send('display', patch) }}
              theme={visualizerTheme}
              isDaylight={isDaylight}
              close={(back = false, beat = false) => send('close-settings', { back, beat })}
            />
          </React.Suspense>
        </PanelBoundary>
      )}
    </>
  )
}

const reportError = () => send('error', { mode: state.mode })
// An optional image, a missing font or an aborted worker is not a renderer
// crash. Only React's fatal render errors should close the stage.
createRoot(document.getElementById('stage')!, { onUncaughtError: reportError }).render(<Stage />)
// Throttle continuous mouse motion only. Under reduced motion the host can
// hide its controls instantly, before the previous move interval has elapsed.
let lastMove = -Infinity
window.addEventListener(
  'pointermove',
  (event) => {
    if (event.pointerType !== 'mouse') return
    const now = performance.now()
    if (now - lastMove > 90) {
      lastMove = now
      send('move')
    }
  },
  true,
)
window.addEventListener(
  'click',
  (event) => {
    if (state.editing) {
      if ((event.target as Element).closest('#stage') && !(event.target as Element).closest('.native-panel'))
        send('close-settings')
      return
    }
    if (!(event.target as Element).closest('button,input,select,textarea,[role="slider"]')) {
      lastMove = -Infinity
      send('tap')
    }
  },
  true,
)
window.addEventListener('keydown', (event) => {
  if (state.editing) {
    if (event.code === 'Escape' && !event.defaultPrevented) {
      event.preventDefault()
      send('close-settings', { back: true })
    }
    return
  }
  if (
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    ['Escape', 'KeyL', 'Space', 'ArrowLeft', 'ArrowRight'].includes(event.code)
  ) {
    event.preventDefault()
    send('key', { code: event.code })
  }
})
if (window.parent !== window) {
  window.parent.postMessage('folia-stage:ready', location.origin, [remote])
}
