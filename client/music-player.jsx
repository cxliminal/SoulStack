import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AudioLines,
  ChevronDown,
  Disc3,
  ExternalLink,
  FileAudio,
  Heart,
  ListMusic,
  Maximize2,
  Music2,
  Pause,
  Play,
  Plus,
  Radio,
  Repeat,
  Search,
  SkipBack,
  SkipForward,
  Sparkles,
  Settings2,
  WandSparkles,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react'
import { music as focusMusic } from '../shared/focus-library.mjs'
import { go } from './common'
import { parseLyrics, plainLyrics } from './music-lyrics.mjs'
import { MusicSourceDialog } from './music-source-dialog'
import './music-player.css'

const STORAGE_KEY = 'soulstack.music-player.v1'
const LOCAL_DB = 'soulstack-music-library'
const LOCAL_STORE = 'tracks'
const BUILTIN = focusMusic.map((track, index) => ({
  ...track,
  artist: track.category === '古典钢琴' ? 'J. S. Bach · Kimiko Ishizaka' : 'SoulStack Sessions',
  album: track.category,
  src: `/focus-audio/${track.id}.m4a`,
  coverHue: (index * 37 + 182) % 360,
  source: 'SoulStack 曲库',
  lyrics: [
    ['0:00', track.title],
    ['0:08', track.description],
    ['0:18', '把注意力交给正在发生的声音'],
    ['0:31', '一段呼吸，一点光，一条缓慢的旋律'],
  ],
}))

function readStored() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    return {
      favorites: Array.isArray(value.favorites) ? value.favorites : [],
      imported: Array.isArray(value.imported)
        ? value.imported.filter((item) => item && typeof item.src === 'string' && item.src)
        : [],
      lastId: typeof value.lastId === 'string' ? value.lastId : BUILTIN[0]?.id,
      repeat: value.repeat === true,
    }
  } catch {
    return { favorites: [], imported: [], lastId: BUILTIN[0]?.id, repeat: false }
  }
}

function saveStored(state) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        favorites: state.favorites.filter((id) => !/^(navidrome|qq|kugou)-/.test(id)),
        imported: state.imported.map((track) =>
          track.source === '本机' ? (({ src, ...rest }) => rest)(track) : track,
        ),
        lastId: state.lastId,
        repeat: state.repeat,
      }),
    )
  } catch {
    // A large local library should never prevent playback.
  }
}

function openLocalMusicDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LOCAL_DB, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(LOCAL_STORE, { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function localMusicTransaction(mode, run) {
  const db = await openLocalMusicDb()
  if (!db) {
    if (mode === 'readonly') return []
    throw new Error('此设备没有可用的本地曲库。')
  }
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE, mode)
      const request = run(tx.objectStore(LOCAL_STORE))
      // A successful request can still be followed by a failed transaction
      // (for example when WebKit serializes a File at commit time).
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error || request.error || new Error('本地曲库保存失败。'))
    })
  } finally {
    db.close()
  }
}

async function readLocalMusic() {
  const records = await localMusicTransaction('readonly', (store) => store.getAll())
  return records.map(({ bytes, mime, ...record }) =>
    bytes instanceof ArrayBuffer ? { ...record, blob: new Blob([bytes], { type: mime }) } : record,
  )
}

async function writeLocalMusic(record) {
  try {
    await localMusicTransaction('readwrite', (store) => store.put(record))
  } catch (error) {
    if (!['DataCloneError', 'UnknownError', 'AbortError'].includes(error.name) || !record.blob) throw error
    const { blob, ...metadata } = record
    const bytes = await blob.arrayBuffer()
    await localMusicTransaction('readwrite', (store) => store.put({ ...metadata, bytes, mime: blob.type }))
  }
}

function formatTime(value) {
  if (!Number.isFinite(value) || value < 0) return '0:00'
  const minutes = Math.floor(value / 60)
  const seconds = Math.floor(value % 60)
    .toString()
    .padStart(2, '0')
  return `${minutes}:${seconds}`
}

function storedSourceSessions() {
  try {
    const value = JSON.parse(sessionStorage.getItem('soulstack.music-source-sessions') || '{}')
    return Object.fromEntries(
      ['navidrome', 'qq', 'kugou'].filter((k) => typeof value?.[k] === 'string').map((k) => [k, value[k]]),
    )
  } catch {
    return {}
  }
}

function usePersistedMusic() {
  const [state, setState] = useState(readStored)
  useEffect(() => saveStored(state), [state])
  return [state, setState]
}

// Native media elements cannot set the pairing header. On a paired
// device use the same authenticated fetch as the rest of the workspace.
// Keep the token out of URLs and release the object URL on every switch.
function needsPairing(src) {
  return Boolean(window.__soulStackMobileFetch && src?.startsWith('/api/music/'))
}

function usePairedMedia(src, byteLimit) {
  const [loaded, setLoaded] = useState(null)
  const paired = needsPairing(src)
  useEffect(() => {
    if (!paired) return
    const controller = new AbortController()
    let temporary
    async function load() {
      const response = await fetch(src, { signal: controller.signal, cache: 'no-store' })
      if (!response.ok || !response.body) throw new Error('音源已断开，请重新连接。')
      const large = () => new Error('移动端文件过大，请在本机播放。')
      if (Number(response.headers.get('Content-Length')) > byteLimit) throw large()
      const reader = response.body.getReader()
      const chunks = []
      let length = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        length += value.byteLength
        if (length > byteLimit) throw large()
        chunks.push(value)
      }
      if (controller.signal.aborted) return
      temporary = URL.createObjectURL(new Blob(chunks, { type: response.headers.get('Content-Type') || '' }))
      setLoaded({ src, value: temporary })
    }
    setLoaded(null)
    load().catch((error) => {
      if (controller.signal.aborted) return
      controller.abort()
      setLoaded({ src, error: error.message || '读取失败' })
    })
    return () => {
      controller.abort()
      if (temporary) URL.revokeObjectURL(temporary)
    }
  }, [src, paired, byteLimit])
  if (!paired) return { value: src }
  return loaded?.src === src ? loaded : { loading: true }
}

function Cover({ track, large = false }) {
  const cover = usePairedMedia(track?.artworkUrl, 8 * 1024 * 1024)
  const [failed, setFailed] = useState(null)
  return (
    <div
      className={'mp-cover ' + (large ? 'is-large' : '')}
      style={{ '--mp-hue': track?.coverHue ?? 205 }}
      aria-hidden="true"
    >
      {cover.value && failed !== cover.value ? (
        <img className="mp-cover-image" src={cover.value} alt="" onError={() => setFailed(cover.value)} />
      ) : (
        <>
          <span className="mp-cover-glow" />
          <Disc3 size={large ? 74 : 42} strokeWidth={1.35} />
          <span className="mp-cover-ring" />
          <span className="mp-cover-label">{track?.title?.slice(0, 2) || 'SS'}</span>
        </>
      )}
    </div>
  )
}

function Wave({ active }) {
  return (
    <span className={'mp-wave ' + (active ? 'is-active' : '')} aria-hidden="true">
      {Array.from({ length: 18 }, (_, index) => (
        <i key={index} style={{ '--i': index }} />
      ))}
    </span>
  )
}

function LibraryRow({ track, active, playing, favorite, onPlay, onFavorite, onQueue, onRemove }) {
  return (
    <article className={'mp-track-row ' + (active ? 'is-current' : '')}>
      <button
        type="button"
        className="mp-track-play"
        onClick={onPlay}
        aria-label={active && playing ? '暂停' : '播放'}
      >
        {active && playing ? <Pause size={17} /> : <Play size={17} />}
      </button>
      {onRemove ? (
        <button
          type="button"
          className="mp-icon-button"
          aria-label={'从曲库移除 ' + track.title}
          title="从曲库移除"
          onClick={onRemove}
        >
          <Trash2 size={16} />
        </button>
      ) : (
        <div className="mp-row-art" style={{ '--mp-hue': track.coverHue ?? 205 }}>
          <Music2 size={18} />
        </div>
      )}
      <button type="button" className="mp-track-main" onClick={onPlay}>
        <strong>{track.title}</strong>
        <span>
          {track.artist || '本地音乐'} · {track.category || track.album || '自定义来源'}
        </span>
      </button>
      <span className="mp-track-source">{track.source || '本地'}</span>
      <button
        type="button"
        className={'mp-icon-button ' + (favorite ? 'is-liked' : '')}
        aria-label={favorite ? '取消收藏' : '收藏'}
        onClick={onFavorite}
      >
        <Heart size={16} fill={favorite ? 'currentColor' : 'none'} />
      </button>
      <button type="button" className="mp-icon-button" aria-label="加入播放队列" onClick={onQueue}>
        <Plus size={17} />
      </button>
    </article>
  )
}

function LyricsStage({
  track,
  currentTime,
  duration,
  playing,
  onClose,
  onToggle,
  onPrev,
  onNext,
  onSeek,
  theme,
}) {
  const linesRef = useRef(null)
  const stageRef = useRef(null)
  useLayoutEffect(() => {
    const dialog = stageRef.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const lyricLines = useMemo(() => {
    const timed = parseLyrics(track?.lrc)
    if (timed.length) return timed
    const plain = plainLyrics(track?.lrc)
    if (plain.length) return plain.map((text) => [null, text])
    if (track?.lyrics?.length)
      return track.lyrics.map(([stamp, text]) => [
        Number(stamp.split(':')[0]) * 60 + Number(stamp.split(':')[1]),
        text,
      ])
    return [[null, '暂无歌词']]
  }, [track])
  const activeIndex = lyricLines.reduce(
    (index, [time], current) => (time != null && time <= currentTime ? current : index),
    -1,
  )
  useEffect(() => {
    const area = linesRef.current
    if (!area) return
    const row = area.children[activeIndex]
    if (!row) {
      area.scrollTop = 0
      return
    }
    function center(animate) {
      area.scrollTo({
        top: row.offsetTop - (area.clientHeight - row.clientHeight) / 2,
        behavior: animate && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
      })
    }
    center(true)
    const resize = () => center(false)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [activeIndex, lyricLines])
  return (
    <dialog
      ref={stageRef}
      className="mp-stage"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onMouseDown={(event) => event.stopPropagation()}
      style={{
        '--mp-hue': track?.coverHue ?? 205,
        ...(theme
          ? {
              '--mp-theme-a': theme.gradientA,
              '--mp-theme-b': theme.gradientB,
              '--mp-theme-accent': theme.accent,
            }
          : {}),
      }}
      aria-label="沉浸式歌词舞台"
    >
      <div className="mp-stage-orb mp-stage-orb-one" />
      <div className="mp-stage-orb mp-stage-orb-two" />
      <button
        type="button"
        className="mp-stage-close"
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }}
      >
        <ChevronDown size={19} /> 收起舞台
      </button>
      <div className="mp-stage-inner">
        <Cover track={track} large />
        <p className="mp-stage-kicker">
          {track?.artist || 'SoulStack Sessions'} · {track?.album || track?.category}
        </p>
        <h2 title={track?.title}>{track?.title || '选择一首音乐'}</h2>
        <div className="mp-stage-lyrics" ref={linesRef}>
          {lyricLines.map(([time, text], index) => (
            <p
              key={index}
              className={
                time == null
                  ? 'is-plain'
                  : index === activeIndex
                    ? 'is-active'
                    : index < activeIndex
                      ? 'is-past'
                      : ''
              }
            >
              {time == null ? (
                text
              ) : (
                <button
                  type="button"
                  aria-current={index === activeIndex ? 'true' : undefined}
                  onClick={() => onSeek(time)}
                >
                  {text}
                </button>
              )}
            </p>
          ))}
        </div>
        <Wave active={playing} />
      </div>
      <div className="mp-stage-bar" aria-label="舞台播放控制">
        <button type="button" className="mp-stage-bar-button" onClick={onPrev} aria-label="上一首">
          <SkipBack size={17} />
        </button>
        <button
          type="button"
          className="mp-stage-bar-button is-main"
          onClick={onToggle}
          aria-label={playing ? '暂停' : '播放'}
        >
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <button type="button" className="mp-stage-bar-button" onClick={onNext} aria-label="下一首">
          <SkipForward size={17} />
        </button>
        <span className="mp-stage-time">{formatTime(currentTime)}</span>
        <input
          aria-label="舞台播放进度"
          type="range"
          min="0"
          max={duration || 1}
          step="0.1"
          value={Math.min(currentTime, duration || 1)}
          onChange={(event) => onSeek(Number(event.target.value))}
        />
        <span className="mp-stage-time">{formatTime(duration)}</span>
      </div>
    </dialog>
  )
}

export function MusicPlayerPage() {
  const [stored, setStored] = usePersistedMusic()
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState('library')
  const [onlineResults, setOnlineResults] = useState([])
  const [onlineLoading, setOnlineLoading] = useState(false)
  const [onlineError, setOnlineError] = useState('')
  const [sessions, setSessions] = useState(storedSourceSessions)
  const [showSources, setShowSources] = useState(false)
  const [sourceTracks, setSourceTracks] = useState([])
  const activeSession = sessions[tab]
  const connect = ({ provider, sessionId }) => {
    const next = { ...sessions, [provider]: sessionId }
    setSessions(next)
    try {
      sessionStorage.setItem('soulstack.music-source-sessions', JSON.stringify(next))
      sessionStorage.removeItem('soulstack.music-source-session')
    } catch {}
    setTab(provider)
    setShowSources(false)
  }
  const [theme, setTheme] = useState(null)
  const [themeLoading, setThemeLoading] = useState(false)
  const [lyricsLoading, setLyricsLoading] = useState(false)
  const [stage, setStage] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [custom, setCustom] = useState({ title: '', artist: '', url: '', lrc: '' })
  const [queue, setQueue] = useState(() => [stored.lastId || BUILTIN[0]?.id])
  const [currentId, setCurrentId] = useState(stored.lastId || BUILTIN[0]?.id)
  const [playing, setPlaying] = useState(false)
  const [volume, setVolume] = useState(0.78)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [error, setError] = useState('')
  const [storageNotice, setStorageNotice] = useState('')
  const audioRef = useRef(null)
  const autoplayRef = useRef(false)
  const fileUrls = useRef(new Set())
  const [localTracks, setLocalTracks] = useState([])
  useEffect(() => {
    let disposed = false
    readLocalMusic()
      .then((records) => {
        if (disposed) return
        const tracks = records.map((record) => {
          const src = URL.createObjectURL(record.blob)
          fileUrls.current.add(src)
          return { ...record, src }
        })
        setLocalTracks((current) => [
          ...current,
          ...tracks.filter((entry) => !current.some((t) => t.id === entry.id)),
        ])
      })
      .catch(() => {})
    return () => {
      disposed = true
    }
  }, [])
  useEffect(
    () => () => {
      for (const url of fileUrls.current) URL.revokeObjectURL(url)
      fileUrls.current.clear()
    },
    [],
  )
  const allTracks = useMemo(
    () => [...BUILTIN, ...localTracks, ...stored.imported, ...sourceTracks],
    [localTracks, stored.imported, sourceTracks],
  )
  const catalog = useMemo(() => [...allTracks, ...onlineResults], [allTracks, onlineResults])
  const track = catalog.find((item) => item.id === currentId) || allTracks[0]
  const filteredTracks = useMemo(() => {
    const text = query.trim().toLowerCase()
    let list = allTracks
    if (tab === 'favorites') list = list.filter((item) => stored.favorites.includes(item.id))
    if (text)
      list = list.filter((item) =>
        [item.title, item.artist, item.album, item.category, item.description]
          .join(' ')
          .toLowerCase()
          .includes(text),
      )
    return list
  }, [allTracks, query, stored.favorites, tab])
  const queueTracks = queue.map((id) => catalog.find((item) => item.id === id)).filter(Boolean)
  const carouselTracks = useMemo(() => {
    const candidates = [track, ...queueTracks, ...allTracks]
    const unique = []
    const seen = new Set()
    for (const item of candidates) {
      if (!item || seen.has(item.id)) continue
      seen.add(item.id)
      unique.push(item)
      if (unique.length === 5) break
    }
    return unique
  }, [track, queueTracks, allTracks])
  const progress = duration ? (currentTime / duration) * 100 : 0
  const playback = usePairedMedia(track?.src, 96 * 1024 * 1024)
  const playbackLabel = playback.loading ? '正在载入' : playing ? '正在播放' : '当前曲目'

  useEffect(() => {
    const audio = audioRef.current
    if (!audio || !track) return
    if (!playback.value) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      setDuration(0)
      setCurrentTime(0)
      setError(playback.error || '')
      return
    }
    const targetSrc = new URL(playback.value, document.baseURI).href
    if (audio.src !== targetSrc) {
      audio.src = playback.value
      audio.load()
    }
    setCurrentTime(0)
    setDuration(0)
    setError('')
    if (autoplayRef.current) {
      audio.play().catch(() => setError('浏览器拦截了自动播放，请点击播放。'))
    }
    autoplayRef.current = false
  }, [currentId, playback.value, playback.error])

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume
  }, [volume, currentId])

  useEffect(() => {
    const media = navigator.mediaSession
    if (!media || !track || typeof MediaMetadata === 'undefined') return
    media.metadata = new MediaMetadata({
      title: track.title || 'SoulStack',
      artist: track.artist || '',
      album: track.album || '',
      artwork: track.artworkUrl && !needsPairing(track.artworkUrl) ? [{ src: track.artworkUrl }] : [],
    })
    media.playbackState = playing ? 'playing' : 'paused'
    try {
      if (duration > 0)
        media.setPositionState({ duration, playbackRate: 1, position: Math.min(currentTime, duration) })
    } catch {}
    try {
      media.setActionHandler('play', () => audioRef.current?.play())
      media.setActionHandler('pause', () => audioRef.current?.pause())
      media.setActionHandler('previoustrack', () => skip(-1))
      media.setActionHandler('nexttrack', () => skip(1))
      media.setActionHandler('seekto', (event) => {
        if (audioRef.current && Number.isFinite(event.seekTime)) audioRef.current.currentTime = event.seekTime
      })
    } catch {}
  }, [track, playing, currentTime, duration])

  useEffect(() => {
    const onKey = (event) => {
      if (showSources || event.defaultPrevented) return
      if (showAdd) {
        if (event.key === 'Escape') setShowAdd(false)
        return
      }
      if (stage && (event.key === 'Escape' || event.key.toLowerCase() === 'l')) {
        event.preventDefault()
        setStage(false)
        return
      }
      if (event.target.closest?.('input,textarea,button,[contenteditable=true]')) return
      if (event.code === 'Space') {
        event.preventDefault()
        togglePlayback()
      }
      if (event.code === 'ArrowRight') skip(1)
      if (event.code === 'ArrowLeft') skip(-1)
      if (event.key.toLowerCase() === 'l') setStage((value) => !value)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function togglePlayback() {
    const audio = audioRef.current
    if (!audio || !track) return
    if (playback.loading) {
      autoplayRef.current = true
      return
    }
    if (audio.paused) {
      audio
        .play()
        .then(() => {
          setPlaying(true)
          setError('')
        })
        .catch(() => setError('这首音乐无法播放，请检查来源地址。'))
    } else {
      audio.pause()
      setPlaying(false)
    }
  }

  useEffect(() => {
    if (!['online', 'navidrome', 'qq', 'kugou'].includes(tab) || query.trim().length < 2) {
      setOnlineResults([])
      setOnlineError('')
      setOnlineLoading(false)
      return
    }
    setOnlineResults([])
    setOnlineError('')
    const isProvider = ['navidrome', 'qq', 'kugou'].includes(tab)
    if (isProvider && !activeSession) {
      setOnlineError('请先在音源设置中连接当前服务。')
      setOnlineLoading(false)
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setOnlineLoading(true)
      setOnlineError('')
      try {
        const response = isProvider
          ? await fetch(tab === 'navidrome' ? '/api/music/navidrome/search' : '/api/music/source/search', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
              body: JSON.stringify({ sessionId: activeSession, query: query.trim() }),
              signal: controller.signal,
            })
          : await fetch(`/api/music/search?term=${encodeURIComponent(query.trim())}`, {
              signal: controller.signal,
            })
        if (response.status === 401) throw new Error('音源连接已过期，请重新连接。')
        if (!response.ok) throw new Error('在线搜索暂时不可用')
        const payload = await response.json()
        if (controller.signal.aborted) return
        setOnlineResults(
          (payload.results || [])
            .filter((item) => (isProvider ? item.src : item.previewUrl))
            .map((item, index) => ({
              id: isProvider ? item.id : `itunes-${item.trackId}`,
              trackId: item.trackId,
              title: item.title || '未命名曲目',
              artist: item.artist || '未知艺术家',
              album: item.album || 'iTunes 预览',
              category: isProvider ? item.category : '在线预览',
              description: isProvider ? item.description : 'Apple Music 30 秒试听',
              kind: 'music',
              source: item.source || 'iTunes 试听',
              src: item.src || item.previewUrl,
              artworkUrl: item.artworkUrl || '',
              coverHue: (index * 43 + 216) % 360,
              lyrics: [
                ['0:00', item.title || '试听'],
                ['0:08', item.artist || '在线来源'],
                ['0:18', isProvider ? '点击匹配歌词获取完整歌词' : '在线试听不保存完整音频'],
              ],
              providerId: item.providerId,
              sessionId: isProvider ? activeSession : undefined,
              provider: isProvider ? tab : '',
            })),
        )
      } catch (error) {
        if (error.name !== 'AbortError') setOnlineError(error.message || '在线搜索失败')
      } finally {
        if (!controller.signal.aborted) setOnlineLoading(false)
      }
    }, 360)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, tab, activeSession])

  function updateLyrics(id, lrc) {
    const update = (items) => items.map((entry) => (entry.id === id ? { ...entry, lrc } : entry))
    setOnlineResults(update)
    setSourceTracks(update)
    setLocalTracks(update)
    const localTrack = localTracks.find((entry) => entry.id === id)
    if (localTrack)
      void writeLocalMusic({ ...localTrack, src: undefined, lrc }).catch(() =>
        setError('歌词已更新，但无法保存到本机。'),
      )
    setStored((value) => ({ ...value, imported: update(value.imported) }))
  }

  async function loadLyricsForTrack(item) {
    if (!item?.provider || !item.providerId || !item.sessionId) return false
    try {
      const endpoint =
        item.provider === 'navidrome' ? '/api/music/navidrome/lyrics' : '/api/music/source/lyrics'
      const body =
        item.provider === 'navidrome'
          ? { sessionId: item.sessionId, songId: item.providerId }
          : { sessionId: item.sessionId, trackId: item.providerId }
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: JSON.stringify(body),
      })
      const payload = await response.json()
      if (response.ok && payload.lrc) {
        updateLyrics(item.id, payload.lrc)
        return true
      }
    } catch {}
  }

  async function matchLyrics() {
    if (!track) return
    setLyricsLoading(true)
    try {
      if (track.provider && (await loadLyricsForTrack(track))) {
        setError('已匹配歌词 · ' + track.source)
        return
      }
      const response = await fetch('/api/music/lyrics/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: JSON.stringify({ title: track.title, artist: track.artist, album: track.album }),
      })
      const payload = await response.json()
      if (response.ok && payload.lrc) {
        updateLyrics(track.id, payload.lrc)
        setError(`已匹配歌词 · ${payload.source || '在线歌词'}`)
      } else setError('没有找到高置信度歌词，可导入本地 LRC。')
    } catch (error) {
      setError(error.message || '歌词匹配失败')
    } finally {
      setLyricsLoading(false)
    }
  }

  async function generateTheme() {
    if (!track) return
    setThemeLoading(true)
    try {
      const response = await fetch('/api/music/theme', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: JSON.stringify({ title: track.title, artist: track.artist, category: track.category }),
      })
      if (!response.ok) throw new Error('主题生成失败')
      setTheme(await response.json())
      setStage(true)
    } catch (error) {
      setError(error.message || '主题生成失败')
    } finally {
      setThemeLoading(false)
    }
  }

  function persistExternalTrack(item) {
    if (!item || allTracks.some((entry) => entry.id === item.id)) return
    if (item.provider) {
      setSourceTracks((items) => (items.some((entry) => entry.id === item.id) ? items : [...items, item]))
      return
    }
    setStored((value) => ({ ...value, imported: [...value.imported, item], lastId: item.id }))
  }

  function selectTrack(id, autoplay = true, externalTrack = null) {
    if (externalTrack) persistExternalTrack(externalTrack)
    if (externalTrack?.provider) void loadLyricsForTrack(externalTrack)
    if (id === currentId && audioRef.current) {
      if (autoplay) togglePlayback()
      return
    }
    autoplayRef.current = autoplay
    if (externalTrack && autoplay && audioRef.current && !needsPairing(externalTrack.src)) {
      const audio = audioRef.current
      audio.src = externalTrack.src
      audio.volume = volume
      audio.load()
      audio
        .play()
        .then(() => {
          setPlaying(true)
          setError('')
        })
        .catch(() => {
          setError('浏览器拦截了自动播放，请点击播放。')
        })
      autoplayRef.current = false
    }
    setCurrentId(id)
    if (!externalTrack?.provider && !sourceTracks.some((item) => item.id === id))
      setStored((value) => ({ ...value, lastId: id }))
    setQueue((items) => (items.includes(id) ? items : [id, ...items]))
  }

  function skip(direction) {
    const index = Math.max(0, queue.indexOf(currentId))
    const nextIndex = index + direction
    if (nextIndex >= 0 && nextIndex < queue.length) selectTrack(queue[nextIndex], true)
    else if (stored.repeat) {
      const next = queue[direction > 0 ? 0 : queue.length - 1]
      if (next) selectTrack(next, true)
    } else {
      const fallback =
        allTracks[
          (allTracks.findIndex((item) => item.id === currentId) + direction + allTracks.length) %
            allTracks.length
        ]
      if (fallback) selectTrack(fallback.id, true)
    }
  }

  function toggleFavorite(id = currentId) {
    const entry = onlineResults.find((track) => track.id === id)
    if (entry) persistExternalTrack(entry)
    setStored((value) => ({
      ...value,
      favorites: value.favorites.includes(id)
        ? value.favorites.filter((item) => item !== id)
        : [id, ...value.favorites],
    }))
  }

  function addToQueue(id, externalTrack = null) {
    if (externalTrack) persistExternalTrack(externalTrack)
    setQueue((items) => (items.includes(id) ? items : [...items, id]))
  }

  async function importFiles(event) {
    const files = [...(event.target.files || [])]
    if (!files.length) return
    const audioFiles = files.filter(
      (file) => file.type.startsWith('audio/') || /\.(mp3|wav|m4a|flac|ogg|aac)$/i.test(file.name),
    )
    const lyricFiles = files.filter((file) => /\.lrc$/i.test(file.name))
    const lyricMap = new Map()
    await Promise.all(
      lyricFiles.map(async (file) => {
        lyricMap.set(file.name.replace(/\.lrc$/i, '').toLowerCase(), await file.text())
      }),
    )
    if (!audioFiles.length) {
      setError('请选择音频文件。也可以同时选择同名 .lrc 文件导入歌词。')
      event.target.value = ''
      return
    }
    const imported = []
    let failedToPersist = false
    for (const [index, file] of audioFiles.entries()) {
      const id = `local-${typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : `${Date.now()}-${index}`}`
      const src = URL.createObjectURL(file)
      fileUrls.current.add(src)
      const title = file.name.replace(/\.[^.]+$/, '')
      const lrc = lyricMap.get(title.toLowerCase()) || ''
      const item = {
        id,
        title,
        artist: '本地文件',
        album: '本地音乐库',
        category: '本地',
        description: file.type || '音频文件',
        kind: 'music',
        source: '本机',
        src,
        blob: file,
        lrc,
        coverHue: (index * 48 + 286) % 360,
        lyrics: [['0:00', '本地音乐'], ...(lrc ? [] : [['0:06', '可在导入时选择同名 .lrc 歌词']])],
      }
      imported.push(item)
      try {
        await writeLocalMusic({ ...item, src: undefined })
      } catch {
        failedToPersist = true
      }
    }
    setLocalTracks((items) => [...items, ...imported])
    setQueue((items) => [...items, ...imported.map((item) => item.id)])
    setQuery('')
    setTab('library')
    selectTrack(imported[0].id, true)
    if (failedToPersist) setStorageNotice('部分音频仅在本页可用。请检查设备存储空间和站点权限。')
    event.target.value = ''
  }

  function addUrl() {
    const title = custom.title.trim()
    const url = custom.url.trim()
    if (!title || !url) return setError('请填写曲名和音频 URL。')
    if (!URL.canParse(url)) return setError('请输入有效的音频 URL。')
    const parsed = new URL(url)
    if (
      parsed.username ||
      parsed.password ||
      (parsed.protocol !== 'https:' && parsed.origin !== location.origin)
    )
      return setError('请使用不含账号和密码的 HTTPS 音频地址或同站地址。')
    const id = `url-${Date.now()}`
    const item = {
      id,
      title,
      artist: custom.artist.trim() || '自定义来源',
      album: '在线音频',
      category: '自定义',
      description: '用户提供的音频地址',
      kind: 'music',
      source: '用户 URL',
      src: url,
      coverHue: (Date.now() / 3) % 360,
      lrc: custom.lrc,
    }
    setStored((value) => ({ ...value, imported: [...value.imported, item], lastId: id }))
    setQueue((items) => [...items, id])
    setCurrentId(id)
    autoplayRef.current = true
    setCustom({ title: '', artist: '', url: '', lrc: '' })
    setShowAdd(false)
  }

  async function removeImported(item) {
    const { id } = item
    if (!window.confirm('从此设备的曲库移除《' + item.title + '》？原始文件会保留。')) return
    if (item.source === '本机') {
      try {
        await localMusicTransaction('readwrite', (store) => store.delete(id))
      } catch {
        setStorageNotice('无法从本地曲库移除文件，请检查站点存储权限。')
        return
      }
      setLocalTracks((items) => items.filter((entry) => entry.id !== id))
      fileUrls.current.delete(item.src)
      URL.revokeObjectURL(item.src)
    }
    setStored((value) => ({
      ...value,
      imported: value.imported.filter((entry) => entry.id !== id),
      lastId: value.lastId === id ? BUILTIN[0].id : value.lastId,
      favorites: value.favorites.filter((entry) => entry !== id),
    }))
    setQueue((items) => items.filter((entry) => entry !== id))
    if (id === currentId) selectTrack(BUILTIN[0].id, false)
  }

  return (
    <div className="mp-page">
      <div className="mp-shell" data-testid="music-player-workbench">
        <header className="mp-appbar">
          <button
            type="button"
            className="mp-brand"
            onClick={() => go('today')}
            title="返回 SoulStack 首页"
            aria-label="返回 SoulStack 首页"
          >
            <span className="mp-brand-mark">
              <Disc3 size={17} />
            </span>
            <span>folia</span>
          </button>
          <nav className="mp-main-tabs" aria-label="Folia 音乐空间">
            <button
              type="button"
              className="is-active"
              onClick={() => document.querySelector('.mp-appbar')?.scrollIntoView({ block: 'start' })}
            >
              正在播放
            </button>
            <button
              type="button"
              onClick={() =>
                document
                  .querySelector('.mp-library-card')
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
            >
              曲库
            </button>
            <button type="button" onClick={() => setStage(true)}>
              歌词舞台
            </button>
          </nav>
          <div className="mp-appbar-meta">
            <span className="mp-live-dot" /> 本地优先
            <button
              type="button"
              className="mp-appbar-icon"
              onClick={() => setShowSources(true)}
              aria-label="打开音源设置"
              title="连接 Navidrome、QQ 音乐或酷狗"
            >
              <Settings2 size={16} />
            </button>
          </div>
        </header>
        <audio
          ref={audioRef}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
          onEnded={() =>
            stored.repeat ? ((audioRef.current.currentTime = 0), audioRef.current.play()) : skip(1)
          }
          onError={() => setError('这首音频无法读取，请换一首或检查 URL。')}
        />
        <section className="mp-hero">
          <div className="mp-hero-copy">
            <span className="mp-eyebrow">
              <Radio size={14} /> {playbackLabel}
            </span>
            <h2>{track?.title || '选择一首音乐'}</h2>
            <p>
              {track?.artist || 'SoulStack Sessions'} · {track?.album || track?.category || '本地曲库'}
            </p>
            <div className="mp-hero-actions">
              <button type="button" className="mp-primary-button" onClick={togglePlayback}>
                {playing ? <Pause size={17} /> : <Play size={17} />} {playing ? '暂停' : '播放'}
              </button>
              <button
                type="button"
                className={'mp-ghost-button ' + (stored.favorites.includes(track?.id) ? 'is-liked' : '')}
                onClick={() => toggleFavorite()}
              >
                <Heart size={17} fill={stored.favorites.includes(track?.id) ? 'currentColor' : 'none'} /> 收藏
              </button>
              <button type="button" className="mp-ghost-button" onClick={() => setStage(true)}>
                <Maximize2 size={16} /> 歌词舞台
              </button>
              <button
                type="button"
                className="mp-ghost-button"
                onClick={matchLyrics}
                disabled={lyricsLoading}
              >
                <AudioLines size={16} /> {lyricsLoading ? '匹配中…' : '匹配歌词'}
              </button>
              <button
                type="button"
                className="mp-ghost-button"
                onClick={generateTheme}
                disabled={themeLoading}
              >
                <WandSparkles size={16} /> {themeLoading ? '生成中…' : 'AI 主题'}
              </button>
            </div>
          </div>
          <div className="mp-hero-art">
            <div className="mp-carousel" aria-label="当前播放与相邻曲目">
              {carouselTracks.map((item, index) => (
                <div
                  key={item.id}
                  className={`mp-carousel-card mp-carousel-card-${index} ${item.id === currentId ? 'is-current' : ''}`}
                  onClick={() => selectTrack(item.id, true)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      selectTrack(item.id, true)
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  aria-label={`播放 ${item.title}`}
                >
                  <Cover track={item} />
                  <span>{item.title}</span>
                </div>
              ))}
            </div>
            <Wave active={playing} />
          </div>
        </section>

        <section className="mp-playerbar">
          <button type="button" className="mp-icon-button" onClick={() => skip(-1)} aria-label="上一首">
            <SkipBack size={18} />
          </button>
          <button
            type="button"
            className="mp-round-play"
            onClick={togglePlayback}
            aria-label={playing ? '暂停' : '播放'}
          >
            {playing ? <Pause size={20} /> : <Play size={20} />}
          </button>
          <button type="button" className="mp-icon-button" onClick={() => skip(1)} aria-label="下一首">
            <SkipForward size={18} />
          </button>
          <div className="mp-progress-wrap">
            <span>{formatTime(currentTime)}</span>
            <input
              aria-label="播放进度"
              type="range"
              min="0"
              max={duration || 1}
              step="0.1"
              value={Math.min(currentTime, duration || 1)}
              onChange={(event) => {
                const value = Number(event.target.value)
                audioRef.current.currentTime = value
                setCurrentTime(value)
              }}
              style={{ '--mp-progress': `${progress}%` }}
            />
            <span>{formatTime(duration)}</span>
          </div>
          <button
            type="button"
            className={'mp-icon-button ' + (stored.repeat ? 'is-active' : '')}
            aria-label="单曲循环"
            onClick={() => setStored((value) => ({ ...value, repeat: !value.repeat }))}
          >
            <Repeat size={17} />
          </button>
          <Volume2 size={16} className="mp-volume-icon" />
          <input
            className="mp-volume"
            aria-label="音量"
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={volume}
            onChange={(event) => {
              const value = Number(event.target.value)
              setVolume(value)
              if (audioRef.current) audioRef.current.volume = value
            }}
          />
        </section>

        <div className="mp-grid">
          <section className="mp-library-card">
            <div className="mp-card-head">
              <div>
                <span className="mp-eyebrow">
                  <ListMusic size={14} /> LIBRARY
                </span>
                <h3>你的音乐库</h3>
              </div>
              <div className="mp-card-actions">
                <label className="mp-ghost-button mp-upload">
                  <Upload size={15} /> 导入文件
                  <input type="file" accept="audio/*,.lrc" multiple onChange={importFiles} />
                </label>
                <button type="button" className="mp-ghost-button" onClick={() => setShowAdd(true)}>
                  <Plus size={15} /> 添加 URL
                </button>
                <button type="button" className="mp-ghost-button" onClick={() => setShowSources(true)}>
                  <Settings2 size={15} /> 音源
                </button>
              </div>
            </div>
            <div className="mp-toolbar">
              <div className="mp-search">
                <Search size={15} />
                <input
                  aria-label="搜索曲库"
                  placeholder={
                    tab === 'online' ? '搜索歌曲或艺术家，获取 30 秒试听' : '搜索曲名、艺术家或风格'
                  }
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                {query && (
                  <button type="button" onClick={() => setQuery('')}>
                    <X size={14} />
                  </button>
                )}
              </div>
              <div className="mp-tabs">
                <button
                  type="button"
                  className={tab === 'library' ? 'is-active' : ''}
                  onClick={() => setTab('library')}
                >
                  全部 {allTracks.length}
                </button>
                <button
                  type="button"
                  className={tab === 'favorites' ? 'is-active' : ''}
                  onClick={() => setTab('favorites')}
                >
                  <Heart size={14} /> 收藏 {stored.favorites.length}
                </button>
                <button
                  type="button"
                  className={tab === 'online' ? 'is-active' : ''}
                  onClick={() => setTab('online')}
                >
                  <Radio size={14} /> iTunes
                </button>
                <button
                  type="button"
                  className={tab === 'navidrome' ? 'is-active' : ''}
                  onClick={() => setTab('navidrome')}
                >
                  Navidrome
                </button>
                <button
                  type="button"
                  className={tab === 'qq' ? 'is-active' : ''}
                  onClick={() => setTab('qq')}
                >
                  QQ
                </button>
                <button
                  type="button"
                  className={tab === 'kugou' ? 'is-active' : ''}
                  onClick={() => setTab('kugou')}
                >
                  酷狗
                </button>
              </div>
            </div>
            <div className="mp-track-list">
              {['online', 'navidrome', 'qq', 'kugou'].includes(tab) && onlineLoading && (
                <div className="mp-online-status">
                  <Radio size={16} /> 正在搜索音源…
                </div>
              )}
              {['online', 'navidrome', 'qq', 'kugou'].includes(tab) && onlineError && (
                <div className="mp-online-status is-error">{onlineError}</div>
              )}
              {(['online', 'navidrome', 'qq', 'kugou'].includes(tab) ? onlineResults : filteredTracks).map(
                (item) => (
                  <LibraryRow
                    key={item.id}
                    track={item}
                    active={item.id === currentId}
                    playing={playing}
                    favorite={stored.favorites.includes(item.id)}
                    onPlay={() => selectTrack(item.id, true, item)}
                    onFavorite={() => toggleFavorite(item.id)}
                    onQueue={() => addToQueue(item.id, item)}
                    onRemove={
                      item.source === '本机' || item.source === '用户 URL'
                        ? () => removeImported(item)
                        : undefined
                    }
                  />
                ),
              )}
              {['online', 'navidrome', 'qq', 'kugou'].includes(tab) && !query.trim() && (
                <div className="mp-empty">
                  <Radio size={24} />
                  <p>搜索音源</p>
                  <span>输入歌曲名或艺术家，获取歌曲列表。在线音源需要先连接。</span>
                </div>
              )}
              {['online', 'navidrome', 'qq', 'kugou'].includes(tab) &&
                query.trim().length > 1 &&
                !onlineLoading &&
                !onlineResults.length &&
                !onlineError && (
                  <div className="mp-empty">
                    <AudioLines size={24} />
                    <p>没有找到曲目</p>
                    <span>换一个关键词，或检查在线音源连接。</span>
                  </div>
                )}
              {!['online', 'navidrome', 'qq', 'kugou'].includes(tab) && !filteredTracks.length && (
                <div className="mp-empty">
                  <AudioLines size={24} />
                  <p>还没有匹配的音乐</p>
                  <span>导入本地音频，或添加你拥有使用权的音频 URL。</span>
                </div>
              )}
            </div>
          </section>

          <aside className="mp-side-column">
            <section className="mp-queue-card">
              <div className="mp-card-head">
                <div>
                  <span className="mp-eyebrow">
                    <ListMusic size={14} /> QUEUE
                  </span>
                  <h3>接下来播放</h3>
                </div>
                <span className="mp-count-pill">{queueTracks.length}</span>
              </div>
              <div className="mp-queue-list">
                {queueTracks.map((item, index) => (
                  <div
                    className={'mp-queue-row ' + (item.id === currentId ? 'is-current' : '')}
                    key={`${item.id}-${index}`}
                  >
                    <button
                      type="button"
                      aria-label={(item.id === currentId && playing ? '暂停' : '播放') + item.title}
                      onClick={() => selectTrack(item.id, true)}
                    >
                      {item.id === currentId && playing ? <Pause size={14} /> : <Play size={14} />}
                    </button>
                    <span>{item.title}</span>
                    <small>{item.id === currentId ? playbackLabel : item.category}</small>
                    <button
                      type="button"
                      className="mp-queue-remove"
                      aria-label={'移出队列 ' + item.title}
                      onClick={() => setQueue((items) => items.filter((id) => id !== item.id))}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
                {!queueTracks.length && <p className="mp-muted">从曲库加入下一首音乐。</p>}
              </div>
            </section>
            <section className="mp-note-card">
              <Sparkles size={17} />
              <div>
                <strong>沉浸式歌词</strong>
                <p>按 L 键或点击封面进入舞台。LRC 歌词会随播放时间自然滚动。</p>
              </div>
            </section>
            <section className="mp-source-card">
              <div className="mp-source-icon">
                <FileAudio size={18} />
              </div>
              <div>
                <strong>来源与隐私</strong>
                <p>
                  内置音频来自 SoulStack 专注曲库。本地文件保存在此设备。iTunes
                  提供试听，其他音源由你连接的服务提供。手动匹配歌词时可能发送曲名和歌手信息。
                </p>
              </div>
              <ExternalLink size={15} />
            </section>
          </aside>
        </div>
        {(error || storageNotice) && (
          <div className="mp-error" role="alert">
            {error || storageNotice}
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => {
                setError('')
                setStorageNotice('')
              }}
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
      {showAdd && (
        <div
          className="mp-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => event.target === event.currentTarget && setShowAdd(false)}
        >
          <form
            className="mp-add-modal"
            onSubmit={(event) => {
              event.preventDefault()
              addUrl()
            }}
          >
            <div className="mp-card-head">
              <div>
                <span className="mp-eyebrow">CUSTOM SOURCE</span>
                <h3>添加音频 URL</h3>
              </div>
              <button type="button" className="mp-icon-button" onClick={() => setShowAdd(false)}>
                <X size={18} />
              </button>
            </div>
            <label>
              曲名
              <input
                value={custom.title}
                onChange={(event) => setCustom((value) => ({ ...value, title: event.target.value }))}
                placeholder="例如：Late Night Walk"
              />
            </label>
            <label>
              艺术家
              <input
                value={custom.artist}
                onChange={(event) => setCustom((value) => ({ ...value, artist: event.target.value }))}
                placeholder="可选"
              />
            </label>
            <label>
              音频 URL
              <input
                type="url"
                value={custom.url}
                onChange={(event) => setCustom((value) => ({ ...value, url: event.target.value }))}
                placeholder="https://…/track.mp3"
              />
            </label>
            <label>
              LRC 歌词（可选）
              <textarea
                value={custom.lrc}
                onChange={(event) => setCustom((value) => ({ ...value, lrc: event.target.value }))}
                placeholder="[00:12.00]第一句歌词"
                rows="5"
              />
            </label>
            <div className="mp-modal-actions">
              <button type="button" className="mp-ghost-button" onClick={() => setShowAdd(false)}>
                取消
              </button>
              <button type="submit" className="mp-primary-button">
                <Plus size={16} /> 添加并播放
              </button>
            </div>
          </form>
        </div>
      )}
      {showSources && (
        <MusicSourceDialog initialProvider={tab} onConnect={connect} onClose={() => setShowSources(false)} />
      )}
      {stage && typeof document !== 'undefined'
        ? createPortal(
            <LyricsStage
              track={track}
              currentTime={currentTime}
              duration={duration}
              playing={playing}
              onClose={() => setStage(false)}
              onToggle={togglePlayback}
              onPrev={() => skip(-1)}
              onNext={() => skip(1)}
              onSeek={(value) => {
                if (audioRef.current) audioRef.current.currentTime = value
                setCurrentTime(value)
              }}
              theme={theme}
            />,
            document.body,
          )
        : null}
    </div>
  )
}
