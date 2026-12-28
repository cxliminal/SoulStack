import React, { useState, useEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import {
  AudioLines,
  Check,
  ChevronRight,
  CloudRain,
  Disc3,
  Guitar,
  Headphones,
  Heart,
  Leaf,
  Music2,
  Orbit,
  Pause,
  Piano,
  Play,
  Search,
  SkipForward,
  SkipBack,
  SlidersHorizontal,
  TrainFront,
  Volume2,
  VolumeX,
  Waves,
  X,
} from 'lucide-react'
import { mixes, music, nextTrack, playModes, trackFor, tracks } from '../shared/focus-library.mjs'
import { listen, snapshot, stopPreview, subscribe, updateAudio } from './focus-audio.mjs'
import './focus-music.css'

const groups = {
  music: ['音乐', music],
  ambience: ['环境声', tracks.filter((t) => t.kind === 'ambience')],
  mixes: ['混音', mixes],
}
const icons = {
  钢琴独奏: Piano,
  古典钢琴: Piano,
  指弹吉他: Guitar,
  雨声: CloudRain,
  山野: Leaf,
  水岸: Waves,
  旅途: TrainFront,
  纯噪音: AudioLines,
  太空氛围: Orbit,
  'Lo-fi 节拍': Disc3,
  室内: Headphones,
}
const categories = [...new Set(tracks.map((t) => t.category))]
const titles = { music: '音乐', ambience: '环境声' }
const mixTitle = (p) => [trackFor(p.music)?.title, trackFor(p.ambience)?.title].filter(Boolean).join(' + ')

function Tool({ label, children, ...props }) {
  return (
    <button type="button" className="fm-tool" aria-label={label} title={label} {...props}>
      {children}
    </button>
  )
}

function status(state, session) {
  if (state.error) return state.error
  if (state.recording) return '录音中，已静音'
  if (!state.prefs.enabled) return '已关闭'
  if (state.loading) return '正在生成环境声'
  if (!session) return state.preview ? '试听中' : '专注时播放'
  if (!state.owner) return '点播放在此窗口收听'
  if (session.status !== 'running' || Date.parse(session.phaseEndsAt) <= Date.now()) return '随计时暂停'
  if (session.phase !== 'focus' && !state.prefs.breaks) return '休息时暂停'
  return '播放中'
}

function PlayerControls({ state, session }) {
  const { prefs: p, preview, owner, error } = state
  const active = session ? owner && p.enabled : preview
  const label = error
    ? '重试播放'
    : session
      ? active
        ? '关闭专注音乐'
        : '播放专注音乐'
      : active
        ? '停止试听'
        : '试听 25 秒'
  return (
    <>
      {p.music && (
        <Tool label="上一首" onClick={() => listen({ music: nextTrack(p, -1) })}>
          <SkipBack size={16} />
        </Tool>
      )}
      <Tool
        label={label}
        className="fm-tool fm-play"
        onClick={() => {
          if (error || !active) listen()
          else if (session) updateAudio({ enabled: false })
          else stopPreview()
        }}
      >
        {active && !error ? <Pause size={16} /> : <Play size={16} />}
      </Tool>
      {p.music && (
        <Tool label="下一首" onClick={() => listen({ music: nextTrack(p) })}>
          <SkipForward size={16} />
        </Tool>
      )}
    </>
  )
}

function MixerLane({ kind, p, onChoose }) {
  const item = trackFor(p[kind])
  const field = kind + 'Volume'
  const Icon = kind === 'music' ? Music2 : Waves
  return (
    <div className="fm-lane">
      <button type="button" className="fm-lane-title" onClick={onChoose} title={item?.title}>
        <Icon size={15} />
        <span>{item?.title || (p.ambience || p.music ? '叠加' : '添加') + titles[kind]}</span>
      </button>
      {item && (
        <Tool label={'移除' + titles[kind]} onClick={() => updateAudio({ [kind]: null })}>
          <X size={14} />
        </Tool>
      )}
      <div className="fm-volume">
        <Volume2 size={14} />
        <input
          type="range"
          aria-label={titles[kind] + '音量'}
          disabled={!item}
          min="0"
          max="100"
          value={p[field]}
          onChange={(e) => updateAudio({ [field]: Number(e.target.value) })}
        />
        <span>{item ? p[field] + '%' : '—'}</span>
      </div>
    </div>
  )
}

function Library({ session, pomodoro, state, onClose }) {
  const { prefs: p } = state
  const [tab, setTab] = useState(p.ambience && !p.music ? 'ambience' : 'music')
  const [category, setCategory] = useState('')
  const [search, setSearch] = useState('')
  const dialog = useRef(null)
  const list = useRef(null)
  const selected = p.music || p.ambience
  const favorites = p.favorites.map(trackFor)
  const favSong = favorites.find((t) => t.kind === 'music')
  const tabs = { ...groups, favorites: ['收藏', favorites] }
  const group = tabs[tab][1]
  const term = search.trim().toLowerCase()
  const matching = term
    ? tracks.filter((t) => [t.title, t.category, t.description, t.bpm].join(' ').toLowerCase().includes(term))
    : group.filter((t) => !category || category === t.category)
  function open(key, filter = '') {
    setTab(key)
    setSearch('')
    setCategory(filter)
  }
  useEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => {
      el.close()
      stopPreview()
    }
  }, [])
  useEffect(() => {
    list.current.scrollTop = 0
  }, [tab, category, term])
  return createPortal(
    <dialog
      className="fm-library"
      aria-label="专注音乐库"
      data-silent=""
      ref={dialog}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dialog.current) onClose()
      }}
    >
      <div className="fm-panel">
        <div className="fm-header">
          <h2>
            <Headphones size={21} />
            专注音乐
          </h2>
          <div className="fm-search">
            <Search size={16} />
            <input
              aria-label="搜索全部声音"
              placeholder="搜索钢琴、白噪音、雨声…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <Tool label="清空搜索" onClick={() => setSearch('')}>
                <X size={14} />
              </Tool>
            )}
          </div>
          <Tool label="关闭曲库" onClick={onClose}>
            <X size={19} />
          </Tool>
        </div>
        <div className="fm-tabs" role="group" aria-label="声音类型">
          {Object.entries(tabs).map(([key, [name, items]]) => (
            <button type="button" key={key} aria-pressed={!term && key === tab} onClick={() => open(key)}>
              {name}
              <span>{items.length}</span>
            </button>
          ))}
        </div>
        {term ? (
          <div className="fm-tip">找到 {matching.length} 个声音</div>
        ) : ['mixes', 'favorites'].includes(tab) ? (
          <div className="fm-tip">
            {tab === 'mixes'
              ? '一键搭配音乐与环境声，下方可以分别调整音量。'
              : '收藏的音乐可以连播，也能搭配喜欢的环境声。'}
          </div>
        ) : (
          <div className="fm-genres" role="group" aria-label="分类">
            {['', ...new Set(group.map((t) => t.category))].map((name) => (
              <button
                type="button"
                key={name}
                aria-pressed={category === name}
                onClick={() => setCategory(name)}
              >
                {name || '全部'}
              </button>
            ))}
          </div>
        )}
        <div className="fm-list" ref={list}>
          {matching.map((item) => {
            const isMix = !item.id
            const chosen = isMix
              ? p.music === item.music && p.ambience === item.ambience
              : p[item.kind] === item.id
            const loved = p.favorites.includes(item.id)
            const Icon = isMix
              ? SlidersHorizontal
              : icons[item.category] || (item.kind === 'ambience' ? AudioLines : Music2)
            const hue =
              (categories.indexOf(isMix ? trackFor(item.music).category : item.category) * 41 + 195) % 360
            return (
              <div className="fm-item" key={item.id || item.title} data-selected={chosen}>
                <button
                  type="button"
                  aria-label={item.title}
                  className="fm-pick"
                  aria-pressed={chosen}
                  onClick={() => {
                    const changes = isMix
                      ? { music: item.music, ambience: item.ambience }
                      : { [item.kind]: item.id }
                    if (tab === 'favorites' && item.kind === 'music' && !term) changes.mode = 'favorites'
                    listen(changes)
                  }}
                >
                  <span className="fm-art" style={{ '--fm-hue': hue }}>
                    {chosen ? <Check size={18} /> : <Icon size={18} />}
                  </span>
                  <span className="fm-name">
                    <strong>{item.title}</strong>
                    <small>{isMix ? mixTitle(item) : item.description}</small>
                  </span>
                </button>
                {!isMix && (
                  <Tool
                    label={(loved ? '取消收藏' : '收藏') + item.title}
                    aria-pressed={loved}
                    onClick={() =>
                      updateAudio({
                        favorites: loved
                          ? p.favorites.filter((id) => id !== item.id)
                          : [item.id, ...p.favorites],
                      })
                    }
                  >
                    <Heart size={16} fill={loved ? 'currentColor' : 'none'} />
                  </Tool>
                )}
              </div>
            )
          })}
          {!matching.length && (
            <div className="fm-empty">
              {term ? '没有匹配的声音，换个关键词试试。' : '点击曲目旁的爱心，就能在这里找到它。'}
            </div>
          )}
        </div>
        <div className="fm-mixer">
          <div className="fm-lanes">
            {Object.keys(titles).map((kind) => (
              <MixerLane
                key={kind}
                kind={kind}
                p={p}
                onChoose={() => open(kind, trackFor(p[kind])?.category)}
              />
            ))}
          </div>
          <div className="fm-options">
            {p.music && (
              <select
                aria-label="音乐播放顺序"
                value={p.mode}
                onChange={(e) => {
                  const mode = e.target.value
                  const changes = { mode }
                  if (mode === 'favorites' && !p.favorites.includes(p.music)) changes.music = favSong.id
                  updateAudio(changes)
                }}
              >
                {Object.entries(playModes).map(([key, title]) => (
                  <option key={key} value={key} disabled={key === 'favorites' && !favSong}>
                    {title}
                  </option>
                ))}
              </select>
            )}
            {!session && selected && (
              <label>
                <input
                  type="checkbox"
                  checked={p.enabled}
                  onChange={(e) => updateAudio({ enabled: e.target.checked })}
                />
                专注时播放
              </label>
            )}
            {pomodoro && (
              <label>
                <input
                  type="checkbox"
                  checked={p.breaks}
                  onChange={(e) => updateAudio({ breaks: e.target.checked })}
                />
                休息时继续
              </label>
            )}
          </div>
          <div className="fm-bottom">
            {selected && <PlayerControls state={state} session={session} />}
            <span role="status">
              {selected
                ? status(state, session)
                : session
                  ? '选择声音后随计时播放'
                  : '点选试听 25 秒，可叠加两种声音'}
            </span>
            <button type="button" className="fm-done" onClick={onClose}>
              完成
            </button>
          </div>
        </div>
      </div>
    </dialog>,
    document.body,
  )
}

export function FocusMusic({ session, pomodoro }) {
  const state = useSyncExternalStore(subscribe, snapshot)
  const [open, setOpen] = useState(false)
  const { prefs: p } = state
  const selected = p.music || p.ambience
  const title = selected ? mixTitle(p) : '专注音乐'
  const detail = selected ? status(state, session) : '钢琴、白噪音、雨声等 ' + tracks.length + ' 种声音'
  useEffect(
    () => () => {
      if (!session) stopPreview()
    },
    [Boolean(session)],
  )
  return (
    <div className="fm-compact" data-silent="">
      <button
        type="button"
        aria-label={(selected ? '选择专注音乐，' : '选择') + title + ' ' + detail}
        className="fm-open"
        onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true })
          setOpen(true)
        }}
      >
        <Headphones size={19} />
        <span className="fm-name" title={title}>
          <strong>{title}</strong>
          <small>{detail}</small>
        </span>
        <ChevronRight size={16} />
      </button>
      {selected && <PlayerControls state={state} session={session} />}
      {!session && selected && (
        <Tool
          label={p.enabled ? '关闭专注音乐' : '启用专注音乐'}
          aria-pressed={p.enabled}
          onClick={() => updateAudio({ enabled: !p.enabled })}
        >
          {p.enabled ? <Volume2 size={17} /> : <VolumeX size={17} />}
        </Tool>
      )}
      {open && <Library state={state} session={session} pomodoro={pomodoro} onClose={() => setOpen(false)} />}
    </div>
  )
}
