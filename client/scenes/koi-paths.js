import { segments, shoulder, smooth, strokeTime, swim } from './koi-swim.js'
export { segments }

// Control points in percent of the pond. The three courses share open water
// at different times. Keep the lower right clear of the large lotus bed.
// prettier-ignore
const courses = [
  [
    [36,53], [33,38], [37,22], [54,16], [77,22], [81,34], [80,46], [70,52], [50,49], [51,20],
    [34,16], [21,17], [13,33], [18,52], [16,69], [21,81], [34,85], [47,81], [50,71], [49,57],
  ],
  [
    [63,20], [79,24], [83,34], [82,50], [72,55], [54,54], [48,34], [39,22], [24,23], [14,30],
    [13,53], [20,72], [34,73], [44,70], [47,53], [42,41], [32,32], [35,12], [42,7], [58,5],
  ],
  [
    [53,29], [62,37], [63,57], [56,70], [48,80], [38,85], [26,82], [21,73], [23,55], [33,54],
    [44,40], [51,30], [66,31], [72,40], [71,59], [60,66], [47,64], [35,55], [35,36], [41,29],
  ],
].map(course => course.map((_, i) => [polynomial(course,i,0), polynomial(course,i,1)]))

// Periodic uniform quintic B-spline. Precompute the two polynomials per span
// so sampling a tangent anywhere along the spine costs no frame history.
function polynomial(course, index, axis) {
  const at = (k) => course[(index + k + course.length) % course.length][axis]
  const a = at(-2),
    b = at(-1),
    c = at(0),
    d = at(1),
    e = at(2),
    f = at(3)
  return [
    a + 26 * b + 66 * c + 26 * d + e,
    5 * (-a - 10 * b + 10 * d + e),
    10 * (a + 2 * b - 6 * c + 2 * d + e),
    10 * (-a + 2 * b - 2 * d + e),
    5 * (a - 4 * b + 6 * c - 4 * d + e),
    -a + 5 * b - 10 * c + 10 * d - 5 * e + f,
  ].map((x) => x / 12000)
}

function position(p, u) {
  return p[0] + u * (p[1] + u * (p[2] + u * (p[3] + u * (p[4] + u * p[5]))))
}

function tangent(p, u) {
  return p[1] + u * (2 * p[2] + u * (3 * p[3] + u * (4 * p[4] + u * 5 * p[5])))
}

const tau = 2 * Math.PI
const secondsPerSpan = 3.8
const lengths = [0.223, 0.184, 0.145]
const tempo = [0.69, 0.78, 0.85]
const phase = [2.6, 4.6, 1.9]

function spanAt(course, u) {
  return course[((Math.floor(u) % course.length) + course.length) % course.length]
}

function surgeAt(pulse, drift) {
  return 0.063 * Math.sin(pulse) + 0.05 * Math.sin(drift)
}

// Compare the expected directions at the head before and after loading.
// The centre of the skull is about a quarter length ahead of the guide.
function bearing(i, seconds, w, h, length) {
  const u = seconds / secondsPerSpan + 5 + surgeAt(seconds * tempo[i] + phase[i], seconds * 0.267 + i * 2.19)
  const [x, y] = spanAt(courses[i], u)
  const f = u - Math.floor(u)
  const q = u + (0.244 * length) / Math.hypot(tangent(x, f) * w, tangent(y, f) * h)
  const [a, b] = spanAt(courses[i], q)
  const t = q - Math.floor(q)
  return Math.atan2(tangent(b, t) * h, tangent(a, t) * w)
}

function headingChange(i, seconds, w, h, length) {
  const delta = bearing(i, seconds + 1.32, w, h, length) - bearing(i, seconds - 0.24, w, h, length)
  return Math.tanh(1.94 * Math.atan2(Math.sin(delta), Math.cos(delta)))
}

// Sample by absolute time, including the small speed surges between glides.
// Values are x, y, dx/dt, dy/dt in viewport heights, y positive downwards.
function sample(i, seconds, aspect, values, offset, pose) {
  const pulse = seconds * tempo[i] + phase[i]
  const drift = seconds * 0.267 + i * 2.19
  const surge = surgeAt(pulse, drift)
  const rate = 1 / secondsPerSpan + 0.063 * tempo[i] * Math.cos(pulse) + 0.05 * 0.267 * Math.cos(drift)
  const u = seconds / secondsPerSpan + 5 + surge
  const course = courses[i]
  const [x, y] = spanAt(course, u)
  const f = u - Math.floor(u)
  const w = Math.min(2.1, aspect)
  // The portrait crop is anchored on the right, bringing the flowers up
  // under the shoal. Compress the route, never the anatomy of a swimmer.
  const h = 0.6 + 0.4 * smooth(0.43, 1.58, aspect)
  const dx = tangent(x, f) * w,
    dy = tangent(y, f) * h
  values[offset] = (position(x, f) - 0.5) * w
  values[offset + 1] = (position(y, f) - 0.12) * h - 0.38
  values[offset + 2] = dx * rate
  values[offset + 3] = dy * rate
  if (!pose) return
  const length = lengths[i] * Math.min(1, aspect * 0.8 + 0.33)
  const distance = Math.hypot(dx, dy)
  const speed = (distance * rate) / length
  pose.turn = followCourse(pose.bones, course, u, w, h, length)
  const drive = smooth(-0.85, 0.68, Math.cos(pulse + 0.62) + 0.22 * Math.cos(drift + 0.4))
  pose.length = length
  swim(pose, i, seconds, speed, drive, (start) => headingChange(i, start, w, h, length))
  pose.depth =
    0.32 + i * 0.13 + 0.18 * Math.sin(seconds * 0.32 + phase[i]) + 0.09 * Math.sin(seconds * 0.63 + i)
  pose.fin = (seconds * (2.51 + i * 0.39) + i * 2.9 + 0.54 * Math.sin(pulse)) % (2 * tau)
}

function followCourse(bones, course, u, w, h, length) {
  // Walk by arc length in each direction from the centre of mass.
  // The midpoint correction is important where a tight turn slows the fish.
  // Ease the curvature out through the rigid skull and the flexible tail.
  for (let dir = -1; dir <= 1; dir += 2) {
    let q = u
    for (let k = shoulder; k >= 0 && k <= segments; k += dir) {
      const [a, b] = spanAt(course, q)
      const r = q - Math.floor(q)
      const tx = tangent(a, r) * w,
        ty = tangent(b, r) * h
      bones[k * 4 + 2] = Math.atan2(ty, tx)
      const s = (k + 0.5 * dir) / segments
      const ds = ((-dir * length) / segments) * smooth(0.055, 0.178, s) * (1 - smooth(0.64, 0.85, s))
      const mid = q + (0.5 * ds) / Math.hypot(tx, ty)
      const [ax, ay] = spanAt(course, mid)
      const v = mid - Math.floor(mid)
      q += ds / Math.hypot(tangent(ax, v) * w, tangent(ay, v) * h)
    }
  }
  // Signed angle between the shoulders and the tail stalk.
  const bend = bones[4 * 5 + 2] - bones[4 * 21 + 2]
  return Math.tanh(1.55 * Math.atan2(Math.sin(bend), Math.cos(bend)))
}

function createKoiPose() {
  return { bones: new Float32Array((segments + 1) * 4) }
}

export function koiPaths(seconds, aspect, values = new Float32Array(12), poses) {
  for (let i = 0; i < courses.length; ++i) sample(i, seconds, aspect, values, i * 4, poses?.[i])
  return values
}

export function createShoal() {
  const poses = courses.map(createKoiPose)
  const fish = new Float32Array(12)
  const wakes = new Float32Array(24)
  const directions = new Float32Array(12)
  const past = createKoiPose()
  const point = new Float64Array(4)
  // The two most recent strokes cover the decay even for the fastest fish.
  // Cache their origins between strokes and invalidate on crop changes.
  const emitted = new Float64Array(6)
  const latest = []
  let lastAspect
  return {
    poses,
    fish,
    wakes,
    directions,
    update(seconds, aspect) {
      koiPaths(seconds, aspect, fish, poses)
      for (let i = 0; i < poses.length; i++) {
        const pose = poses[i]
        fish[i * 4 + 2] = pose.length
        fish[i * 4 + 3] = pose.depth
        const stroke = pose.stroke
        for (let n = 0; n < 2; n++) {
          const index = 2 * i + n
          const j = index * 4
          if (latest[i] !== stroke || lastAspect !== aspect) {
            emitted[index] = strokeTime(i, stroke - n)
            // Subtract the translation of the shoulder to recover the actual
            // tail sweep. A feathered return should leave very little trace.
            const tail = (segments - 2) * 4
            const root = shoulder * 4
            const b = past.bones
            const dt = 0.14
            sample(i, emitted[index] - dt, aspect, point, 0, past)
            const x = b[tail] - b[root]
            const y = b[tail + 1] - b[root + 1]
            sample(i, emitted[index], aspect, point, 0, past)
            const dx = b[tail] - b[root] - x
            const dy = b[tail + 1] - b[root + 1] - y
            const travel = Math.max(1e-8, Math.hypot(dx, dy))
            directions[index * 2] = dx / travel
            directions[index * 2 + 1] = dy / travel
            wakes[j] = point[0] + past.length * b[tail]
            wakes[j + 1] = point[1] + past.length * b[tail + 1]
            wakes[j + 3] = smooth(0.09, 0.65, travel / dt) * past.effort * (1 - past.depth)
          }
          wakes[j + 2] = Math.max(0, (seconds - emitted[index]) / 2.15)
        }
        latest[i] = stroke
      }
      lastAspect = aspect
    },
  }
}
