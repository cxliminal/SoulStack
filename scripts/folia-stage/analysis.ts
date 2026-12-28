// On-demand worker, separate from the isolated lyrics window. Only numeric
// events and energy envelopes cross into the renderer. No media is uploaded.
import { analyseBeatGrid, melSpectrogram } from './src/services/analysis/beatThis'
import { computeBeatAccents, resolveBeatConfidence } from './src/services/analysis/beatAccents'
import { mergeBeatFxEvents } from './src/services/beatFx/clock'
import {
  runStemPass,
  startStemReader,
  wholeStemWindow,
  movingStemWindow,
  type StemReader,
} from './src/services/analysis/stemPass'
import { createDrumBandStream } from './src/services/analysis/drumHitStream'
import { createVocalStream, VOCAL_STREAM_KEEP } from './src/services/analysis/vocalStream'
import {
  drumBandTracks,
  pickBandHits,
  energyFrames,
  drumCoverage,
  DRUMLESS_COVERAGE,
} from './src/services/analysis/drumHitPicking'
import { open, load, close } from './analysis-gpu'

// OfflineAudioContext only exists on the window. Match Folia's browser
// resampler, transferring a copy of each finished window back to the owner.
let resampled: ((samples: Float32Array) => void) | undefined
function resample(input: Float32Array) {
  const samples = input.slice()
  return new Promise<Float32Array>((resolve) => {
    resampled = resolve
    self.postMessage({ type: 'resample', samples }, { transfer: [samples.buffer] })
  })
}

async function beatGrid(mono: Float32Array) {
  const mel = await melSpectrogram(mono)
  const grid = await analyseBeatGrid(mel, { percussive: true, urgency: 'onScreen' })
  if (!grid) throw new Error('No beat grid')
  const { beats, downbeats, beatLogits, percussive } = grid
  const accents = computeBeatAccents(mel, beats, downbeats, percussive, {
    confidence: beatLogits && resolveBeatConfidence(beatLogits, beats),
  })
  return { events: mergeBeatFxEvents(beats, downbeats, accents), trackScale: accents.trackScale }
}

async function percussionAndVoice(left: Float32Array, right: Float32Array) {
  const total = left.length
  const mix = new Float32Array(total)
  for (let i = 0; i < total; i++) mix[i] = (left[i] + right[i]) / 2
  const mixEnergy = energyFrames(mix)
  const steps = { resample, mel: melSpectrogram }
  const bands = createDrumBandStream(total, { ...steps, bands: drumBandTracks })
  const voice = createVocalStream(total, steps)
  const drums: StemReader = {
    source: 'drums',
    ...startStemReader(total),
    window: wholeStemWindow(total),
    async read(final, end) {
      await bands.advance(drums.window.samples, final, end)
      self.postMessage({ type: 'progress', percent: Math.round((100 * final) / total) })
      return 0
    },
  }
  const vocals: StemReader = {
    source: 'vocals',
    ...startStemReader(total),
    window: movingStemWindow(total, 0, VOCAL_STREAM_KEEP),
    read: (final, end) => voice.advance(vocals.window, final, end),
  }
  const readers = [drums, vocals]
  if (!(await runStemPass({ left, right, readers: () => readers }))) throw new Error('Incomplete separation')
  const drumEnergy = energyFrames(drums.window.samples)
  return {
    hits:
      drumCoverage(drumEnergy, mixEnergy) >= DRUMLESS_COVERAGE
        ? pickBandHits(bands.bands, bands.frames)
        : null,
    envelope: voice.envelope(),
  }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'open') {
      await open()
      self.postMessage({ type: 'ready' })
    } else if (data.type === 'resampled') {
      resampled?.(data.samples)
      resampled = undefined
    } else if (data.type === 'analyse') {
      await load(data.name, data.weights)
      const result =
        data.name === 'beat_this'
          ? await beatGrid(data.mono)
          : await percussionAndVoice(data.left, data.right)
      close()
      self.postMessage({ type: 'result', result })
    }
  } catch (error) {
    close()
    self.postMessage({ type: 'failed', phase: data.type, detail: String(error) })
  }
}
