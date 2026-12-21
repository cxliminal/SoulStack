// Build-time only. Keep musical dynamics intact with a single loudness-derived gain.
// AudioToolbox supplies AAC-LC on macOS. FFmpeg's native AAC encoder works elsewhere.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
const [, , input, id] = process.argv
if (!input || !/^(ac|el|bach)-[a-z0-9-]+$/.test(id))
  throw new Error('node scripts/encode-focus.mjs input.wav ac-track-name')
const local = join(homedir(), '.local/share/soulstack/media-tools/bin/ffmpeg')
const ffmpeg = process.env.FFMPEG || (existsSync(local) ? local : 'ffmpeg')
function run(args) {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-nostdin', '-nostats', ...args], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) throw result.error || new Error(result.stderr.slice(-1200))
  return result.stderr
}
const dir = fileURLToPath(new URL('../public/focus-audio/', import.meta.url))
mkdirSync(dir, { recursive: true })
const report = run(['-i', input, '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-'])
const lufs = Number(report.match(/I:\s+(-?[\d.]+) LUFS/)?.[1])
const peak = Number(report.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1])
if (!Number.isFinite(lufs + peak) || lufs <= -69)
  throw Error('No usable loudness measurement ' + report.slice(-440))
const gain = -20 - lufs
const filters = ['volume=' + gain.toFixed(3) + 'dB']
if (peak + gain > -2) filters.push('alimiter=limit=0.78:attack=6:release=160:level=false:latency=true')
const temp = join(dir, '.' + id + '-' + process.pid + '.m4a')
const encoder = process.platform === 'darwin' ? 'aac_at' : 'aac'
run([
  '-loglevel',
  'error',
  '-i',
  input,
  '-map_metadata',
  '-1',
  '-af',
  filters.join(','),
  '-ac',
  '2',
  '-ar',
  '44100',
  '-c:a',
  encoder,
  '-b:a',
  '112k',
  '-movflags',
  '+faststart',
  '-y',
  temp,
])
renameSync(temp, join(dir, id + '.m4a'))
console.log(
  id,
  lufs + ' LUFS input',
  peak + ' dBTP',
  gain.toFixed(1) + ' dB',
  filters.length > 1 ? 'peak protection' : '',
)
