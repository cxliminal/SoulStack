// Retain repeated timestamps and sort once. Offset tags are in milliseconds.
export function parseLyrics(value = '') {
  const source = String(value || '')
  const offset = Number(source.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0) / 1000
  const lines = []
  for (const line of source.split(/\r?\n/)) {
    const pattern = /\[(\d{1,3}):([0-5]\d(?:\.\d{1,3})?)\]/g
    const stamps = [...line.matchAll(pattern)]
    const text = line.replace(pattern, '').trim()
    for (const [, minutes, seconds] of stamps) {
      if (text) lines.push([Math.max(0, Number(minutes) * 60 + Number(seconds) + offset), text])
    }
  }
  return lines.sort((a, b) => a[0] - b[0])
}

export function plainLyrics(value = '') {
  return String(value || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((line) => line && !/^\[(ar|ti|al|by|offset|length|re|ve):.*\]$/i.test(line))
}
