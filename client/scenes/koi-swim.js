// One joint per cross-section, from the lips through the flexible caudal fin.
export const segments = 32 // matches spine[33] in koi.vert
export const shoulder = (segments * 3) / 8

// A single flick carries the fish into a glide. A closer pair instead loads
// the opposite side before the first wave reaches the end of the fin.
// [time to next flick, signed muscle impulse, stretch of this contraction]
// prettier-ignore
const strokes = [
  [1.72,  .89, 1.05], [ .74, -.95, .97], [2.36,  .81, .94],
  [2.08,  .65, 1.13], [1.47, -.81, .97], [2.74,  .75, 1.08],
  [ .83, -1.0, 1.01], [1.94,  .89, .97], [1.81, -.58, 1.15],
  [2.45, -.91, 1.06], [ .69,  .98, .92], [2.18, -.75, .95],
  [1.63,  .78, 1.09], [2.17, -.86, 1.02], [2.56,  .61, 1.14],
]
const starts = [0]
for (const [gap] of strokes) starts.push(starts[starts.length - 1] + gap)
const period = starts[strokes.length]
// Different entry points and clocks keep the three fish out of step.
const cadence = [0.914, 1.017, 1.094]
const origin = [8.33, 2.45, 24.5]
const release = 1.23

export function smooth(lo, hi, x) {
  const f = Math.min(1, Math.max(0, (x - lo) / (hi - lo)))
  return f * f * (3 - 2 * f)
}

// Start and end the yaw and forward push at zero acceleration.
function ease(lo, hi, x) {
  const f = Math.min(1, Math.max(0, (x - lo) / (hi - lo)))
  return f * f * f * (10 + f * (6 * f - 15))
}

// Slightly faster contraction than release. The value, velocity and
// acceleration all go to zero at both ends, including on a lone flick.
// t³ (1-t)⁴ has its maximum at 3/7.
const peak = (3 / 7) ** 3 * (4 / 7) ** 4
function contraction(t) {
  if (t <= 0 || t >= 1) return 0
  const r = (1 - t) * (1 - t)
  return (t * t * t * r * r) / peak
}

function clock(i, t) {
  return t * cadence[i] + origin[i] + 0.16 * Math.sin(t * 0.39 + i * 3.81)
}

function lastStroke(time, delay = 0) {
  const lap = Math.floor(time / period)
  const offset = time - lap * period
  let k = strokes.length - 1
  while (k >= 0 && starts[k] + delay * strokes[k][2] > offset) --k
  return lap * strokes.length + k
}

function row(index) {
  return ((index % strokes.length) + strokes.length) % strokes.length
}

function startOf(index) {
  return Math.floor(index / strokes.length) * period + starts[row(index)]
}

// Recover the exact time of the start of a contraction or a tail push.
export function strokeTime(i, index, delay = release) {
  const target = startOf(index) + delay * strokes[row(index)][2]
  let t = (target - origin[i]) / cadence[i]
  for (let j = 0; j < 5; j++) t += (target - clock(i, t)) / cadence[i]
  return t
}

// Precompute the delay and the bending envelope along the spine. The skull
// leads, the shoulder barely yields, the tail stalk does most of the work.
// The unsupported fin lags behind the stalk, even after the trunk unbends.
const sections = Array.from({ length: segments + 1 }, (_, k) => {
  const s = k / segments
  const back = smooth(0.17, 0.82, s)
  const fin = smooth(0.66, 1, s)
  return {
    follow: 0.7 - 0.29 * smooth(0.31, 0.86, s),
    stiffness: 1 - smooth(0.17, 0.47, s),
    lag: 0.07 + 0.78 * Math.pow(Math.max(0, (s - 0.17) / 0.83), 1.34) + 0.024 * fin,
    width: 1.33 - 0.27 * back + 0.116 * fin,
    amplitude: 0.62 * back + 0.4 * fin,
    fin,
    trunk: smooth(0.19, 0.49, s) * (1 - smooth(0.69, 0.96, s)),
  }
})

const reboundStart = 0.685
const reboundDuration = 0.78
// Include every contraction whose last trailing ray could still be moving.
const maxAge = Math.max(
  2.34,
  ...sections.map(({ lag, width, trunk }) => lag + (width + 0.15 * trunk) * (reboundStart + reboundDuration)),
)
const history = maxAge * Math.max(...strokes.map(([, , duration]) => duration))

// The guide describes the long, smooth route through the pond. Preserve its
// nose position, but let the body swing around the head as a turn develops.
function restPose(b) {
  const head = b[2]
  let x = 0,
    y = 0
  for (let k = 1; k <= shoulder; k++) {
    const a = b[k * 4 - 2],
      next = b[k * 4 + 2]
    const dx = Math.cos(a) + Math.cos(next),
      dy = Math.sin(a) + Math.sin(next)
    const scale = 1 / (segments * Math.hypot(dx, dy))
    x += dx * scale
    y += dy * scale
  }
  // Relax the rear of the fish toward its new heading between strokes,
  // instead of holding the entire length on a fixed turning radius.
  for (let k = 0; k <= segments; k++) {
    const j = k * 4
    const delta = b[j + 2] - head
    b[j + 2] = head + sections[k].follow * Math.atan2(Math.sin(delta), Math.cos(delta))
  }

  b[0] = x
  b[1] = y
}

function contract(b, age, force, steering, paired) {
  for (let k = 0; k <= segments; k++) {
    const { amplitude, lag, width, fin, trunk } = sections[k]
    // In a bend the inside flank stays contracted a little longer.
    // When cruising, most of the work moves back toward the tail.
    const bend = trunk * steering
    const t = (age - lag + 0.082 * bend) / (width + 0.15 * bend)
    const relax = paired ? 0 : fin * contraction((t - reboundStart) / reboundDuration)
    b[4 * k + 2] += force * amplitude * (1 - 0.28 * trunk + 0.53 * bend) * (contraction(t) - 0.165 * relax)
  }
}

export function swim(pose, i, seconds, speed, drive, intentAt) {
  const b = pose.bones
  const head = b[2]
  restPose(b)
  const time = clock(i, seconds)
  const power = 0.77 + 0.14 * drive + 0.09 * smooth(0.08, 0.31, speed)
  let effort = 0,
    lead = 0,
    advance = 0,
    brake = 0,
    scull = 0
  // Overlapping strokes add in joint angle, never in link length. Evaluate
  // directly in scene time so a seek, dropped frame or resize is repeatable.
  const earliest = lastStroke(time - history)
  for (let index = lastStroke(time); index > earliest; index--) {
    const elapsed = time - startOf(index)
    const n = row(index)
    const [gap, impulse, duration] = strokes[n]
    const age = elapsed / duration
    const second = strokes[row(index - 1)][0] < 1
    // A muscle wave already travelling backwards cannot change direction
    // halfway down the fish. Choose the turn once, at the start of the bout.
    const start = strokeTime(i, second ? index - 1 : index, 0)
    const intent = intentAt(start)
    const steering = smooth(0.23, 0.57, Math.abs(intent))
    // In a turn the first contraction brings head and tail to the inside
    // (C-bend). A second flick countersteers as the fish straightens.
    const steer = ((second ? 0.84 : -1) * intent) / (0.16 + 0.84 * Math.abs(intent))
    const side = (1 - steering) * Math.sign(impulse) + steering * steer
    const strength = Math.abs(impulse) * power
    const force = strength * side
    const load = ease(0, 0.58, age) * (1 - ease(0.58, 1.66, age))
    const push = smooth(0.19, 0.71, age) * (1 - smooth(1.38, 2.06, age))
    effort += (1 - effort) * push * Math.abs(force)
    // The snout takes a short lead into the turn then the shoulder follows.
    // Straight-ahead half strokes need only a small balancing recoil.
    const yaw = 0.034 + (0.022 + 0.089 * Math.abs(intent)) * smooth(0.064, 0.156, speed)
    lead -= yaw * force * load * (second ? 0.25 : 1)
    brake += load * strength * intent * (second ? 0.27 : 1)
    scull += force * smooth(0.13, 0.62, age) * (1 - smooth(0.63, 1.41, age))
    // Store a little forward travel while loading, release it during the
    // power stroke, then lose speed to drag. Net offset after a bout is zero.
    advance += 0.211 * speed * Math.abs(force) * (ease(0.62, 1.63, age) - ease(0, 2.34, age))

    contract(b, age, force, steering * (second ? 0.16 : 1), gap < 1)
  }

  // Rotate about a point just behind the lips. Integrating unit tangents
  // from there keeps the mouth on course and the skin from telescoping.
  const pivot = 0.039 + 0.038 * smooth(0.105, 0.18, speed)
  b[0] += advance * Math.cos(head) - pivot * lead * Math.sin(head)
  b[1] += advance * Math.sin(head) + pivot * lead * Math.cos(head)
  // With the muscles relaxed, a small amount of passive drift remains on
  // the unsupported rays. It is slower than a push and cannot propel a fish.
  const drift =
    (1 - effort) * (0.041 * Math.sin(seconds * 1.86 + 2.7 * i) + 0.022 * Math.sin(seconds * 2.77 + i))
  for (let k = 0; k <= segments; k++) {
    const j = k * 4
    const angle = b[j + 2] + lead * sections[k].stiffness + drift * sections[k].fin
    b[j + 2] = Math.cos(angle)
    b[j + 3] = Math.sin(angle)
    if (k) {
      const tx = b[j + 2] + b[j - 2],
        ty = b[j + 3] + b[j - 1]
      const scale = 1 / (segments * Math.hypot(tx, ty))
      b[j] = b[j - 4] - tx * scale
      b[j + 1] = b[j - 3] - ty * scale
    }
  }
  pose.effort = effort
  pose.brake = brake
  pose.scull = scull
  pose.stroke = lastStroke(time, release)
  const stalk = 4 * Math.round(0.69 * segments),
    tip = 4 * segments
  pose.flex = b[stalk + 2] * b[tip + 3] - b[stalk + 3] * b[tip + 2]
}
