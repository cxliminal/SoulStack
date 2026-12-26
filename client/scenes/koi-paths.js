// Time is measured in seconds and the coordinate system uses viewport heights.
// Compute the exact derivative of every path, including the slow meander, once
// per frame. A point at positive local x is always towards the nose.
const orbits = [
  // center, ellipse, angular speed, phase, meander, frequency, phase offset
  [-0.231, -0.105, 0.119, 0.198, 0.18, 0, 0.019, 0.022, 0.43, 0.61, 0, 0],
  [0.231, -0.146, 0.115, 0.182, 0.145, 1.35, 0.021, 0.028, 0.37, 0.53, Math.PI / 2, 0],
  [0.008, 0.288, 0.27, 0.066, 0.092, -1.18, 0.03, 0.012, 0.29, 0.43, 0, Math.PI / 2],
]

export function koiPaths(seconds, aspect, values = new Float32Array(12)) {
  for (let i = 0; i < orbits.length; ++i) {
    const [cx, cy, rx, ry, omega, start, dx, dy, fx, fy, ox, oy] = orbits[i]
    const phase = start + seconds * omega
    const a = phase * fx + ox
    const b = phase * fy + oy
    const offset = i * 4
    values[offset] = (cx + rx * Math.cos(phase) + dx * Math.sin(a)) * aspect
    values[offset + 1] = cy + ry * Math.sin(phase) + dy * Math.sin(b)
    values[offset + 2] = (-rx * Math.sin(phase) + dx * fx * Math.cos(a)) * omega * aspect
    values[offset + 3] = (ry * Math.cos(phase) + dy * fy * Math.cos(b)) * omega
  }
  return values
}
