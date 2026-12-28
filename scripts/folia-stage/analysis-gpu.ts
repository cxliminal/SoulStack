// Browser transport for Folia's Beat This! and HTDemucs WebGPU runtimes.
// One local analysis job owns the device, models and paced submission queue.
import { BeatThisWgsl } from './src/services/analysis/beatThisWgsl/runtime'
import { runPercussiveEnergy } from './src/services/analysis/beatThisWgsl/percussive'
import { HtdemucsWgsl, HTDEMUCS_SEGMENT } from './src/services/analysis/htdemucsWgsl/runtime'
import { createFrameClock, sliceMsForFrame } from './src/services/analysis/gpuSlices'
import type { MelSpectrogram } from './src/services/analysis/beatThis'

export const HTDEMUCS_GPU_SEGMENT = HTDEMUCS_SEGMENT
const clock = createFrameClock(
  typeof self.requestAnimationFrame === 'function'
    ? (callback) => self.requestAnimationFrame(callback)
    : undefined,
)
const pacing = () => ({
  sliceMs: sliceMsForFrame(clock.frameMs),
  inFlight: /Mac/.test(navigator.platform) ? 1 : 4,
  frame: clock.next,
})

let device: GPUDevice
let beats: BeatThisWgsl | undefined
let stems: HtdemucsWgsl | undefined
export const gpuStemsOnScreenUsable = () => Boolean(stems)

export async function open() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw new Error('No WebGPU adapter')
  const features: GPUFeatureName[] = ['shader-f16', 'timestamp-query']
  device = await adapter.requestDevice({
    requiredFeatures: features.filter((name) => adapter.features.has(name)),
  })
}

// Same packed format as electron/analysis/packedWeights.cjs. The host verifies
// both the SHA-256 and file size against Folia's published model manifest.
export async function load(name: 'beat_this' | 'htdemucs', buffer: ArrayBuffer) {
  const data = new Uint8Array(buffer)
  const decoder = new TextDecoder()
  if (decoder.decode(data.subarray(-16, -8)) !== 'FOLIABTW') throw new Error('Missing model trailer')
  const offset = Number(new DataView(buffer).getBigUint64(buffer.byteLength - 8, true))
  if (!(offset > 0 && offset < data.length - 16)) throw new Error('Invalid model offset')
  const manifest = JSON.parse(decoder.decode(data.subarray(offset, -16)))
  if (manifest.bytes !== offset) throw new Error('Incomplete model')
  const weights = data.subarray(0, offset)
  if (name === 'beat_this') {
    beats = await BeatThisWgsl.create(device, weights, manifest, {
      f16: device.features.has('shader-f16') ? 'storage' : undefined,
    })
  } else {
    stems = await HtdemucsWgsl.create(device, weights, manifest, { sources: [0, 1, 2, 3] })
  }
}

export async function runBeatThisGpu(chunks: { data: Float32Array }[], _name: string, mel?: MelSpectrogram) {
  if (!beats) return null
  const beat: Float32Array[] = [],
    downbeat: Float32Array[] = []
  for (const chunk of chunks) {
    const result = await beats.run(chunk.data, { slice: 'paced', pacing: pacing() })
    beat.push(result.beat.slice())
    downbeat.push(result.downbeat.slice())
  }
  const percussive =
    mel && (await runPercussiveEnergy(device, mel.data, mel.frames, pacing()).catch(() => null))
  return { beat, downbeat, percussive }
}
export function runHtdemucsGpu(left: Float32Array, right: Float32Array) {
  return stems?.run(left, right, { slice: 'paced', pacing: pacing() })
}
export function close() {
  beats?.destroy()
  stems?.destroy()
  device?.destroy()
}
