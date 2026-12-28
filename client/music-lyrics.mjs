// Retain repeated timestamps and sort once. Offset tags are in milliseconds.
export function parseLyrics(value = '') {
  const source = String(value || '')
  const offset = Number(source.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0) / 1000
  const lines = []
  for (const line of source.split(/\r?\n/)) {
    const pattern = /\[(\d{1,3}):([0-5]\d(?:\.\d{1,3})?)\]/g
    const stamps = [...line.matchAll(pattern)]
    const text = line.replace(pattern, '').trim()
    for (const [, minutes, seconds] of stamps) {
      if (text) lines.push([Math.max(0, Number(minutes) * 60 + Number(seconds) + offset), text])
    }
  }
  return lines.sort((a, b) => a[0] - b[0])
}

export function plainLyrics(value = '') {
  return String(value || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((line) => line && !/^\[(ar|ti|al|by|offset|length|re|ve):.*\]$/i.test(line))
}

// Local sidecars contain text. Binary, provider-specific containers aren't
// treated as lyrics, even when renamed to a supported extension.
export const lyricFileTypes = '.lrc,.elrc,.ttml,.vtt,.srt,.yrc,.qrc,.krc,.txt'
export const videoFileTypes = '.mp4,.m4v,.webm,.mov'
export const isLyricFile = (file) =>
  lyricFileTypes.split(',').some((ext) => file.name.toLowerCase().endsWith(ext))
export const isVideoFile = (file) =>
  file.type.startsWith('video/') ||
  (!file.type.startsWith('audio/') &&
    videoFileTypes.split(',').some((ext) => file.name.toLowerCase().endsWith(ext)))

export async function readLyricFile(file) {
  if (!file || !isLyricFile(file)) throw new Error('请选择歌词或字幕文件。')
  if (file.size > 1024 * 1024) throw new Error('歌词文件不能超过 1 MB。')
  const value = (await file.text()).trim()
  if (!value || /[\u0000\uFFFD]|<!DOCTYPE|<!ENTITY/i.test(value))
    throw new Error('无法读取歌词，请选择 UTF-8 编码的明文歌词或字幕。')
  return value
}

export function stageSong(track, duration) {
  const description = !track.lrc && track.source === 'SoulStack 曲库'
  return {
    title: track.title,
    artist: track.artist,
    album: track.album || track.category,
    coverHue: Number.isFinite(track.coverHue) ? track.coverHue : 205,
    video: track.kind === 'video',
    duration: Number.isFinite(duration) ? duration : 0,
    lyrics:
      track.lrc ||
      (description ? track.lyrics?.map(([time, text]) => '[' + time + ']' + text).join('\n') : '') ||
      '',
    translation: track.translation || '',
    description,
  }
}

// Some media engines report e.g. 4.099999 after seeking to exactly 4.1.
// Use the same millisecond precision as the lyric timestamps, even paused.
export function lyricTime(seconds, offset = 0) {
  return Math.max(0, Math.round((seconds + offset) * 1000) / 1000)
}

// The native entrance continues to brighten after a letter first becomes
// readable. This device setting targets the highlight, in wall-clock ms.
export function lyricLeadMs(value) {
  return Number.isInteger(value) && value >= 0 && value <= 300 && value % 10 === 0 ? value : 100
}

// The script-only stage receives the player's sample after this frame's
// animation callbacks. Project only the lyrics to the next paint. A dropped
// frame must not turn into a large seek, and beats stay on the media clock.
export function lyricFrame(media, offset = 0, blocked = false, interval = 1 / 60, previous, leadMs = 0) {
  const position = media?.currentTime || 0
  const rate = media?.playbackRate ?? 1
  const paused = blocked || !media || media.paused || media.ended || media.seeking || media.readyState < 2
  const next = paused
    ? position
    : Math.min(media.duration || Infinity, position + rate * (Math.min(interval, 1 / 30) + leadMs / 1000))
  let time = lyricTime(next, offset)
  // After a long frame the next, shorter projection may fall behind it.
  // Hold until the media catches up. Seeks and transport events reset this.
  if (!paused && rate > 0 && previous?.rate === rate && !previous.paused && position >= previous.position)
    time = position === previous.position ? previous.time : Math.max(previous.time, time)
  return { position, rate, paused, time }
}

export function lyricIndex(rows, seconds) {
  let low = 0
  let high = rows.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (rows[mid][0] <= seconds) low = mid + 1
    else high = mid
  }
  return low - 1
}
