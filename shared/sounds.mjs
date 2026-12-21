// A small family of struck tones. The web player and the macOS notification
// bundle use the same samples, without downloads or a running oscillator.
export const sampleRate = 44100
export const notificationSounds = { task: 'reminder', focus: 'phaseEnd' }

// Each note is [offset in ms, Hz, decay in ms, level]. Longer notes let
// the glassy upper partials ring, short ones have a wooden attack.
const scores = {
  tap: [[0, 385, 63, 0.11]],
  tick: [[0, 1060, 29, 0.058]],
  tock: [[0, 835, 32, 0.052]],
  hour: [
    [0, 440, 780, 0.15],
    [170, 587.33, 1040, 0.13],
  ],
  create: [
    [0, 440, 138, 0.16],
    [57, 659.26, 218, 0.14],
  ],
  step: [
    [0, 587.33, 120, 0.13],
    [45, 739.99, 165, 0.12],
  ],
  complete: [
    [0, 587.33, 280, 0.22],
    [74, 739.99, 320, 0.18],
    [153, 880, 445, 0.22],
  ],
  reopen: [
    [0, 369.99, 177, 0.16],
    [60, 493.88, 258, 0.16],
  ],
  cancel: [
    [0, 493.88, 152, 0.15],
    [75, 329.63, 305, 0.16],
  ],
  remove: [
    [0, 370, 68, 0.14],
    [48, 247, 112, 0.16],
  ],
  schedule: [
    [0, 880, 304, 0.12],
    [85, 739.99, 375, 0.13],
  ],
  start: [
    [0, 293.66, 390, 0.18],
    [110, 440, 485, 0.17],
  ],
  pause: [
    [0, 440, 215, 0.14],
    [72, 293.66, 238, 0.14],
  ],
  reminder: [
    [0, 587.33, 810, 0.38],
    [160, 880, 900, 0.34],
    [595, 739.99, 780, 0.3],
    [755, 880, 1150, 0.32],
  ],
  phaseEnd: [
    [0, 440, 950, 0.36],
    [210, 659.26, 960, 0.32],
    [470, 587.33, 1280, 0.34],
  ],
}

export function renderSound(name) {
  const score = scores[name]
  const frames = (ms) => Math.round((ms * sampleRate) / 1000)
  const samples = new Float32Array(Math.max(...score.map(([at, , length]) => frames(at) + frames(length))))
  for (const [at, frequency, length, level] of score) {
    const start = frames(at)
    const count = frames(length)
    const short = length < 100
    const bell = length > 600
    const attack = frames(short ? 1.1 : bell ? 9 : 3.7)
    const damping = short ? 5 : bell ? 3 : 3.4
    for (let i = 0; i < count; i++) {
      const t = i / sampleRate
      const decay = (1 - i / count) ** damping
      const gain = level * Math.min(1, i / attack) * decay
      // Brief pitch bend on impact. Overtones fade before the fundamental.
      const phase = 2 * Math.PI * frequency * (t + (short ? 0.002 : 0.00006) * (1 - Math.exp(-260 * t)))
      // A quiet lower octave warms the plucks. Close partials give bells a slight shimmer.
      const body = bell
        ? 0.67 * Math.sin(phase) + 0.21 * Math.sin(phase * 1.0033) + 0.29 * Math.sin(phase * 0.5)
        : short
          ? Math.sin(phase)
          : 0.83 * Math.sin(phase) + 0.22 * Math.sin(phase * 0.5)
      const strike = short
        ? 0.6 * Math.sin(phase * 2.71) + 0.28 * Math.sin(phase * 4.17) + 0.18 * Math.sin(phase * 6.37)
        : 0.21 * Math.sin(phase * 2.006) + 0.09 * Math.sin(phase * 3.97)
      samples[start + i] += gain * (body + strike * decay)
    }
  }
  return samples
}
