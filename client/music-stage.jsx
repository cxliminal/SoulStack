import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Captions,
  ListMusic,
  LoaderCircle,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Type,
  Upload,
  X,
} from 'lucide-react'
import {
  lyricFileTypes,
  lyricIndex,
  lyricLeadMs,
  lyricTime,
  parseLyrics,
  plainLyrics,
  readLyricFile,
  stageSong,
} from './music-lyrics.mjs'
import { StageFrame, stageRoot } from './music-stage-frame'
import './music-stage.css'

// Folia's registry order. The host keeps the user's 云阶 startup preference.
const styles = {
  tune: '调谐',
  sonnet: '商籁',
  tempera: '凝彩',
  lumiere: '绘光',
  hanabi: '花火',
  machi: '町景',
  nebbia: '雾笺',
  miro: '米偌',
  metaphor: '隐喻',
  classic: '流光',
  cadenza: '心象',
  partita: '云阶',
  fume: '浮名',
  tilt: '倾诉',
  claddagh: '回环',
  monet: '莫奈',
  pendolo: '时计',
  cappella: '群唱',
  diorama: '镜台',
  still: '静止',
}
const backgrounds = { latent: '隐现', common: '通用', monet: '莫奈', nomand: '漫游', sora: '空' }
const palettes = { ink: '午夜墨染', day: '日光素白', twilight: '午夜流光' }
const timingNames = {
  word: '逐字歌词',
  line: '逐行歌词 · 字时估算',
  plain: '纯文本 · 时间估算',
  description: '曲目信息',
  empty: '暂无歌词',
  invalid: '无法解析这份歌词',
  fallback: '简洁歌词',
}
const storageKey = 'soulstack.music-stage.v1'
const defaultMode = 'partita'
const defaultPartita = {
  showGuideLines: true,
  useSemanticLayout: true,
  avoidOverlap: null,
  handwriting: false,
  staggerMin: 20,
  staggerMax: 100,
}

function readPartita(value) {
  const stagger = (key) =>
    Number.isFinite(value?.[key]) ? Math.min(180, Math.max(0, Math.round(value[key]))) : defaultPartita[key]
  const staggerMin = stagger('staggerMin')
  return {
    showGuideLines: value?.showGuideLines !== false,
    useSemanticLayout: value?.useSemanticLayout !== false,
    handwriting: value?.handwriting === true,
    avoidOverlap: [true, false, null].includes(value?.avoidOverlap)
      ? value.avoidOverlap
      : defaultPartita.avoidOverlap,
    staggerMin,
    staggerMax: Math.max(staggerMin, stagger('staggerMax')),
  }
}

function readPreferences() {
  let saved
  try {
    saved = JSON.parse(localStorage.getItem(storageKey))
  } catch {}
  // Older builds wrote 'classic' just by opening the stage. Remember future
  // explicit choices, including a deliberate return to that style.
  const explicitMode = Boolean(saved?.explicitMode ?? (saved?.mode && saved.mode !== 'classic'))
  // 0.8.4 persisted its own colour, geometry and overlap even on first open.
  // Migrate that untouched preset once. Keep manual colours and custom layout.
  const partita = readPartita(saved?.partita)
  if (
    !saved?.nativeDefaults &&
    partita.avoidOverlap &&
    partita.showGuideLines &&
    partita.useSemanticLayout &&
    partita.staggerMin === 20 &&
    partita.staggerMax === 100 &&
    !partita.handwriting
  )
    partita.avoidOverlap = null
  const backdrop = saved?.nativeDefaults || saved?.backdrop !== 'common' ? saved?.backdrop : 'latent'
  return {
    nativeDefaults: true,
    lyricLeadMs: lyricLeadMs(saved?.lyricLeadMs),
    smartBeat: ['on', 'cached'].includes(saved?.smartBeat) ? saved.smartBeat : 'off',
    mode: explicitMode && Object.hasOwn(styles, saved?.mode) ? saved.mode : defaultMode,
    explicitMode,
    partita,
    backdrop: Object.hasOwn(backgrounds, backdrop) ? backdrop : 'latent',
    videoFit: saved?.videoFit === 'contain' ? 'contain' : 'cover',
    palette:
      saved?.paletteOverride && (Object.hasOwn(palettes, saved.palette) || saved.palette === 'song')
        ? saved.palette
        : 'ink',
    scale: saved?.scale >= 0.7 && saved?.scale <= 1.5 ? Number(saved.scale) : 1,
    audioOpacity: Number.isFinite(saved?.audioOpacity) ? Math.min(1, Math.max(0.2, saved.audioOpacity)) : 1,
    opacity:
      Number.isFinite(saved?.opacity) && saved.opacity >= 0.1 && saved.opacity <= 1 ? saved.opacity : 1,
    subtitles: saved?.subtitles !== false,
    reduced:
      typeof saved?.reduced === 'boolean'
        ? saved.reduced
        : matchMedia('(prefers-reduced-motion: reduce)').matches,
    paletteOverride: saved?.paletteOverride === true,
  }
}

function PartitaOptions({ value, patch }) {
  function change(updates) {
    patch({ partita: { ...value, ...updates } })
  }
  return (
    <details className="mp-partita">
      <summary>云阶排版</summary>
      <div className="mp-option-row">
        <label>
          <input
            type="checkbox"
            checked={value.showGuideLines}
            onChange={(event) => change({ showGuideLines: event.target.checked })}
          />
          引导线
        </label>
        <label>
          <input
            type="checkbox"
            checked={value.useSemanticLayout}
            onChange={(event) => change({ useSemanticLayout: event.target.checked })}
          />
          按语义分组
        </label>
      </div>
      <div className="mp-option-row">
        <span>文字避让</span>
        <div role="group" aria-label="文字避让" className="mp-options-group">
          {[
            [null, '窄屏开启'],
            [true, '始终开启'],
            [false, '关闭'],
          ].map(([option, label]) => (
            <button
              type="button"
              key={label}
              aria-pressed={value.avoidOverlap === option}
              onClick={() => change({ avoidOverlap: option })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {['staggerMin', 'staggerMax'].map((key) => (
        <label className="mp-option-row" key={key}>
          <span>{key === 'staggerMin' ? '最小错位' : '最大错位'}</span>
          <input
            type="range"
            min="0"
            max="180"
            step="1"
            value={value[key]}
            onChange={(event) => {
              const n = Number(event.target.value)
              change(
                key === 'staggerMin'
                  ? { staggerMin: n, staggerMax: Math.max(n, value.staggerMax) }
                  : { staggerMax: n, staggerMin: Math.min(n, value.staggerMin) },
              )
            }}
          />
          <output>{value[key]} px</output>
        </label>
      ))}
      <button type="button" className="mp-partita-reset" onClick={() => patch({ partita: defaultPartita })}>
        <RotateCcw size={13} />
        恢复云阶默认排版
      </button>
    </details>
  )
}

function SmartBeat({ mode, patch, local, status, retry, focus }) {
  const root = useRef(null)
  useLayoutEffect(() => {
    if (focus) root.current?.querySelector('[aria-pressed=true]')?.focus()
  }, [focus])
  const hint = !local
    ? '请先播放本机导入的音视频。在线曲目仍按歌词时间播放。'
    : mode === 'off'
      ? '开启后按需下载节拍模型（41 MB）或鼓点和人声模型（92 MB）。通过 WebGPU 在本机分析。'
      : status?.text || '按当前画面需要读取节拍、鼓点和人声。'
  return (
    <div className="mp-smart-beat" ref={root}>
      <div className="mp-option-row">
        <span>智能动感</span>
        <div role="group" aria-label="智能动感" className="mp-options-group">
          {Object.entries({ off: '关闭', cached: '仅缓存', on: '开启' }).map(([value, label]) => (
            <button
              type="button"
              key={value}
              disabled={!local && value !== 'off'}
              aria-pressed={mode === value}
              onClick={() => patch({ smartBeat: value })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p role="status">
        {hint}
        {local && mode === 'on' && status?.error && (
          <button type="button" onClick={retry}>
            重试分析
          </button>
        )}
      </p>
    </div>
  )
}

function StageOptions({
  options,
  patch,
  video,
  theme,
  capabilities,
  edit,
  local,
  analysis,
  retry,
  focusBeat,
}) {
  // Keep the controls in place while the frame reports background support.
  // Every style except Still has a native settings panel.
  const tuning = capabilities?.tuning ?? options.mode !== 'still'
  const independent = video || !capabilities?.background
  return (
    <div className="mp-options">
      <div className="mp-stage-modes" role="group" aria-label="歌词样式">
        {Object.entries(styles).map(([id, label]) => (
          <button
            type="button"
            key={id}
            aria-pressed={options.mode === id && !options.reduced}
            onClick={() => patch({ mode: id, reduced: false })}
          >
            <svg
              width="25"
              height="25"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.55"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <use href={'/folia-stage/glyphs.svg#' + id} />
            </svg>
            {label}
          </button>
        ))}
      </div>
      {!options.reduced && (
        <div className="mp-stage-native">
          {tuning && (
            <button type="button" onClick={() => edit('style')}>
              <SlidersHorizontal size={14} />
              {styles[options.mode]}参数
              <ChevronRight size={14} />
            </button>
          )}
          {!independent && (
            <button type="button" onClick={() => edit('background')}>
              {backgrounds[options.backdrop]}背景参数
              <ChevronRight size={14} />
            </button>
          )}
          <button type="button" onClick={() => edit('common')}>
            <Type size={14} />
            文字参数
            <ChevronRight size={14} />
          </button>
          <button type="button" onClick={() => edit('subtitle')}>
            <Captions size={14} />
            字幕参数
            <ChevronRight size={14} />
          </button>
        </div>
      )}
      {options.mode === 'partita' && !options.reduced && (
        <PartitaOptions value={options.partita} patch={patch} />
      )}
      <div className="mp-option-row">
        <span>{video ? '原视频画面' : '背景'}</span>
        {video ? (
          <div className="mp-options-group" role="group" aria-label="视频画面大小">
            <button
              type="button"
              aria-pressed={options.videoFit === 'cover'}
              onClick={() => patch({ videoFit: 'cover' })}
            >
              铺满
            </button>
            <button
              type="button"
              aria-pressed={options.videoFit === 'contain'}
              onClick={() => patch({ videoFit: 'contain' })}
            >
              完整
            </button>
          </div>
        ) : independent ? (
          <small>样式自带背景</small>
        ) : (
          <div className="mp-options-group">
            {Object.entries(backgrounds).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={options.backdrop === id}
                onClick={() => patch({ backdrop: id })}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="mp-option-row">
        <span>配色</span>
        <div className="mp-options-group">
          {Object.entries(theme ? { ...palettes, song: '曲目主题' } : palettes).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={options.palette === id}
              onClick={() => patch({ palette: id })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <label className="mp-option-row">
        <span>字号</span>
        <input
          type="range"
          min="70"
          max="150"
          step="5"
          value={Math.round(options.scale * 100)}
          aria-label="歌词字号"
          onChange={(event) => patch({ scale: Number(event.target.value) / 100 })}
        />
        <output>{Math.round(options.scale * 100)}%</output>
      </label>
      {!options.reduced && (
        <div className="mp-option-row mp-stage-lead">
          <span>动效提前</span>
          <input
            type="range"
            min="0"
            max="300"
            step="10"
            value={options.lyricLeadMs}
            aria-label="动效提前"
            aria-valuetext={options.lyricLeadMs + ' 毫秒'}
            onChange={(event) => patch({ lyricLeadMs: Number(event.target.value) })}
          />
          <output>{options.lyricLeadMs} ms</output>
          <button
            type="button"
            aria-label="重置动效提前量"
            onClick={() => patch({ lyricLeadMs: lyricLeadMs() })}
          >
            <RotateCcw size={14} />
          </button>
        </div>
      )}
      {video && (
        <label className="mp-option-row">
          <span>不透明度</span>
          <input
            type="range"
            min="10"
            max="100"
            step="5"
            value={Math.round(options.opacity * 100)}
            aria-label="歌词图层不透明度"
            onChange={(event) => patch({ opacity: Number(event.target.value) / 100 })}
          />
          <output>{Math.round(options.opacity * 100)}%</output>
        </label>
      )}
      <div className="mp-option-row">
        <label>
          <input
            type="checkbox"
            checked={options.subtitles}
            onChange={(event) => patch({ subtitles: event.target.checked })}
          />
          辅助字幕
        </label>
        <label>
          <input
            type="checkbox"
            checked={options.reduced}
            onChange={(event) => patch({ reduced: event.target.checked })}
          />
          减少动态效果
        </label>
      </div>
      {!options.reduced && (
        <SmartBeat
          focus={focusBeat}
          mode={options.smartBeat}
          patch={patch}
          local={local}
          status={analysis}
          retry={retry}
        />
      )}
      <div className="mp-stage-credit">
        Folia 0.8.6
        <a href={stageRoot + '/LICENSE.txt'} target="_blank" rel="noreferrer">
          AGPL-3.0
        </a>
        <a href={stageRoot + '/source.zip'} download="Folia-stage-source.zip">
          下载渲染器源码
        </a>
      </div>
    </div>
  )
}

// timeupdate can be a quarter of a second apart. Sample only while the
// list is visible and playing. React re-renders only when the row changes.
function watchLyricLine(check) {
  let frame
  function tick() {
    frame = requestAnimationFrame(tick)
    check()
  }
  frame = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(frame)
}
const idle = () => () => {}

function LyricList({ rows, active, onSeek, subtitles }) {
  const list = useRef(null)
  useLayoutEffect(() => {
    const box = list.current
    function center(behavior) {
      const row = box.children[active]
      const top = row ? row.offsetTop - (box.clientHeight - row.offsetHeight) / 2 : 0
      box.scrollTo({ top, behavior })
    }
    center(matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth')
    const observer = new ResizeObserver(() => center('instant'))
    observer.observe(box)
    return () => observer.disconnect()
  }, [rows, active])
  return (
    <div className="mp-stage-lyrics" ref={list}>
      {rows.map(([time, text, translation], index) => (
        <p key={index} className={active === index ? 'is-active' : ''}>
          {time == null ? (
            text
          ) : (
            <button
              type="button"
              aria-current={index === active ? 'true' : undefined}
              onClick={() => onSeek(time)}
            >
              {text}
              {subtitles && translation && <small>{translation}</small>}
            </button>
          )}
        </p>
      ))}
    </div>
  )
}

function LyricTools({ timing, offset, setOffset, onLyrics }) {
  const [error, setError] = useState('')
  async function upload(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      onLyrics(await readLyricFile(file))
      setError('')
    } catch (err) {
      setError(err.message)
    }
  }
  return (
    <div className="mp-stage-tools">
      <div className="mp-option-row">
        <span>{timingNames[timing] || '读取歌词中…'}</span>
        <label className="mp-stage-upload">
          <Upload size={14} /> 导入歌词
          <input type="file" aria-label="为当前曲目导入歌词" accept={lyricFileTypes} onChange={upload} />
        </label>
      </div>
      {error && <small role="alert">{error}</small>}
      <div className="mp-option-row mp-stage-offset">
        <span>歌词时间</span>
        <button
          type="button"
          aria-label="歌词延后 0.1 秒"
          onClick={() => setOffset(Math.max(-100, offset - 1))}
        >
          <Minus size={15} />
        </button>
        <output>
          {offset > 0 ? '提前 ' : offset < 0 ? '延后 ' : ''}
          {(Math.abs(offset) / 10).toFixed(1)} s
        </output>
        <button
          type="button"
          aria-label="歌词提前 0.1 秒"
          onClick={() => setOffset(Math.min(100, offset + 1))}
        >
          <Plus size={15} />
        </button>
        <button type="button" aria-label="重置歌词时间" onClick={() => setOffset(0)}>
          <RotateCcw size={14} />
        </button>
      </div>
    </div>
  )
}

function StageContent({
  track,
  currentTime,
  duration,
  playing,
  loading,
  preview,
  playbackError,
  mediaRef,
  analyser,
  formatTime,
  onClose,
  onToggle,
  onNext,
  onPrev,
  onSeek,
  onLyrics,
  theme,
  container,
}) {
  const [preferences, setPreferences] = useState(readPreferences)
  const [panel, setPanel] = useState(null)
  const [capabilities, setCapabilities] = useState(null)
  const [analysis, setAnalysis] = useState(null)
  const [focusBeat, setFocusBeat] = useState(false)
  const [analysisRetry, retryAnalysis] = useState(0)
  const localFile = track.id?.startsWith('local-') && track.blob instanceof Blob ? track.blob : null
  const editing =
    panel === 'native' ? 'style' : ['background', 'common', 'subtitle'].includes(panel) ? panel : null
  const [hidden, setHidden] = useState(false)

  const [adjustment, setAdjustment] = useState(null)
  const [timeline, setTimeline] = useState(null)
  const [failure, setFailure] = useState(false)
  const [reload, setReload] = useState(0)
  const timer = useRef()
  const controls = useRef(null)
  const song = useMemo(() => stageSong(track, duration), [track, duration])
  const offset = adjustment?.track === track.id ? adjustment.value : 0
  const options = useMemo(
    () => ({
      ...preferences,
      palette: !theme && preferences.palette === 'song' ? 'ink' : preferences.palette,
      accent: theme?.accent,
    }),
    [preferences, theme],
  )
  const simple = options.reduced || failure
  const fallback = useMemo(() => {
    if (!failure || timeline?.song === song) return null
    if (/<tt\b|<\?xml|\d\d:\d\d.*-->|^\[\d+,\d+\]/im.test(song.lyrics)) return []
    const lines = parseLyrics(song.lyrics)
    return lines.length ? lines : plainLyrics(song.lyrics).map((text) => [null, text])
  }, [failure, song, timeline])
  const rows = fallback || (timeline?.song === song ? timeline.rows : [])
  const timing = failure ? 'fallback' : timeline?.song === song ? timeline.timing : null
  const active = useSyncExternalStore(
    playing && rows.length && (simple || panel === 'lyrics') ? watchLyricLine : idle,
    () => lyricIndex(rows, lyricTime(mediaRef.current?.currentTime ?? currentTime, offset / 10)),
  )

  function patch(change) {
    setPreferences((previous) => ({
      ...previous,
      ...change,
      ...(change.mode && { explicitMode: true }),
      ...(change.palette && { paletteOverride: true }),
    }))
    if (change.mode) setFailure(false)
  }
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(preferences))
    } catch {}
  }, [preferences])

  function reveal(source) {
    clearTimeout(timer.current)
    setHidden(false)
    if (!panel && playing)
      timer.current = setTimeout(() => {
        if (
          // Chromium can keep :hover on the transport after the pointer
          // crosses into a sandboxed frame, even as it sends us a move.
          (source === 'frame' || !controls.current?.matches(':hover')) &&
          !container.current?.querySelector('button:focus-visible,input:focus-visible')
        )
          setHidden(true)
      }, 2800)
  }
  useEffect(() => {
    reveal()
    return () => clearTimeout(timer.current)
  }, [playing, panel, track.id])

  function seekLine(time) {
    if (Number.isFinite(time)) onSeek(Math.min(duration || Infinity, Math.max(0, time - offset / 10)))
    reveal()
  }

  function tap() {
    if (panel) setPanel(null)
    else if (hidden) reveal()
    else {
      clearTimeout(timer.current)
      setHidden(true)
    }
  }

  function key(code) {
    reveal()
    if (code === 'Escape') panel ? setPanel(null) : onClose()
    if (code === 'KeyL') onClose()
    if (code === 'Space') onToggle()
    if (code === 'ArrowLeft') onPrev()
    if (code === 'ArrowRight') onNext()
  }
  function receive(message) {
    if (message.type === 'lyrics') setTimeline({ song, rows: message.rows, timing: message.timing })
    if (message.type === 'capabilities') setCapabilities(message)
    if (message.type === 'analysis-status') setAnalysis(message)
    if (message.type === 'tuning' && message.key === 'partitaTuning')
      patch({ partita: readPartita(message.value) })
    if (message.type === 'display' && (editing === 'common' || editing === 'subtitle')) {
      const change = {}
      if (Number.isFinite(message.scale)) change.scale = Math.min(1.4, Math.max(0.85, message.scale))
      if (Number.isFinite(message.opacity))
        change[song.video ? 'opacity' : 'audioOpacity'] = Math.min(1, Math.max(0.2, message.opacity))
      if (typeof message.subtitles === 'boolean') change.subtitles = message.subtitles
      patch(change)
    }
    if (message.type === 'close-settings') {
      setFocusBeat(!!message.beat)
      setPanel(message.back ? 'style' : null)
    }
    if (message.type === 'error') {
      setCapabilities(null)
      if (editing) setPanel('style')
      setFailure(true)
    }
    if (message.type === 'seek') seekLine(message.time)
    if (message.type === 'tap') tap()
    if (message.type === 'move') reveal('frame')
    if (message.type === 'key') key(message.code)
  }

  return (
    <div
      className={'mp-stage-content' + (hidden ? ' is-hidden' : '')}
      data-video-fit={song.video ? options.videoFit : undefined}
      style={song.video ? { '--lyrics-opacity': editing ? 1 : rows.length ? options.opacity : 0 } : undefined}
      onPointerMove={reveal}
      onFocus={reveal}
      onKeyDown={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey) return
        if (event.code !== 'Escape' && event.code !== 'KeyL' && event.target.closest('button,input,a')) return
        if (!['Space', 'Escape', 'KeyL', 'ArrowLeft', 'ArrowRight'].includes(event.code)) return
        event.preventDefault()
        key(event.code)
      }}
    >
      {!failure && (
        <StageFrame
          key={reload}
          song={song}
          cover={track.artworkUrl}
          localFile={localFile}
          trackId={track.id}
          analysisRetry={analysisRetry}
          mediaRef={mediaRef}
          analyser={analyser}
          options={options}
          editing={editing}
          offset={offset / 10}
          hidden={hidden}
          onMessage={receive}
        />
      )}
      {simple && (
        <div
          className="mp-stage-simple"
          inert={panel === 'lyrics'}
          onClick={(event) => {
            if (!event.target.closest('button')) tap()
          }}
        >
          {rows.length ? (
            <LyricList rows={rows} active={active} onSeek={seekLine} subtitles={options.subtitles} />
          ) : (
            !song.video && <strong>{song.title}</strong>
          )}
        </div>
      )}
      {!simple && (
        <span className="mp-stage-current" aria-live="polite" aria-atomic="true">
          {rows[active]?.[1]}
        </span>
      )}
      <div className="mp-stage-top">
        <button
          type="button"
          className="mp-stage-close"
          onClick={onClose}
          aria-label="收起舞台"
          title="收起舞台 (Esc)"
        >
          <ChevronDown size={21} />
        </button>
        {failure && (
          <button
            type="button"
            onClick={() => {
              setReload((v) => v + 1)
              setFailure(false)
            }}
          >
            重新载入动效
          </button>
        )}
        {!failure && panel !== 'lyrics' && ['empty', 'invalid'].includes(timing) && (
          <button type="button" onClick={() => setPanel('lyrics')} title={timingNames[timing]}>
            <Upload size={15} />
            导入歌词
          </button>
        )}
        <button
          type="button"
          className="mp-stage-design"
          aria-label="歌词样式"
          aria-expanded={panel === 'style'}
          onClick={() => {
            setFocusBeat(false)
            setPanel(panel === 'style' ? null : 'style')
          }}
        >
          <SlidersHorizontal size={15} />
          {simple ? '简洁' : styles[options.mode]}
          {panel === 'style' ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>
      {panel && !editing && (
        <section
          className={'mp-stage-panel is-' + panel}
          aria-label={panel === 'style' ? '样式设置' : '歌词列表'}
        >
          <header>
            <button type="button" aria-pressed={panel === 'style'} onClick={() => setPanel('style')}>
              动效
            </button>
            <button type="button" aria-pressed={panel === 'lyrics'} onClick={() => setPanel('lyrics')}>
              歌词
            </button>
            <button type="button" aria-label="关闭面板" onClick={() => setPanel(null)}>
              <X size={17} />
            </button>
          </header>
          {panel === 'style' ? (
            <StageOptions
              options={options}
              patch={patch}
              video={song.video}
              theme={theme}
              focusBeat={focusBeat}
              local={!!localFile}
              analysis={analysis?.trackId === track.id ? analysis : null}
              retry={() => retryAnalysis((n) => n + 1)}
              capabilities={capabilities?.mode === options.mode ? capabilities : null}
              edit={(layer) => setPanel(layer === 'style' ? 'native' : layer)}
            />
          ) : (
            <>
              {rows.length ? (
                <LyricList rows={rows} active={active} onSeek={seekLine} subtitles={options.subtitles} />
              ) : (
                <div className="mp-stage-empty">{timingNames[timing] || '读取歌词中…'}</div>
              )}
              <LyricTools
                key={track.id}
                timing={timing}
                offset={offset}
                setOffset={(value) => setAdjustment({ track: track.id, value })}
                onLyrics={onLyrics}
              />
            </>
          )}
        </section>
      )}
      {playbackError && (
        <div className="mp-stage-playback-error" role="alert">
          {playbackError}
        </div>
      )}
      {/* Hiding the bar disables hit testing and itself dispatches pointerleave.
          Only a visible bar should re-arm the timer on exit. */}
      <div
        ref={controls}
        className="mp-stage-bar"
        aria-label="舞台播放控制"
        onPointerLeave={hidden ? undefined : reveal}
      >
        <button type="button" className="mp-stage-skip" onClick={onPrev} aria-label="上一首">
          <SkipBack size={16} />
        </button>
        <button
          type="button"
          className="mp-stage-play"
          onClick={onToggle}
          aria-label={loading ? '取消载入' : playing ? '暂停' : '播放'}
        >
          {loading ? (
            <LoaderCircle size={18} className="mp-loading-icon" />
          ) : playing ? (
            <Pause size={18} fill="currentColor" />
          ) : (
            <Play size={18} fill="currentColor" />
          )}
        </button>
        <button type="button" className="mp-stage-skip" onClick={onNext} aria-label="下一首">
          <SkipForward size={16} />
        </button>
        <div className="mp-stage-track">
          <strong title={track.title}>
            {preview && '试听 · '}
            {track.title}
            {track.artist && <span> · {track.artist}</span>}
          </strong>
          <div>
            <time>{formatTime(currentTime)}</time>
            <input
              aria-label="舞台播放进度"
              type="range"
              min="0"
              max={duration || 1}
              step="0.01"
              value={Math.min(currentTime, duration || 1)}
              disabled={!duration}
              style={{ '--played': duration ? Math.min(100, (currentTime / duration) * 100) + '%' : '0%' }}
              onChange={(event) => onSeek(Number(event.target.value))}
            />
            <time>{formatTime(duration)}</time>
          </div>
        </div>
        <button
          type="button"
          aria-label="歌词列表"
          aria-expanded={panel === 'lyrics'}
          onClick={() => setPanel(panel === 'lyrics' ? null : 'lyrics')}
          title="歌词列表与时间调整"
        >
          <ListMusic size={18} />
        </button>
      </div>
    </div>
  )
}

// One native player for the entire lifetime of a video, including when the
// dialog is minimized. Re-parenting a playing element would reset its clock.
export function LyricsStage({ open, videoProps, ...props }) {
  const container = useRef(null)
  useLayoutEffect(() => {
    const dialog = container.current
    if (!open) return
    dialog.showModal()
    dialog.focus({ preventScroll: true })
    return () => dialog.close()
  }, [open])
  return (
    <dialog
      ref={container}
      className={'mp-stage' + (videoProps ? ' is-video' : '')}
      aria-label="沉浸式歌词舞台"
      onCancel={(event) => {
        event.preventDefault()
        props.onClose()
      }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {videoProps && <video {...videoProps} className="mp-stage-video" playsInline />}
      {open && <StageContent {...props} container={container} />}
    </dialog>
  )
}
