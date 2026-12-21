// Build input only. Versilian Community Sample Library, CC0 Kawai grand.
import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.argv[2]
if (!dir) throw new Error('node scripts/fetch-focus-piano.mjs <output directory>')
mkdirSync(dir, { recursive: true })
const source =
  'https://raw.githubusercontent.com/sgossner/VCSL/master/Chordophones/Zithers/Grand%20Piano%2C%20Kawai/Sustains/'
const notes = 'A#2 A#3 A#4 A0 A1 A5 C1 C2 C3 C4 C5 C6 D#1 E2 E3 E4 F#1 F#2 F#3 F#4 F#5 G#2 G#3 G#4'
for (const note of notes.split(' ')) {
  const file = join(dir, note + '.wav')
  execFileSync('curl', [
    '--retry',
    '3',
    '-fsSL',
    source + 'GPiano_sus_' + encodeURIComponent(note) + '_v2_rr1_Player.wav',
    '-o',
    file + '.part',
  ])
  renameSync(file + '.part', file)
}
