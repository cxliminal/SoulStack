// node scripts/check-focus-library.mjs [ac-|el-|bach-]
// Decode sequentially. Only the digest and measurements leave FFmpeg.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const prefix = process.argv[2]
if (process.argv.length > 3 || (prefix != null && !['ac-', 'el-', 'bach-'].includes(prefix))) {
  throw new Error('Usage: node scripts/check-focus-library.mjs [ac-|el-|bach-]')
}
// A partial build can be checked before the other score modules are generated.
async function scores() {
  if (prefix === 'ac-') return (await import('../shared/focus-acoustic.mjs')).acoustic
  if (prefix === 'el-') return (await import('../shared/focus-electronic.mjs')).electronic
  if (prefix === 'bach-') return (await import('../shared/focus-classics.mjs')).classics
  return (await import('../shared/focus-library.mjs')).music
}

const audioDir = fileURLToPath(new URL('../public/focus-audio/', import.meta.url))
const local = join(homedir(), '.local/share/soulstack/media-tools/bin/ffmpeg')
const ffmpeg = process.env.FFMPEG || (existsSync(local) ? local : 'ffmpeg')

function inspect(id) {
  const { error, status, stdout, stderr } = spawnSync(
    ffmpeg,
    [
      '-hide_banner',
      '-nostdin',
      '-nostats',
      '-xerror',
      '-threads',
      '1',
      '-filter_threads',
      '1',
      '-progress',
      'pipe:1',
      '-i',
      join(audioDir, id + '.m4a'),
      '-map',
      '0:a:0',
      '-af',
      'ebur128=peak=sample:framelog=verbose',
      '-c:a',
      'pcm_f32le',
      '-f',
      'hash',
      '-hash',
      'sha256',
      'pipe:1',
    ],
    { encoding: 'utf8', timeout: 120_000 },
  )
  if (error) throw error
  if (status !== 0) throw new Error(stderr.trim().slice(-600))

  const source = stderr.match(/Stream #0:\d+.*Audio: .*/)?.[0]
  if (!source?.includes('Audio: aac (LC)') || !source.includes('44100 Hz, stereo,')) {
    throw new Error('Expected stereo AAC-LC at 44100 Hz, got ' + source)
  }
  const header = stderr.match(/Duration: (\d+):(\d+):([\d.]+)/)
  const declared = header && +header[1] * 3600 + +header[2] * 60 + +header[3]
  const seconds = Number([...stdout.matchAll(/out_time_us=(\d+)/g)].at(-1)?.[1]) / 1e6
  // Allow for AAC padding and rounding of the container's display duration.
  if (!declared || !(seconds > 0) || Math.abs(declared - seconds) > 0.1) {
    throw new Error(`Duration mismatch, header ${declared}s, decoded ${seconds}s`)
  }
  const lufs = Number(stderr.match(/I:\s+(-?[\d.]+) LUFS/)?.[1])
  const peak = Number(stderr.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1])
  if (!Number.isFinite(lufs) || Math.abs(lufs + 20) > 1 || !(peak < 0)) {
    throw new Error(`Unexpected levels, ${lufs} LUFS, ${peak} dBFS peak`)
  }
  const digest = stdout.match(/SHA256=([0-9a-f]{64})/i)?.[1]
  if (!digest || !stdout.includes('progress=end')) throw new Error('Incomplete PCM measurement')
  return { seconds, lufs, peak, digest }
}

const music = await scores()
if (!music.length) throw new Error('Empty music library')
const ids = new Set()
const hashes = new Map()
const results = []
for (const { id, kind } of music) {
  try {
    if (kind !== 'music' || !/^[a-z0-9-]+$/.test(id) || !id.startsWith(prefix ?? '') || ids.has(id)) {
      throw new Error('Invalid or repeated track ID')
    }
    ids.add(id)
    const track = inspect(id)
    const duplicate = hashes.get(track.digest)
    if (duplicate) throw new Error('Identical decoded PCM to ' + duplicate)
    hashes.set(track.digest, id)
    results.push(track)
    console.log(id, track.seconds.toFixed(2) + 's', track.lufs + ' LUFS', track.peak + ' dBFS')
  } catch (error) {
    if (error.code === 'ENOENT') throw error
    console.error(id, error.message)
    process.exitCode = 1
  }
}

const total = results.reduce((sum, track) => sum + track.seconds, 0)
console.log(
  `${results.length}/${music.length} unique stereo tracks, ${total.toFixed(2)}s (${(total / 60).toFixed(2)} min)`,
)
if (results.length) {
  const levels = results.map((track) => track.lufs)
  console.log(
    `${Math.min(...levels)} to ${Math.max(...levels)} LUFS, max peak ${Math.max(...results.map((track) => track.peak))} dBFS`,
  )
}
