import { parseLyricsByFormat, type LyricParseFormat } from './src/utils/lyrics/parserCore'
import { detectTimedLyricFormat } from './src/utils/lyrics/formatDetection'
import { buildTimedWords } from './src/utils/lyrics/estimatedLineTiming'
import { annotateLyricLines } from './src/utils/lyrics/renderHints'
import type { Line } from './src/types'

export interface Song {
  title: string
  artist: string
  album: string
  coverHue: number
  lyrics: string
  translation?: string
  duration: number
  video: boolean
  description?: boolean
}

const timePattern = /(\[|<)(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?(\]|>)/g
const metadata = /^\s*\[(?:ar|ti|al|by|offset|length|re|ve|id|au|tool|language):[^\]]*\]\s*$/i

// Some libraries repeat several line heads, omit fractional seconds or
// use one-digit minutes. Normalize those before Folia infers word timings.
function normalizeLrc(value: string, offset: number) {
  const stamped = value.replace(timePattern, (_, open, minutes, seconds, fraction = '', close) => {
    const ms = Math.max(0, (+minutes * 60 + +seconds) * 1000 + Number(fraction.padEnd(3, '0')) + offset)
    return (
      open +
      String(Math.floor(ms / 60000)).padStart(2, '0') +
      ':' +
      String(Math.floor(ms / 1000) % 60).padStart(2, '0') +
      '.' +
      String(ms % 1000).padStart(3, '0') +
      close
    )
  })
  let expansion = 0
  return stamped.replace(/^\s*((?:\[\d{2,3}:\d{2}\.\d{3}\]){2,})(.+)$/gm, (_, tags, text) => {
    const heads = tags.match(timePattern)
    expansion += heads.length * text.length
    if (expansion > 2 * 1024 * 1024) throw new Error('Too many repeated timestamps')
    return heads.map((tag: string) => tag + text).join('\n')
  })
}

function lyricFormat(value: string): LyricParseFormat {
  const track = value.match(/^\[\d+,\d+\](.*)$/m)?.[1]
  if (track) {
    if (/^<\d+,\d+(?:,\d+)?>/.test(track)) return 'krc'
    if (/^\(\d+,\d+,\d+\)/.test(track)) return 'yrc'
    if (/\(\d+,\d+\)/.test(track)) return 'qrc'
  }
  return detectTimedLyricFormat(value)
}

function withTranslation(text: string, translation: string) {
  const seen = new Set<string>()
  const primary: string[] = []
  const secondary: string[] = []
  for (const line of text.split('\n')) {
    const head = line.match(/^\s*(\[\d{2,3}:\d{2}\.\d{3}\])\s*\S/)?.[1]
    if (!head || !seen.has(head)) primary.push(line)
    else secondary.push(line)
    if (head) seen.add(head)
  }
  return [primary.join('\n'), translation || secondary.join('\n')]
}

export function timeline(song: Song): { lines: Line[]; timing: string } {
  const value =
    song.lyrics
      ?.replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .trim() || ''
  if (!value) return { lines: [], timing: 'empty' }
  if (value.length > 1024 * 1024 || /<!DOCTYPE|<!ENTITY/i.test(value)) throw new Error('Unsupported lyrics')
  let raw = value
  let translation = song.translation || ''
  if (/\d{2}:\d{2}:\d{2},\d{3}\s+-->/.test(raw)) {
    raw = raw.replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2')
  }
  let format = lyricFormat(raw)
  if (format === 'lrc' || format === 'enhanced-lrc') {
    const offset = Number(raw.match(/\[offset:\s*([+-]?\d{1,8})\]/i)?.[1] || 0)
    raw = normalizeLrc(raw, offset)
    translation = normalizeLrc(translation, offset)
    format = detectTimedLyricFormat(raw)
    ;[raw, translation] = withTranslation(raw, translation)
  }
  const result = parseLyricsByFormat(format, raw, translation)
  if (result.lines.length)
    return {
      lines: result.lines,
      timing: song.description ? 'description' : result.isWordByWord ? 'word' : 'line',
    }
  if (format !== 'lrc' || /[\u0000\uFFFD]/.test(value)) throw new Error('Unreadable lyrics')
  const rows = value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !metadata.test(line))
  const interval = (song.duration || rows.length * 5) / Math.max(rows.length, 1)
  const lines = rows.map((fullText, index) => {
    const startTime = interval * index
    const endTime = interval * (index + 1)
    return { fullText, startTime, endTime, words: buildTimedWords(fullText, startTime, endTime) }
  })
  return { lines: annotateLyricLines(lines), timing: rows.length ? 'plain' : 'empty' }
}
