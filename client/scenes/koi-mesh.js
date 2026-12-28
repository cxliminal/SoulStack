// Sections of the carp, from the lips to the caudal peduncle. The first
// three values register the curved markings on koi-top.png to a straight
// skeleton (texture row, centre, radius in pixels). The last is the vertical
// radius of the body, in the same scale. The image supplies colour only.
// prettier-ignore
const sections = [
  [16,474,14,12], [22,474,28,20], [38,473,47,34], [58,473,58,49],
  [91,472,68,64], [124,473,80,76], [145,473,93,83], [161,473,97,88],
  [180,473,94,94], [218,473,104,107], [260,472,114,118], [310,471,122,130],
  [366,469,126,141], [430,467,127,149], [500,465,128,154], [558,462,127,153],
  [620,456,118,145], [684,449,102,129], [740,433,88,111], [780,417,81,99],
  [820,400,74,88], [860,386,66,80], [900,374,58,72], [940,368,51,65],
  [980,365,47,59], [1020,366,44,54], [1060,370,40,49], [1100,378,35,44],
  [1130,389,32,38], [1158,405,19,21], [1172,413,2,3],
]

export function koiMesh() {
  const vertices = [],
    indices = []
  // Body 0, paired fins ±1 and ±2, tail 3, eyes 4, barbels 5.
  function grid(rows, columns, point) {
    const start = vertices.length / 10
    for (let i = 0; i <= rows; i++) {
      for (let j = 0; j <= columns; j++) {
        // Local position (axial, lateral, elevation), normal, skin UV,
        // part ID and ray weight. IDs match the branches in koi.vert.
        const [s, x, z, nx, ny, nz, u, v, fin, r] = point(i, j / columns)
        vertices.push(s, x, z, nx, ny, nz, u / 985, v / 1533, fin, r)
        if (i && j) {
          const b = start + i * (columns + 1) + j
          const a = b - columns - 1
          indices.push(a - 1, a, b, b, b - 1, a - 1)
        }
      }
    }
  }

  // Paired fins have their own hinge and flexible rays. Render membranes
  // before the opaque trunk so a folded fin disappears under the body.
  // prettier-ignore
  const fan = [[599,328],[654,342],[704,368],[743,410],[762,445],[766,462],
               [754,477],[718,482],[667,479],[621,462],[589,438]]
  for (const side of [-1, 1]) {
    for (const rear of [false, true]) {
      grid(fan.length - 1, 10, (i, r) => {
        const root = 335 + (67 * i) / (fan.length - 1)
        const u = 589 + (fan[i][0] - 589) * r
        const v = root + (fan[i][1] - root) * r
        const s = (rear ? 0.485 : 0.211) + ((v - 328) / 1500) * (rear ? 0.72 : 1.12)
        const x = (rear ? 0.043 : 0.068) + ((u - 589) / 1500) * (rear ? 0.53 : 1.08)
        return [s, side * x, -0.02 - 0.014 * r * r, 0, side * 0.3, 1, u, v, side * (rear ? 2 : 1), r]
      })
    }
  }

  // Forked tail. Each ray follows a different distance along the last
  // vertebrae, then spreads above or below the axis of the caudal fin.
  // prettier-ignore
  const lobes = [
    [382,1432,.938], [380,1472,.972], [391,1508,.985], [404,1499,.982],
    [416,1471,.971], [429,1440,.959], [442,1411,.948], [456,1385,.941],
    [476,1338,.94], [512,1367,.945], [542,1386,.955], [571,1404,.967],
    [593,1418,.981], [610,1422,.996], [622,1412,1], [622,1391,.987], [607,1360,.951],
  ]
  grid(lobes.length - 1, 20, (i, r) => {
    const [tu, tv, end] = lobes[i]
    const side = (2 * i) / (lobes.length - 1) - 1
    // Follow the curved tail in the source, avoiding the transparent
    // wedges on both sides of the narrow stalk.
    const v = 1092 + (tv - 1092) * r
    const a = 377 + 20 * side,
      b = 427 + 36 * side,
      c = 484 + 85 * side
    const u =
      v < 1200
        ? a + ((b - a) * (v - 1092)) / 108
        : v < 1310
          ? b + ((c - b) * (v - 1200)) / 110
          : c + ((tu - c) * (v - 1310)) / (tv - 1310)
    const s = 0.716 + (end - 0.716) * r
    const spread = side * (0.019 + 0.094 * r ** 1.64)
    return [s, 0, spread, 0, -1, 0, u, v, 3, r]
  })

  grid(sections.length - 1, 28, (i, t) => {
    const [v, mid, r, h] = sections[i]
    const a = sections[Math.max(0, i - 1)],
      b = sections[Math.min(sections.length - 1, i + 1)]
    const slope = (b[2] - a[2]) / (b[0] - a[0])
    const x = Math.sin(2 * Math.PI * t),
      z = Math.cos(2 * Math.PI * t)
    const s = (v - 16) / 1500
    return [s, (x * r) / 1440, (z * h) / 1500, slope, x, (z * r) / h, mid + x * (r - 3), v + 1, 0, 0]
  })

  for (const side of [-1, 1]) {
    // Small convex eyes sit in the sides of the skull, just above the gills.
    grid(8, 12, (i, t) => {
      const a = (i / 8 - 0.5) * Math.PI
      const x = Math.sin(a),
        y = Math.cos(a) * Math.sin(t * 2 * Math.PI)
      const z = Math.cos(a) * Math.cos(t * 2 * Math.PI)
      return [
        0.094 - 0.015 * y,
        side * (0.059 + 0.009 * x),
        0.022 + 0.014 * z,
        y,
        side * x,
        z,
        473,
        160,
        4,
        x,
      ]
    })
    // A pair of short tapered barbels at the corners of the mouth.
    grid(12, 1, (i, r) => {
      const k = i / 12
      const width = (r - 0.5) * 0.005 * (1 - 0.85 * k)
      const s = 0.023 + 0.036 * k * k - 0.006 * Math.sin(k * Math.PI)
      return [
        s + width,
        side * (0.031 + 0.054 * k * (1.74 - k) - width),
        -0.01 - 0.01 * k,
        0,
        0,
        1,
        462,
        44,
        5,
        k,
      ]
    })
  }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) }
}
