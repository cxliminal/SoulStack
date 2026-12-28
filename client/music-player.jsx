import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AudioLines,
  Disc3,
  ExternalLink,
  FileAudio,
  Heart,
  ListMusic,
  LoaderCircle,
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
import { api, go } from './common'
import { isLyricFile, isVideoFile, lyricFileTypes, readLyricFile, videoFileTypes } from './music-lyrics.mjs'
import { LyricsStage } from './music-stage'
import { useStageSpectrum } from './music-stage-audio.mjs'
import { MusicSourceDialog } from './music-source-dialog'
import './music-player.css'
import { QQPlaylists } from './music-playlists'
import { useQQPlaylists } from './use-qq-playlists'
import { useMusicLogins } from './use-music-logins'

const STORAGE_KEY = 'soulstack.music-player.v1'
const LOCAL_DB = 'soulstack-music-library'
const LOCAL_STORE = 'tracks'
const sourceLabels = { qq: 'QQ 音乐', kugou: '酷狗音乐', navidrome: 'Navidrome' }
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
          track.source === '本机' ? (({ src: _src, ...rest }) => rest)(track) : track,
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

function isDirectQQ(track) {
  return track?.provider === 'qq' && track.id === 'qq-' + track.providerId
}

function playbackSrc(track, play) {
  if (play === null) return ''
  if (!isDirectQQ(track)) return track?.src
  return track.src + '?play=' + play
}

const qqFailures = {
  membership: '这首歌可能需要 QQ 音乐会员，当前没有可用的试听片段。',
  region: '这首歌可能在当前地区不可用。',
  removed: '这首歌可能已从 QQ 音乐下架。',
  unavailable: 'QQ 音乐暂未提供这首歌的整曲或试听，可稍后重试。',
  busy: 'QQ 音乐请求过于频繁，请稍后再试。',
  timeout: 'QQ 音乐响应超时，请稍后重试。',
  network: '暂时无法读取 QQ 音乐音频，请检查网络后重试。',
  expired: 'QQ 音乐登录已失效，请重新连接。',
}

function PlayIcon({ loading, playing, size }) {
  if (loading) return <LoaderCircle className="mp-loading-icon" size={size} />
  return playing ? <Pause size={size} /> : <Play size={size} />
}

function usePairedMedia(src, byteLimit, attempt, replay) {
  const [loaded, setLoaded] = useState(null)
  const paired = needsPairing(src)
  useEffect(() => {
    if (!paired) return
    const controller = new AbortController()
    let temporary
    async function load() {
      const cache = replay?.current
      const key = src.split('?')[0]
      const saved = cache?.get(key)
      // The Mac still checks the pairing and source grant before the phone
      // reuses a Blob. A matching revision costs a bodyless response.
      const response = await fetch(src, {
        signal: controller.signal,
        cache: 'no-store',
        headers: saved ? { 'X-Folia-Replay': saved.token } : undefined,
      })
      if (controller.signal.aborted) return
      const token = response.headers.get('x-folia-replay')
      cache?.delete(key)
      if (response.status === 204 && saved && token === saved.token) {
        cache.set(key, saved)
        return saved.blob
      }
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
      const blob = new Blob(chunks, { type: response.headers.get('Content-Type') || '' })
      if (cache && token && length && length === Number(response.headers.get('content-length'))) {
        // Hold at most one mobile download budget across all recent songs.
        let used = length
        for (const item of cache.values()) used += item.blob.size
        while (used > byteLimit || cache.size >= 32) {
          const oldest = cache.keys().next().value
          used -= cache.get(oldest).blob.size
          cache.delete(oldest)
        }
        cache.set(key, { token, blob })
      }
      return blob
    }
    setLoaded(null)
    load()
      .then((blob) => {
        if (controller.signal.aborted) return
        temporary = URL.createObjectURL(blob)
        setLoaded({ src, attempt, value: temporary })
      })
      .catch((error) => {
        if (controller.signal.aborted) return
        controller.abort()
        setLoaded({ src, attempt, error: error.message || '读取失败' })
      })
    return () => {
      controller.abort()
      if (temporary) URL.revokeObjectURL(temporary)
    }
  }, [src, paired, byteLimit, attempt, replay])
  if (!paired) return { value: src }
  return loaded?.src === src && loaded.attempt === attempt ? loaded : { loading: true }
}

function PlaylistCover({ src }) {
  const image = usePairedMedia(src, 8 * 1024 * 1024)
  const [failed, setFailed] = useState(null)
  return image.value && failed !== image.value ? (
    <img src={image.value} alt="" loading="lazy" onError={() => setFailed(image.value)} />
  ) : null
}

function Cover({ track }) {
  const cover = usePairedMedia(track?.artworkUrl, 8 * 1024 * 1024)
  const [failed, setFailed] = useState(null)
  return (
    <span className="mp-cover" style={{ '--mp-hue': track?.coverHue ?? 205 }} aria-hidden="true">
      {cover.value && failed !== cover.value ? (
        <img className="mp-cover-image" src={cover.value} alt="" onError={() => setFailed(cover.value)} />
      ) : (
        <>
          <span className="mp-cover-glow" />
          <Disc3 size={42} strokeWidth={1.35} />
          <span className="mp-cover-ring" />
        </>
      )}
    </span>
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

function LibraryRow({
  track,
  active,
  playing,
  loading,
  preview,
  favorite,
  onPlay,
  onFavorite,
  onQueue,
  onRemove,
  position,
}) {
  return (
    <article className={'mp-track-row ' + (active ? 'is-current' : '')}>
      <button
        type="button"
        className="mp-track-play"
        onClick={onPlay}
        aria-label={active && loading ? '取消载入' : active && playing ? '暂停' : '播放'}
      >
        <PlayIcon loading={active && loading} playing={active && playing} size={17} />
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
      ) : position ? (
        <span className="mp-track-position">{position}</span>
      ) : (
        <div className="mp-row-art" style={{ '--mp-hue': track.coverHue ?? 205 }}>
          <Music2 size={18} />
        </div>
      )}
      <button type="button" className="mp-track-main" onClick={onPlay}>
        <strong>{track.title}</strong>
        <span>
          {active && preview && <b className="mp-preview">试听</b>}
          {track.artist || '本地音乐'} ·{' '}
          {(position && track.album) || track.category || track.album || '自定义来源'}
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

export function MusicPlayerPage() {
  const [stored, setStored] = usePersistedMusic()
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState('library')
  const [visibleSourceSongs, setVisibleSourceSongs] = useState(80)
  const [queueLimit, setQueueLimit] = useState(80)
  const libraryCard = useRef(null)
  useEffect(() => {
    setVisibleSourceSongs(80)
    const list = libraryCard.current?.querySelector('.mp-track-list')
    if (list) list.scrollTop = 0
  }, [tab, query])
  const [onlineResults, setOnlineResults] = useState([])
  const [onlineLoading, setOnlineLoading] = useState(false)
  const [onlineError, setOnlineError] = useState('')
  const logins = useMusicLogins(dropConnection)
  const { sessions } = logins
  const [showSources, setShowSources] = useState(false)
  const [sourceTracks, setSourceTracks] = useState([])
  const activeSession = sessions[tab]
  const needsLogin = Object.hasOwn(sourceLabels, tab) && !activeSession
  const selectSource = (provider) => {
    if (provider === 'qq') setQuery('')
    setTab(provider)
    if (!sessions[provider]) setShowSources(true)
  }
  const [theme, setTheme] = useState(null)
  const [themeLoading, setThemeLoading] = useState(false)
  const [lyricsLoading, setLyricsLoading] = useState(false)
  const [stage, setStage] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [custom, setCustom] = useState({ title: '', artist: '', url: '', lrc: '' })
  const [queue, setQueue] = useState(() => [stored.lastId || BUILTIN[0]?.id])
  const [currentId, setCurrentId] = useState(stored.lastId || BUILTIN[0]?.id)
  const [transport, setTransport] = useState('paused')
  const playing = transport === 'playing'
  const [play, setPlay] = useState('')
  const [outcome, setOutcome] = useState('')
  const [playInfo, setPlayInfo] = useState(null)
  const playSequence = useRef(0)
  const [volume, setVolume] = useState(0.78)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [error, setError] = useState('')
  const [storageNotice, setStorageNotice] = useState('')
  const audioRef = useRef(null)
  const bindMedia = useCallback((element) => {
    audioRef.current = element
    return () => {
      element.pause()
      audioRef.current = null
    }
  }, [])
  const [builtinLyrics, setBuiltinLyrics] = useState({})
  const autoplayRef = useRef(false)
  const fileUrls = useRef(new Set())
  const [localTracks, setLocalTracks] = useState([])
  const libraryLimit = BUILTIN.length + localTracks.length + stored.imported.length + visibleSourceSongs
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
  const expired = useEffectEvent(async (provider, id) => {
    if (sessions[provider] !== id) return
    const restored = await logins.restore()
    if (!restored || restored[provider]) return
    if (provider === tab || (provider === 'qq' && tab === 'playlists')) setShowSources(true)
  })
  const qq = useQQPlaylists(sessions.qq, tab === 'qq' || tab === 'playlists', expired)
  const showQQ = tab === 'qq' && activeSession && qq.supported !== false
  const browsingPlaylists = tab === 'playlists' || (showQQ && query.trim().length < 2)
  const allTracks = useMemo(() => {
    const unique = new Map()
    for (const list of qq.saved) {
      for (const song of list.tracks) if (!unique.has(song.id)) unique.set(song.id, song)
    }
    // Individual playback entries may already carry user-selected lyrics.
    for (const song of sourceTracks) unique.set(song.id, song)
    return [...BUILTIN, ...localTracks, ...stored.imported, ...unique.values()]
  }, [localTracks, stored.imported, sourceTracks, qq.saved])
  const catalog = useMemo(() => {
    const index = new Map(allTracks.map((song) => [song.id, song]))
    for (const song of onlineResults) if (!index.has(song.id)) index.set(song.id, song)
    return index
  }, [allTracks, onlineResults])
  const selected = catalog.get(currentId) || allTracks[0]
  const track = useMemo(
    () => (builtinLyrics[selected?.id] ? { ...selected, lrc: builtinLyrics[selected.id] } : selected),
    [selected, builtinLyrics],
  )
  const video = track?.kind === 'video'
  const mediaKey = video ? 'video' : /^https?:/i.test(track?.src) ? 'remote' : 'audio'
  const analyser = useStageSpectrum(audioRef, stage, mediaKey, track?.id)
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
  const queueTracks = useMemo(() => queue.map((id) => catalog.get(id)).filter(Boolean), [queue, catalog])
  const queueStart = Math.max(0, queueTracks.findIndex((song) => song.id === currentId) - queueLimit + 1)
  const carouselTracks = useMemo(() => {
    const candidates = [track, ...queueTracks.slice(0, 5), ...allTracks.slice(0, 5)]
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
  const pairedTracks = useRef(new Map())
  const playback = usePairedMedia(playbackSrc(track, play), 96 * 1024 * 1024, play, pairedTracks)
  const loading = transport === 'loading' || playback.loading
  const failed = outcome === 'failed' || Boolean(playback.error)
  const preview = !failed && playInfo?.preview === true
  const playbackLabel = loading ? '正在载入' : failed ? '播放失败' : playing ? '正在播放' : '当前曲目'
  const playAction = loading ? '取消载入' : playing ? '暂停' : '播放'
  const qqPlay = isDirectQQ(track) ? play : ''

  // Read the status of this exact request only. Native media errors don't
  // include the reason, and a late reply must never label the next song.
  useEffect(() => {
    if (!qqPlay || (!outcome && !failed)) return
    const controller = new AbortController()
    const data = { sessionId: track.sessionId, trackId: track.providerId, play: qqPlay }
    api('music/source/playback', data, { signal: controller.signal })
      .catch((err) => ({ reason: err.status === 401 ? 'expired' : 'network' }))
      .then((info) => {
        if (controller.signal.aborted) return
        setPlayInfo(info)
        if (!failed) return
        setError(qqFailures[info.reason] || playback.error || '音频未能播放，请重试或换一首。')
        if (info.reason === 'expired') expired('qq', data.sessionId)
      })
    return () => controller.abort()
  }, [qqPlay, outcome, failed, track?.sessionId, track?.providerId, playback.error])

  function dropConnection(provider, previous) {
    for (const key of pairedTracks.current.keys()) {
      if (key.includes('/stream/' + previous + '/')) pairedTracks.current.delete(key)
    }
    const ids = new Set(allTracks.filter((song) => song.sessionId === previous).map((song) => song.id))
    setStored((old) => ({ ...old, favorites: old.favorites.filter((id) => !ids.has(id)) }))
    if (provider === 'qq' && tab === 'playlists') setTab('qq')
    setSourceTracks((tracks) => tracks.filter((song) => song.sessionId !== previous))
    setQueue((items) => items.filter((id) => !ids.has(id)))
    if (track?.sessionId === previous) selectTrack(BUILTIN[0].id, false)
  }

  useEffect(() => {
    // A restored tab can outlive the local server's in-memory session.
    if (!activeSession || query.trim().length >= 2) return
    const controller = new AbortController()
    api('music/source/status', { sessionId: activeSession }, { signal: controller.signal }).catch((err) => {
      if (!controller.signal.aborted && err.status === 401) expired(tab, activeSession)
    })
    return () => controller.abort()
  }, [tab, activeSession, query])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio || !track) return
    if (!playback.value) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      setTransport('paused')
      setDuration(0)
      setCurrentTime(0)
      if (playback.error) autoplayRef.current = false
      setError(qqPlay ? '' : playback.error || '')
      return
    }
    const targetSrc = new URL(playback.value, document.baseURI).href
    if (audio.src !== targetSrc) {
      setTransport('paused')
      audio.src = playback.value
      audio.load()
    }
    setCurrentTime(0)
    setDuration(0)
    setError('')
    if (autoplayRef.current) startMedia(audio)
    autoplayRef.current = false
  }, [currentId, playback.value, playback.error, qqPlay])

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
      media.setActionHandler('play', () => {
        if (!playing && !loading) togglePlayback()
      })
      media.setActionHandler('pause', () => audioRef.current?.pause())
      media.setActionHandler('previoustrack', () => skip(-1))
      media.setActionHandler('nexttrack', () => skip(1))
      media.setActionHandler('seekto', (event) => {
        if (audioRef.current && Number.isFinite(event.seekTime)) audioRef.current.currentTime = event.seekTime
      })
    } catch {}
  }, [track, playing, loading, failed, currentTime, duration])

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

  function startMedia(audio) {
    const sequence = ++playSequence.current
    setTransport('loading')
    setError('')
    // 'play' only means playback was requested. 'playing' below is the
    // first event confirming that the browser can actually play this file.
    audio.play().catch((err) => {
      if (sequence !== playSequence.current || audio !== audioRef.current || err.name === 'AbortError') return
      setTransport('paused')
      if (err.name === 'NotAllowedError') setError('浏览器拦截了自动播放，请点击播放。')
      else if (!audio.error) setError('播放未能开始，请再试一次。')
    })
  }

  function togglePlayback() {
    const audio = audioRef.current
    if (!audio || !track) return
    if (play === null || (failed && (qqPlay || needsPairing(track.src)))) {
      beginTrack(track, true)
      return
    }
    if (loading && !outcome) {
      ++playSequence.current
      autoplayRef.current = false
      setPlay(null)
      setTransport('paused')
      return
    }
    if (failed) {
      setOutcome('')
      audio.load()
    }
    if (audio.paused) {
      if (video) setStage(true)
      startMedia(audio)
    } else {
      audio.pause()
      setTransport('paused')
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
        if (controller.signal.aborted) return
        if (response.status === 401 && isProvider) return expired(tab, activeSession)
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

  function updateLyrics(id, lrc, translation = '') {
    if (BUILTIN.some((item) => item.id === id)) {
      setBuiltinLyrics((current) => ({ ...current, [id]: lrc }))
      return
    }
    const update = (items) => items.map((entry) => (entry.id === id ? { ...entry, lrc, translation } : entry))
    setOnlineResults(update)
    setSourceTracks(update)
    setLocalTracks(update)
    const localTrack = localTracks.find((entry) => entry.id === id)
    if (localTrack)
      void writeLocalMusic({ ...localTrack, src: undefined, lrc, translation }).catch(() =>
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
        updateLyrics(item.id, payload.lrc, payload.translation)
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
    if (!item) return
    if (item.provider) {
      setSourceTracks((items) => (items.some((entry) => entry.id === item.id) ? items : [...items, item]))
      return
    }
    if (allTracks.some((entry) => entry.id === item.id)) return
    setStored((value) => ({ ...value, imported: [...value.imported, item], lastId: item.id }))
  }

  function beginTrack(next, autoplay) {
    ++playSequence.current
    const attempt =
      isDirectQQ(next) || needsPairing(next?.src) ? crypto.getRandomValues(new Uint32Array(2)).join('-') : ''
    setPlay(attempt)
    setOutcome('')
    setPlayInfo(null)
    setError('')
    setTransport('paused')
    setCurrentTime(0)
    setDuration(0)
    autoplayRef.current = autoplay
    if (autoplay && next?.kind === 'video') setStage(true)
    const src = playbackSrc(next, attempt)
    const sameElement = !video && next?.kind !== 'video' && (mediaKey === 'remote') === /^https?:/i.test(src)
    // Call play within the click for WebKit. Paired devices must wait for
    // their authenticated blob, and a video has its own element.
    if (src && autoplay && sameElement && audioRef.current && !needsPairing(src)) {
      const audio = audioRef.current
      audio.src = src
      audio.volume = volume
      audio.load()
      startMedia(audio)
      autoplayRef.current = false
    }
  }

  function selectTrack(id, autoplay = true, externalTrack = null) {
    const next = catalog.get(id) || externalTrack
    if (externalTrack) persistExternalTrack(externalTrack)
    if (next?.provider && !next.lrc && id !== currentId) void loadLyricsForTrack(next)
    if (id === currentId && audioRef.current) {
      if (autoplay) togglePlayback()
      return
    }
    beginTrack(next, autoplay)
    setCurrentId(id)
    if (!next?.provider) setStored((value) => ({ ...value, lastId: id }))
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

  function toggleFavorite(id = currentId, item = null) {
    const entry = item || onlineResults.find((track) => track.id === id)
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

  function queuePlaylist(tracks, playNow = false) {
    if (!tracks.length) return
    setSourceTracks((items) => {
      const previous = new Set(items.map((song) => song.id))
      return [...items, ...tracks.filter((song) => !previous.has(song.id))]
    })
    const ids = tracks.map((song) => song.id)
    if (!playNow) {
      setQueue((items) => [...new Set([...items, ...ids])])
      return
    }
    setQueue(ids)
    setQueueLimit(80)
    if (ids[0] !== currentId || audioRef.current?.paused) selectTrack(ids[0], true, tracks[0])
  }

  function showPlaylists(saved = false) {
    if (saved && !sessions.qq) return selectSource('qq')
    setQuery('')
    setTab(saved ? 'playlists' : 'qq')
    setShowSources(false)
    requestAnimationFrame(() => libraryCard.current?.scrollIntoView({ block: 'start' }))
  }

  function renderTrack(item) {
    return (
      <LibraryRow
        key={item.id}
        track={item}
        position={browsingPlaylists ? item.position : null}
        active={item.id === currentId}
        playing={playing}
        loading={loading}
        preview={preview}
        favorite={stored.favorites.includes(item.id)}
        onPlay={() => selectTrack(item.id, true, item)}
        onFavorite={() => toggleFavorite(item.id, item)}
        onQueue={() => addToQueue(item.id, item)}
        onRemove={
          item.source === '本机' || item.source === '用户 URL' ? () => removeImported(item) : undefined
        }
      />
    )
  }

  async function importFiles(event) {
    const files = [...(event.target.files || [])]
    if (!files.length) return
    const mediaFiles = files.filter(
      (file) =>
        isVideoFile(file) ||
        file.type.startsWith('audio/') ||
        /\.(mp3|wav|m4a|flac|ogg|aac)$/i.test(file.name),
    )
    const lyricFiles = files.filter(isLyricFile)
    const lyricMap = new Map()
    event.target.value = ''
    try {
      for (const file of lyricFiles) {
        lyricMap.set(file.name.replace(/\.[^.]+$/, '').toLowerCase(), await readLyricFile(file))
      }
    } catch (error) {
      setError(error.message)
      return
    }
    if (!mediaFiles.length) {
      if (lyricFiles.length === 1 && track) {
        updateLyrics(track.id, lyricMap.values().next().value)
        setStage(true)
      } else setError('请选择音频或视频及同名歌词，或单独选择一份歌词用于当前曲目。')
      return
    }
    const imported = []
    let failedToPersist = false
    for (const [index, file] of mediaFiles.entries()) {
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
        description: file.type || (isVideoFile(file) ? '视频文件' : '音频文件'),
        kind: isVideoFile(file) ? 'video' : 'music',
        source: '本机',
        src,
        blob: file,
        lrc,
        coverHue: (index * 48 + 286) % 360,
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
    if (imported[0].kind === 'video') setStage(true)
    if (failedToPersist) setStorageNotice('部分文件仅在本页可用。请检查设备存储空间和站点权限。')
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
    beginTrack(item, true)
    setCurrentId(id)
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

  const mediaProps = {
    ref: bindMedia,
    preload: 'metadata',
    onPlaying: ({ currentTarget: media }) => {
      if (media !== audioRef.current || media.paused || media.error) return
      setTransport('playing')
    },
    onWaiting: ({ currentTarget: media }) => {
      if (media !== audioRef.current || media.paused || media.error) return
      setTransport('loading')
    },
    onPause: ({ currentTarget: media }) => {
      if (media !== audioRef.current || !media.paused) return
      setTransport('paused')
    },
    onTimeUpdate: (event) => setCurrentTime(event.currentTarget.currentTime),
    onLoadedMetadata: ({ currentTarget: media }) => {
      if (media !== audioRef.current || media.error || !media.readyState) return
      setDuration(Number.isFinite(media.duration) ? media.duration : 0)
      setOutcome('loaded')
    },
    onEnded: () =>
      stored.repeat ? ((audioRef.current.currentTime = 0), startMedia(audioRef.current)) : skip(1),
    onError: ({ currentTarget: media }) => {
      if (media !== audioRef.current || !media.error || !media.getAttribute('src')) return
      media.pause()
      setTransport('paused')
      setOutcome('failed')
      if (!qqPlay)
        setError(video ? '无法播放这个视频，请检查视频格式。' : '这首音频无法读取，请换一首或检查来源。')
    },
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
            aria-label="Folia，返回 SoulStack 首页"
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
        {!video && <audio key={mediaKey} {...mediaProps} />}
        <section className="mp-hero">
          <div className="mp-hero-copy">
            <span className="mp-eyebrow">
              <Radio size={14} /> {playbackLabel}
              {preview && ' · QQ 音乐试听'}
              {!failed && playInfo?.cached && <span>· 来自缓存</span>}
            </span>
            <h2>{track?.title || '选择一首音乐'}</h2>
            <p>
              {track?.artist || 'SoulStack Sessions'} · {track?.album || track?.category || '本地曲库'}
            </p>
            <div className="mp-hero-actions">
              <button type="button" className="mp-primary-button" onClick={togglePlayback}>
                <PlayIcon loading={loading} playing={playing} size={17} /> {playAction}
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
                <button
                  key={item.id}
                  type="button"
                  className={`mp-carousel-card mp-carousel-card-${index} ${item.id === currentId ? 'is-current' : ''}`}
                  onClick={() => selectTrack(item.id, true)}
                  aria-label={`播放 ${item.title}`}
                  aria-current={item.id === currentId ? 'true' : undefined}
                >
                  <Cover track={item} />
                  <span className="mp-carousel-title">{item.title}</span>
                </button>
              ))}
            </div>
            <Wave active={playing} />
          </div>
        </section>

        <section className="mp-playerbar">
          <button type="button" className="mp-icon-button" onClick={() => skip(-1)} aria-label="上一首">
            <SkipBack size={18} />
          </button>
          <button type="button" className="mp-round-play" onClick={togglePlayback} aria-label={playAction}>
            <PlayIcon loading={loading} playing={playing} size={20} />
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
              disabled={!duration}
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
          <section className="mp-library-card" ref={libraryCard}>
            <div className="mp-card-head">
              <div>
                <span className="mp-eyebrow">
                  <ListMusic size={14} /> LIBRARY
                </span>
                <h3>你的音乐库</h3>
              </div>
              <div className="mp-card-actions">
                <label
                  className="mp-ghost-button mp-upload"
                  title="导入本机音频、视频和同名歌词，或单独为当前曲目导入歌词"
                >
                  <Upload size={15} /> 导入文件
                  <input
                    type="file"
                    aria-label="导入音频、视频或歌词"
                    accept={['audio/*', videoFileTypes, lyricFileTypes].join(',')}
                    multiple
                    onChange={importFiles}
                  />
                </label>
                <button type="button" className="mp-ghost-button" onClick={() => setShowAdd(true)}>
                  <Plus size={15} /> 添加 URL
                </button>
                <button
                  type="button"
                  className="mp-ghost-button"
                  disabled={!logins.ready}
                  onClick={() => setShowSources(true)}
                >
                  <Settings2 size={15} /> 音源
                </button>
              </div>
            </div>
            {logins.error && (
              <div className="mp-shelf-status is-error" role="alert">
                <span>{logins.error}</span>
                <button type="button" onClick={() => logins.restore()}>
                  重试
                </button>
              </div>
            )}
            <div className="mp-toolbar">
              <div className="mp-search">
                <Search size={15} />
                <input
                  aria-label="搜索曲库"
                  placeholder={
                    tab === 'playlists'
                      ? '搜索已导入歌单'
                      : showQQ
                        ? '搜索 QQ 音乐歌曲或歌手'
                        : tab === 'online'
                          ? '搜索歌曲或艺术家，获取 30 秒试听'
                          : '搜索曲名、艺术家或风格'
                  }
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                {query && (
                  <button type="button" aria-label="清空曲库搜索" onClick={() => setQuery('')}>
                    <X size={14} />
                  </button>
                )}
              </div>
              <div className="mp-tabs">
                <div className="mp-tab-set">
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
                  {qq.supported !== false && (
                    <button
                      type="button"
                      className={tab === 'playlists' ? 'is-active' : ''}
                      disabled={!logins.ready}
                      onClick={() => showPlaylists(true)}
                    >
                      <ListMusic size={14} /> 歌单{qq.saved.length ? ' ' + qq.saved.length : ''}
                    </button>
                  )}
                </div>
                <div className="mp-tab-set">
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
                    disabled={!logins.ready}
                    onClick={() => selectSource('navidrome')}
                  >
                    Navidrome
                  </button>
                  <button
                    type="button"
                    className={tab === 'qq' ? 'is-active' : ''}
                    disabled={!logins.ready}
                    onClick={() => selectSource('qq')}
                  >
                    QQ 音乐
                  </button>
                  <button
                    type="button"
                    className={tab === 'kugou' ? 'is-active' : ''}
                    disabled={!logins.ready}
                    onClick={() => selectSource('kugou')}
                  >
                    酷狗
                  </button>
                </div>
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
              {browsingPlaylists ? (
                <QQPlaylists
                  key={tab + '-' + sessions.qq}
                  library={qq}
                  savedOnly={tab === 'playlists'}
                  query={query}
                  openQQ={() => showPlaylists()}
                  openSaved={() => showPlaylists(true)}
                  onPlayAll={(songs) => queuePlaylist(songs, true)}
                  onQueueAll={queuePlaylist}
                  cover={PlaylistCover}
                  renderTrack={renderTrack}
                />
              ) : ['online', 'navidrome', 'qq', 'kugou'].includes(tab) ? (
                <>
                  {showQQ && (
                    <button type="button" className="mp-shelf-return" onClick={() => setQuery('')}>
                      <ListMusic size={15} /> 返回我的歌单
                    </button>
                  )}
                  {onlineResults.map(renderTrack)}
                </>
              ) : (
                <>
                  {filteredTracks.slice(0, libraryLimit).map(renderTrack)}
                  {filteredTracks.length > libraryLimit && (
                    <button
                      type="button"
                      className="mp-shelf-more"
                      onClick={() => setVisibleSourceSongs((n) => n + 100)}
                    >
                      显示更多曲目 · {libraryLimit} / {filteredTracks.length}
                    </button>
                  )}
                </>
              )}
              {needsLogin && (
                <div className="mp-empty">
                  <p>{sourceLabels[tab]}</p>
                  <button type="button" className="mp-primary-button" onClick={() => setShowSources(true)}>
                    {tab === 'navidrome' ? '连接音乐库' : '扫码登录'}
                  </button>
                </div>
              )}
              {!browsingPlaylists && (tab === 'online' || activeSession) && query.trim().length < 2 && (
                <div className="mp-empty">
                  <Radio size={24} />
                  <p>{activeSession ? sourceLabels[tab] + '已连接' : '搜索 iTunes 试听'}</p>
                  <span>输入至少两个字，搜索歌曲或艺术家。</span>
                </div>
              )}
              {['online', 'navidrome', 'qq', 'kugou'].includes(tab) &&
                !needsLogin &&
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
              {!['online', 'navidrome', 'qq', 'kugou', 'playlists'].includes(tab) &&
                !filteredTracks.length && (
                  <div className="mp-empty">
                    <AudioLines size={24} />
                    <p>还没有匹配的音乐</p>
                    <span>可一同导入本地音频、视频与同名歌词，也可添加你有权使用的音频 URL。</span>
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
                {queueStart > 0 && (
                  <button
                    type="button"
                    className="mp-shelf-more"
                    onClick={() => setQueueLimit((n) => n + 100)}
                  >
                    显示之前的曲目
                  </button>
                )}
                {queueTracks.slice(queueStart, queueStart + queueLimit).map((item, index) => (
                  <div
                    className={'mp-queue-row ' + (item.id === currentId ? 'is-current' : '')}
                    key={`${item.id}-${index}`}
                  >
                    <button
                      type="button"
                      aria-label={(item.id === currentId ? playAction : '播放') + item.title}
                      onClick={() => selectTrack(item.id, true)}
                    >
                      <PlayIcon
                        loading={item.id === currentId && loading}
                        playing={item.id === currentId && playing}
                        size={14}
                      />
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
                {queueTracks.length > queueStart + queueLimit && (
                  <button
                    type="button"
                    className="mp-shelf-more"
                    onClick={() => setQueueLimit((n) => n + 100)}
                  >
                    显示更多队列曲目
                  </button>
                )}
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
            <span>{error || storageNotice}</span>
            {error && failed && qqPlay && (
              <button type="button" className="mp-retry" onClick={togglePlayback}>
                重试
              </button>
            )}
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
      {showSources && logins.ready && (
        <MusicSourceDialog
          initialProvider={tab}
          sessions={sessions}
          connections={logins.connections}
          onShowPlaylists={qq.supported ? () => showPlaylists() : undefined}
          onConnect={(connection) => {
            const { provider } = connection
            logins.connect(connection)
            if (provider === 'qq') return showPlaylists()
            setTab(provider)
            setShowSources(false)
          }}
          onDisconnect={async (provider) => {
            await logins.disconnect(provider)
            setShowSources(false)
          }}
          onClose={() => setShowSources(false)}
        />
      )}
      {(stage || video) && typeof document !== 'undefined'
        ? createPortal(
            <LyricsStage
              open={stage}
              videoProps={video ? mediaProps : null}
              mediaRef={audioRef}
              analyser={analyser}
              formatTime={formatTime}
              onLyrics={(text) => updateLyrics(track.id, text)}
              track={track}
              currentTime={currentTime}
              duration={duration}
              playing={playing}
              loading={loading}
              preview={preview}
              playbackError={failed ? error : ''}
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
