import { renderAmbience } from '../shared/focus-ambience.mjs'

// Blend the final two seconds back into the beginning at equal power. The
// sample immediately before the loop point now leads naturally into frame 0.
self.onmessage = ({ data: id }) => {
  const rate = 24000
  const channels = renderAmbience(id, rate, 48, Math.floor(Math.random() * 0x7fffffff))
  const fade = 2 * rate
  const length = channels[0].length - fade
  let energy = 0,
    peak = 0
  for (const channel of channels) {
    for (let i = 0; i < fade; i++) {
      const angle = ((i / fade) * Math.PI) / 2
      channel[i] = channel[length + i] * Math.cos(angle) + channel[i] * Math.sin(angle)
    }
    for (let i = 0; i < length; i++) {
      energy += channel[i] ** 2
      peak = Math.max(peak, Math.abs(channel[i]))
    }
  }
  const target = ['amb-white', 'amb-snow'].includes(id) ? 0.032 : 0.06
  const gain = Math.min(target / Math.sqrt(energy / (2 * length)), 0.83 / peak)
  for (const channel of channels) for (let i = 0; i < length; i++) channel[i] *= gain
  self.postMessage(
    { channels, length, rate },
    channels.map((channel) => channel.buffer),
  )
}
