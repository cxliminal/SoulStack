import { acoustic } from './focus-acoustic.mjs'
import { electronic } from './focus-electronic.mjs'
import { classics } from './focus-classics.mjs'
import { ambiences } from './focus-ambience.mjs'

export const music = [...acoustic, ...electronic, ...classics]
export const tracks = [...music, ...ambiences]
const byId = new Map(tracks.map((track) => [track.id, track]))
export const trackFor = (id) => byId.get(id)
export const mixes = [
  { title: '雨窗钢琴', music: 'ac-pressed-leaves', ambience: 'amb-window' },
  { title: '海边吉他', music: 'ac-port', ambience: 'amb-shore' },
  { title: '咖啡馆节拍', music: 'el-second-hand', ambience: 'amb-cafe' },
  { title: '竹林听泉', music: 'ac-bamboo', ambience: 'amb-brook' },
  { title: '星际夜车', music: 'el-aurora', ambience: 'amb-rail' },
  { title: '壁炉与大提琴', music: 'ac-winter-ferry', ambience: 'amb-fire' },
  { title: '老唱片里的爵士', music: 'el-twelve', ambience: 'amb-vinyl' },
  { title: '晨光巴赫', music: 'bach-01', ambience: 'amb-birds' },
  { title: '雨夜自习室', music: 'el-beyond', ambience: 'amb-drizzle' },
  { title: '荷塘冥想', music: 'el-lotus', ambience: 'amb-frogs' },
  { title: '云上编程', music: 'el-binary', ambience: 'amb-pink' },
  { title: '松林古琴', music: 'ac-egret', ambience: 'amb-pine' },
]

export const playModes = {
  sequence: '同类连播',
  shuffle: '同类随机',
  repeat: '单曲循环',
  favorites: '收藏连播',
}

function volume(value, fallback) {
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value : fallback
}

export function preferences(value) {
  const music = trackFor(value?.music)?.kind === 'music' ? value.music : null
  const ambience = trackFor(value?.ambience)?.kind === 'ambience' ? value.ambience : null
  const favorites = Array.isArray(value?.favorites)
    ? [...new Set(value.favorites)].filter((id) => byId.has(id))
    : []
  const mode =
    typeof value?.mode === 'string' &&
    Object.hasOwn(playModes, value.mode) &&
    (value.mode !== 'favorites' || favorites.includes(music))
      ? value.mode
      : 'sequence'
  return {
    music,
    ambience,
    favorites,
    mode,
    enabled: Boolean(music || ambience) && value?.enabled === true,
    breaks: value?.breaks === true,
    musicVolume: volume(value?.musicVolume, 42),
    ambienceVolume: volume(value?.ambienceVolume, 28),
  }
}

export function nextTrack(prefs, direction = 1, random = Math.random) {
  const current = trackFor(prefs.music)
  if (!current) return null
  const queue =
    prefs.mode === 'favorites'
      ? prefs.favorites.filter((id) => trackFor(id)?.kind === 'music')
      : music.filter((track) => track.category === current.category).map((track) => track.id)
  if (queue.length < 2) return current.id
  const offset =
    prefs.mode === 'shuffle' && direction > 0 ? 1 + Math.floor(random() * (queue.length - 1)) : direction
  return queue[(queue.indexOf(current.id) + offset + queue.length) % queue.length]
}

export function canPlay(prefs, session, now = Date.now()) {
  return (
    prefs.enabled &&
    session?.status === 'running' &&
    (session.phase === 'focus' || prefs.breaks) &&
    (!session.phaseEndsAt || Date.parse(session.phaseEndsAt) > now)
  )
}
