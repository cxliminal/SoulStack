import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { notificationSounds, renderSound, sampleRate } from '../shared/sounds.mjs'

// Notification Center accepts uncompressed, signed 16-bit PCM in a WAV file.
const directory = process.argv[2]
const sounds =
  process.argv[3] === '--menubar'
    ? { create: 'create', complete: 'complete', start: 'start' }
    : notificationSounds
await mkdir(directory, { recursive: true })
for (const [file, sound] of Object.entries(sounds)) {
  const samples = renderSound(sound)
  const wav = Buffer.alloc(44 + samples.length * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20) // PCM
  wav.writeUInt16LE(1, 22) // mono
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  samples.forEach((value, i) => wav.writeInt16LE(Math.round(value * 32767), 44 + i * 2))
  await writeFile(join(directory, file + '.wav'), wav)
}
