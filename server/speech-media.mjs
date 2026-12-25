import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { check } from './db.mjs'
import { mediaTools } from './media/tools.mjs'
import { audioInputFlags } from './speech-formats.mjs'

const run = promisify(execFile)
const env = { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }

// Match the track and frequency used when producing the final transcript.
// Capture a single sentence in memory with a fixed upper bound, no temp files.
export async function extractSentence(input, { start, duration, channel }, signal) {
  const { ffmpegDir } = await mediaTools()
  check(ffmpegDir, '单句复听需要本机的 FFmpeg。', 503)
  const filters = channel === 'mic' ? 'pan=mono|c0=c0' : channel === 'system' ? 'pan=mono|c0=c1' : 'anull'
  try {
    const { stdout } = await run(
      join(ffmpegDir, 'ffmpeg'),
      [
        '-nostdin',
        '-loglevel',
        'error',
        ...audioInputFlags,
        '-ss',
        String(start),
        '-i',
        input,
        '-t',
        String(duration),
        '-map',
        '0:a:0',
        '-vn',
        '-af',
        filters,
        '-ac',
        '1',
        '-ar',
        '16000',
        '-f',
        's16le',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 1000000, timeout: 15000, signal, env },
    )
    if (stdout.length >= 3200) return new Int16Array(Uint8Array.from(stdout).buffer)
  } catch {}
  check(false, '未能取得这段原音，请检查文件是否完整，或使用播放器回听。', 422)
}

export async function probeAudio(input) {
  const { ffmpegDir } = await mediaTools()
  if (!ffmpegDir) return {}
  try {
    const { stdout } = await run(
      join(ffmpegDir, 'ffprobe'),
      [
        '-v',
        'error',
        ...audioInputFlags,
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=channels,duration:format=duration',
        '-of',
        'json',
        input,
      ],
      { maxBuffer: 8192, env, timeout: 10000 },
    )
    const { streams, format } = JSON.parse(stdout)
    if (!streams?.length) return {}
    const length = Number(streams[0]?.duration) || Number(format?.duration)
    return {
      duration: Number.isFinite(length) && length > 0 ? Math.min(86400, Math.ceil(length)) : 0,
      channels: streams[0].channels,
    }
  } catch {
    return {}
  }
}

// Some containers can be transcribed but cannot be played by WebKit. The
// original is always the download. Keep at most three disposable, seekable
// audio-only previews, removed on expiry, purge and normal service shutdown.
const previews = new Map()
function expire(key, item) {
  clearTimeout(item.timer)
  item.timer = setTimeout(() => {
    void dropPreview(key)
  }, 20 * 60000)
  item.timer.unref()
}
export async function dropPreview(key) {
  const item = previews.get(key)
  if (!item) return
  previews.delete(key)
  clearTimeout(item.timer)
  item.controller.abort()
  await item.pending?.catch(() => {})
  if (item.dir) await rm(item.dir, { recursive: true, force: true }).catch(() => {})
}
export function closePreviews() {
  return Promise.all([...previews.keys()].map(dropPreview))
}

export async function preparePreview(key, input) {
  const existing = previews.get(key)
  if (existing) {
    expire(key, existing)
    return existing.pending
  }
  const { ffmpegDir } = await mediaTools()
  check(ffmpegDir, '兼容播放需要 FFmpeg，请先安装媒体工具。')
  if (previews.has(key)) return previews.get(key).pending
  if (previews.size >= 3) {
    const free = [...previews.entries()].find(([, p]) => p.ready)
    check(free, '正在准备其他音轨，请稍后重试。', 429)
    void dropPreview(free[0])
  }
  const item = { controller: new AbortController() }
  previews.set(key, item)
  item.pending = (async () => {
    item.dir = await mkdtemp(join(tmpdir(), 'soulstack-play-'))
    const file = join(item.dir, 'listen.m4a')
    await run(
      join(ffmpegDir, 'ffmpeg'),
      [
        '-nostdin',
        '-loglevel',
        'error',
        ...audioInputFlags,
        '-i',
        input,
        '-map',
        '0:a:0',
        '-vn',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-t',
        '86400',
        '-ac',
        '1',
        '-ar',
        '24000',
        '-c:a',
        'aac',
        '-b:a',
        '48k',
        '-movflags',
        '+faststart',
        file,
      ],
      { signal: item.controller.signal, env, timeout: 1800000, maxBuffer: 65536 },
    )
    item.file = file
    item.ready = true
  })()
  try {
    await item.pending
    expire(key, item)
  } catch {
    if (previews.get(key) === item) await dropPreview(key)
    check(false, '未能生成兼容音轨，请检查文件是否有可用音频。原文件仍保留。', 422)
  }
}
export function playbackFile(key) {
  const entry = previews.get(key)
  check(entry?.ready, '临时音轨已过期，请重新选择兼容播放。', 410)
  expire(key, entry)
  return entry.file
}
