// Original procedural landscape artwork for SoulStack. Canvas only, no input
// images, fonts, online services, or running application required.
// Run from the repository root, then run node scripts/render-wallpapers.mjs.
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const output = {
  tide: 'tide',
  twilight: 'twilight',
  grove: 'scenes/grove',
  ink: 'scenes/ink',
  lotus: 'scenes/lotus',
  riviera: 'scenes/riviera',
}

function paint(name) {
  const W = 1600,
    H = 1000,
    scale = 1.28
  const canvas = document.createElement('canvas')
  canvas.width = W * scale
  canvas.height = H * scale
  const ctx = canvas.getContext('2d', { alpha: false })
  ctx.scale(scale, scale)
  const { sin, cos, exp, abs, pow, sqrt, PI, floor, min, max, hypot } = Math
  const tau = PI * 2
  let state = 1821
  for (const c of name) state = Math.imul(state, 31) + c.charCodeAt(0)
  function random(lo = 0, hi = 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return lo + (hi - lo) * (state / 4294967296)
  }
  const pick = (list) => list[floor(random(0, list.length))]
  const mix = (a, b, f) => a + (b - a) * f
  const fade = (x) => x * x * (3 - 2 * x)
  const table = Float32Array.from({ length: 65536 }, () => random(-1, 1))
  function noise(x, y) {
    const i = floor(x),
      j = floor(y)
    const p = fade(x - i),
      q = fade(y - j)
    const k = i & 255,
      l = (i + 1) & 255,
      h = (j & 255) << 8,
      t = ((j + 1) & 255) << 8
    return mix(mix(table[h + k], table[h + l], p), mix(table[t + k], table[t + l], p), q)
  }
  function hills(x, seed) {
    return (
      noise(x, seed) +
      0.47 * noise(2.13 * x, seed + 30) +
      0.22 * noise(5.7 * x, seed + 20) +
      0.11 * noise(17 * x, seed + 50) +
      0.048 * noise(42 * x, seed + 71) +
      0.025 * noise(110 * x, seed + 2)
    )
  }
  function colors(g, stops) {
    stops.forEach((c, i) => g.addColorStop(i / (stops.length - 1), c))
    return g
  }
  const grad = (y, end, ...stops) => colors(ctx.createLinearGradient(0, y, 0, end), stops)
  function rect(x, y, w, h, color) {
    ctx.fillStyle = color
    ctx.fillRect(x, y, w, h)
  }
  const wash = (...stops) => rect(0, 0, W, H, grad(0, H, ...stops))
  function glow(x, y, w, h, color) {
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(w, h)
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    g.addColorStop(0, color)
    g.addColorStop(1, color.slice(0, 7) + '00')
    rect(-1, -1, 2, 2, g)
    ctx.restore()
  }
  function path(points, fill, stroke, width = 1) {
    ctx.beginPath()
    for (const [x, y] of points) ctx.lineTo(x, y)
    if (fill) {
      ctx.closePath()
      ctx.fillStyle = fill
      ctx.fill()
    }
    if (stroke) {
      ctx.strokeStyle = stroke
      ctx.lineWidth = width
      ctx.stroke()
    }
  }
  function dot(x, y, w, h, color, a = 0) {
    ctx.beginPath()
    ctx.ellipse(x, y, w, h, a, 0, tau)
    ctx.fillStyle = color
    ctx.fill()
  }
  function ridge(height, base, color, step = 2) {
    const pts = [[-2, base]]
    for (let x = -2; x <= W + 2; x += step) pts.push([x, height(x)])
    pts.push([W + 2, base])
    path(pts, color)
  }
  function branches(x, y, h, color) {
    rect(x - h * 0.012, y - h, h * 0.024, h, color)
    for (let n = 0; n < 20; n++) {
      const top = y - h + n * h * 0.043
      const w = h * (0.018 + n * 0.007) * random(0.72, 1.28)
      path(
        [
          [x, top],
          [x - w, top + h * 0.14],
          [x, top + h * 0.095],
          [x + w * 1.1, top + h * 0.15],
        ],
        color,
      )
    }
  }
  function sea(horizon, stops, light, dark) {
    rect(0, horizon, W, H - horizon, grad(horizon, H, ...stops))
    for (let i = 0; i < 6800; i++) {
      const x = random(0, W),
        y = random(horizon, H),
        t = (y - horizon) / (H - horizon)
      const d = random(0.9, 2.6) * (0.24 + t)
      const w = random(8, 65) * d
      const wave = (x) => y + d * (sin(x * 0.019 + y * 0.09) + hills(x * 0.01, y * 0.17))
      ctx.globalAlpha = random(0.05, 0.38)
      path(
        [
          [x, wave(x)],
          [x + w * 0.5, wave(x + w * 0.5)],
          [x + w, wave(x + w)],
          [x + w * 0.5, wave(x + w * 0.5) + d * random(0.45, 1.8)],
        ],
        random() > 0.54 ? light : dark,
      )
    }
    ctx.globalAlpha = 1
  }
  // The horizon and column of reflections correspond to tide.glsl.
  function fjord(night) {
    const h = night ? 550 : 411,
      x0 = night ? 372 : 512
    rect(
      0,
      0,
      W,
      h,
      night
        ? grad(0, h, '#0a1036', '#202658', '#393d80', '#567fb0', '#f5b59e')
        : grad(0, h, '#153972', '#397bb0', '#a09bc6', '#f2abac', '#ffd394'),
    )
    glow(x0, h - 124, 530, 480, night ? '#5f8bd398' : '#ffc895ea')
    if (night) {
      for (let i = 0; i < 2800; i++) {
        const x = random(0, W),
          y = random(0, h),
          sz = pow(random(), 9) * 1.25 + 0.24
        if (sz > 1.2) glow(x, y, 12, 12, '#9cd6ff66')
        dot(x, y, sz, sz, pick(['#b8ceeb8d', '#ffffffac', '#ffdab9b2']))
      }
    } else {
      for (let i = 0; i < 500; i++) {
        const x = random(0, W),
          y = random(15, h)
        glow(x, y, random(40, 270), random(2, 14), y < 180 ? '#f7d9c815' : '#ffddc931')
      }
    }
    const sy = night ? 186 : 288,
      r = night ? 43 : 59
    glow(x0, sy, 210, 210, night ? '#e4fcff52' : '#ffb768cd')
    dot(x0, sy, r, r, night ? '#fbffff' : '#fffbd6')
    for (let i = 0; i < 6; i++) {
      const tint = night
        ? ['#9a96bf', '#7a75a0', '#40457d', '#223570', '#162452', '#101b3c']
        : ['#d796a4', '#ad849e', '#756f96', '#4c5c89', '#294b77', '#11365e']
      const edge = i % 2 ? W : 0,
        size = random(335, 675)
      const height = (x) =>
        h -
        (6 - i) * 14 +
        77 -
        (45 * abs(x - x0)) / 620 -
        (98 + i * 9) * exp(-(((x - edge) / size) ** 2)) +
        (night ? 65 : 38) * hills(x / 177, 40 * i + 1)
      ridge(height, h, tint[i])
      if (night && i < 3) {
        for (let x = 0; x < W; x += 2) {
          const y = height(x)
          if (y > h - 110 || height(x + 7) < y - 4) continue
          const d = max(0, (h - 110 - y) * random(0.13, 0.5))
          path(
            [
              [x - 2, y],
              [x + 2, height(x + 2)],
              [x + d * 0.82, y + d],
              [x + d * 0.27, y + d * 0.28],
            ],
            '#e4c5d64c',
          )
        }
      }
      if (i === 5)
        for (let x = 0; x < W; x += 2) if (height(x) < h) branches(x, height(x) + 1, random(4, 16), tint[i])
    }
    sea(
      h,
      night
        ? ['#ab90b5', '#464e90', '#2b477d', '#1b2d5b', '#0e1539']
        : ['#edaca4', '#8e8db3', '#426a9c', '#165381', '#0b395d', '#052645'],
      night ? '#8fb6ea' : '#a0d8e9',
      '#132957',
    )
    glow(x0, h + 32, 360, 312, night ? '#ffd4da58' : '#ffc17ea1')
    for (let i = 0; i < 1400; i++) {
      const z = pow(random(), 2)
      const y = h + z * (H - h),
        x = x0 + (random() + random() - 1) * (190 + z * 310) + 25 * sin(0.03 * y)
      ctx.globalAlpha = pow(1 - z, 0.85) * random(0.3, 0.99)
      dot(x, y, random(0.8, 15) * (z + 0.48), random(0.3, 1.45), pick(['#fffbe3', '#ffc792', '#ffae72']))
    }
    ctx.globalAlpha = 1
    if (night) {
      const bank = (x) => h + 250 - 530 * pow(x / W, 4) + 26 * hills(x / 147, 11)
      for (let x = 912; x < W; x += 3) {
        const y = bank(x)
        if (y > h + 78) continue
        branches(x, y + 6, random(47, 167) + 0.37 * (x - 1370), '#0b122f')
      }
      const shore = (x) => h + 27 + max(0, x - 870) * 0.4 + hills(x / 135, 36) * 9
      const points = [[865, h + 27]]
      for (let x = 865; x < W + 6; x += 4) points.push([x, shore(x)])
      points.push([W, 190], [W, bank(W)], [1390, bank(1390)], [1210, h + 14])
      path(points, '#0b122f')
      for (let x = 929; x < W; x += 8)
        branches(x, shore(x) - 5, random(32, 85) + (x - 930) * random(0.12, 0.69), '#0a1028')
      for (let x = 0; x < 190; x += 7) branches(x, h + 47, random(52, 168) * (1 - x / 210), '#161e46')
      dot(10, h + 47, 210, 15, '#161e46')
    }
  }

  // Two halves with a centre rib, parallel veins and asymmetric margins.
  function blade(x, y, length, width, angle, pair) {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(angle)
    const curve = random(-0.48, 0.48) * width
    for (const side of [-1, 1]) {
      const curveAt = (t) => curve * t * t
      const widthAt = (t) =>
        width * side * (0.98 + 0.03 * sin(t * 63)) * pow(max(0, sin(PI * t)), 0.82) * (1.2 - 0.46 * t)
      const pts = []
      for (let i = 0; i <= 45; i++) pts.push([(length * i) / 45, curveAt(i / 45) + widthAt(i / 45)])
      for (let i = 45; i >= 0; i--) pts.push([(length * i) / 45, curveAt(i / 45)])
      const [a, b] = pair
      path(pts, side === 1 ? grad(-width, width, a, b) : grad(-width, width, b, a))
      if (side === -1) path(pts, '#041c2d3b')
      if (width > 14)
        for (let i = 2; i < 24; i++) {
          const t = i / 24,
            s = t ** 1.5
          path(
            [
              [s * length, curveAt(s)],
              [t * length, curveAt(t) + widthAt(t) * 0.97],
            ],
            null,
            '#ecffb436',
            width * 0.012,
          )
        }
    }
    path(
      Array.from({ length: 22 }, (_, i) => [(length * i) / 21, curve * (i / 21) ** 2]),
      null,
      '#f6f3a151',
      max(0.65, width * 0.023),
    )
    ctx.restore()
  }
  function forest() {
    wash('#558f70', '#285b54', '#06373a', '#031c2a')
    glow(1270, 0, 960, 660, '#ddf7b79f')
    for (let i = 0; i < 47; i++) {
      const x = random(-200, W + 160),
        w = random(7, 55)
      path(
        [
          [x, 0],
          [x + w, 0],
          [x + 20 + w * 1.6, H],
          [x - 90, H],
        ],
        '#04162441',
      )
    }
    for (let i = 0; i < 690; i++) {
      const x = random(0, W),
        y = random(0, H)
      glow(x, y, random(12, 95), random(12, 81), pick(['#f6ff9925', '#94e39446', '#0626256d']))
    }
    const palettes = [
      ['#165447', '#589050'],
      ['#07333d', '#268563'],
      ['#063634', '#306537'],
      ['#295939', '#8fb05c'],
    ]
    for (let i = 0; i < 92; i++) {
      const x = random(-100, W + 100),
        y = random(-100, H + 340)
      if (y < 250 && x > 940 && x < 1450) continue
      const size = random(97, 427)
      blade(x, y, size, size * random(0.082, 0.25), random(-2.9, 1), pick(palettes))
    }
    function frond(x, y, len, angle) {
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(angle)
      const bend = len * 0.24
      const stem = []
      for (let n = 0; n < 27; n++) {
        const t = n / 27
        const X = len * t,
          Y = t * t * bend,
          h = pow(1 - t, 0.42) * len * 0.355
        stem.push([X, Y])
        for (const s of [-1, 1])
          blade(
            X,
            Y,
            h * random(0.82, 1.07),
            len * 0.024 * (1 - t * 0.75),
            0.47 * t + s * (1.3 - 0.7 * t),
            pick(palettes),
          )
      }
      path(stem, null, '#bbbf668f', 2)
      ctx.restore()
    }
    frond(-16, -13, 914, 0.28)
    frond(1570, -80, 740, 2.29)
    frond(-30, 970, 821, -1.11)
    frond(1590, 1022, 866, -2.67)
    glow(1300, -25, 744, 638, '#dcffac85')
    glow(1130, 221, 469, 486, '#a7efa724')
    for (let i = 0; i < 179; i++) {
      const x = random(0, W),
        y = random(0, H),
        r = random(0.45, 3.4)
      glow(x, y, 6 * r, 6 * r, '#d6ff9940')
      dot(x, y, r, r, '#f4ffbb88')
    }
  }
  function pond() {
    wash('#aadabe', '#7ecfc4', '#ccedcf', '#83caba')
    for (let k = 0; k < 950; k++) {
      const x = random(0, W),
        y = random(0, H)
      glow(x, y, random(37, 184), random(25, 125), pick(['#fffac849', '#fcfff34b', '#25877f4c', '#45999633']))
    }
    for (let i = 0; i < 430; i++) {
      const x = random(0, W),
        y = random(0, H)
      ctx.beginPath()
      ctx.ellipse(x, y, random(18, 76), random(10, 45), 0, 0, random(0.4, 4))
      ctx.strokeStyle = '#f6ffe85a'
      ctx.lineWidth = random(0.3, 1.5)
      ctx.stroke()
    }
    function pad(x, y, r) {
      ctx.save()
      ctx.translate(x, y)
      ctx.scale(1, 0.78)
      ctx.rotate(random(0, tau))
      glow(11, 20, r * 1.45, r * 1.3, '#075a5380')
      const f = (a) => r * (1 + 0.042 * sin(6 * a) + 0.025 * sin(11 * a) + 0.019 * sin(22 * a))
      const pt = (a, k = 1) => [cos(a) * f(a) * k, sin(a) * f(a) * k]
      const outline = [[0, 0]]
      for (let a = 0.13; a < tau - 0.14; a += 0.027) outline.push(pt(a))
      const pair = pick([
        ['#247c72', '#7db878'],
        ['#639e63', '#d8df83'],
        ['#236e69', '#579a75'],
        ['#4e9566', '#bbd785'],
      ])
      path(outline, grad(-r, r, pair[1], pair[0]), '#edeeb992', r * 0.017)
      for (let n = 1; n < 19; n++) {
        const a = (n * tau) / 19
        path([[0, 0], pt(a - 0.025, 0.53), pt(a, 0.99)], null, '#f0ffb462', r * 0.012)
        for (let i = 0; i < 6; i++)
          path([pt(a, 0.3 + 0.11 * i), pt(a + 0.15, 0.43 + 0.1 * i)], null, '#e3ff9f34', r * 0.008)
      }
      dot(0, 0, r * 0.045, r * 0.045, '#e5f5ac')
      for (let i = 0; i < 4; i++) {
        const [u, v] = pt(random(1, 6), random(0.12, 0.78)),
          s = r * random(0.012, 0.055)
        dot(u, v, s, s, '#164f5377')
        dot(u - s * 0.22, v - s * 0.33, s * 0.81, s * 0.79, '#affaffaa')
        dot(u - s * 0.44, v - s * 0.4, s * 0.34, s * 0.3, '#fffef9')
      }
      ctx.restore()
    }
    function bloom(x, y, r) {
      glow(x + 7, y + 12, r * 1.62, r * 1.48, '#b85b726b')
      ctx.save()
      ctx.translate(x, y)
      ctx.scale(1, 0.79)
      for (let row = 0; row < 3; row++)
        for (let i = 0; i < 11; i++) {
          const R = (1 - 0.19 * row) * r * random(0.88, 1.12)
          ctx.save()
          ctx.rotate((i * tau) / 11 + row * 0.3 + random(-0.09, 0.09))
          ctx.beginPath()
          ctx.moveTo(0, 0)
          ctx.bezierCurveTo(-R * 0.39, -R * 0.31, -R * 0.18, -R * 0.73, 0, -R)
          ctx.bezierCurveTo(R * 0.13, -R * 0.73, R * 0.46, -R * 0.42, 0, 0)
          ctx.fillStyle = grad(-R, 0, '#ef6582', '#ffb5bc', '#ffefdb', '#ffdaa0')
          ctx.fill()
          ctx.strokeStyle = '#fffcee7d'
          ctx.stroke()
          for (let n = -2; n <= 2; n++)
            path(
              [
                [0, -R * 0.12],
                [n * R * 0.05, -R * 0.59],
                [0, -R * 0.95],
              ],
              null,
              '#fff4db53',
              0.72,
            )
          ctx.restore()
        }
      dot(0, 0, r * 0.23, r * 0.23, '#f69455')
      for (let n = 0; n < 64; n++) {
        const a = n * 0.59,
          d = r * random(0.08, 0.27)
        dot(cos(a) * d, sin(a) * d, r * 0.029, r * 0.031, pick(['#ffe688', '#fff1a3', '#ffba49']))
      }
      ctx.restore()
    }
    for (const [x, y] of [
      [111, 44],
      [1510, 937],
      [36, 931],
      [1586, 67],
      [19, 383],
      [1659, 553],
    ]) {
      for (let n = 0; n < 15; n++) {
        pad(x + random(-210, 210), y + random(-143, 143), random(27, 120))
      }
    }
    for (const args of [
      [118, 132, 103],
      [384, 39, 50],
      [1510, 761, 83],
      [1301, 937, 123],
      [61, 819, 72],
      [1484, 95, 47],
      [173, 997, 60],
    ])
      bloom(...args)
    for (let i = 0; i < 26; i++)
      dot(random(55, 1520), random(0, H), random(7, 16), random(3, 7), '#ffd5c8ca', random(0, PI))
  }
  function scroll() {
    wash('#f3dfbb', '#fff2d7', '#e8e4d5', '#eedfc3')
    glow(1160, 214, 468, 379, '#fffbe2c7')
    dot(1193, 190, 79, 79, grad(105, 268, '#dc6745', '#ee9965'))
    for (let i = 0; i < 80; i++)
      glow(random(0, W), random(0, 390), random(96, 360), random(7, 26), '#fff7e137')
    const shades = ['#c1beb0', '#a4afac', '#809496', '#557378', '#335560', '#163b43']
    for (let i = 0; i < 6; i++) {
      const left = i % 2 === 1,
        y = 392 + 100 * i,
        center = left ? 175 : 1472
      const top = (x) =>
        y -
        143 * exp(-(((x - center) / 390) ** 2)) +
        (50 + i * 15) * hills(x / 174, i * 25) +
        19 * sin(x / 87)
      const color = shades[i]
      ridge(top, H, grad(y - 220, y + 129, color, color + 'b9', '#f0ebd6'))
      for (let j = 0; j < 1300; j++) {
        const x = random(0, W),
          v = top(x),
          w = random(2, 18),
          h = random(14, 146)
        path(
          [
            [x, v],
            [x + w, v + 18],
            [x - h * 0.23, v + h],
          ],
          pick([color + '45', '#fffbeb19', '#17373913']),
        )
      }
      if (i > 1)
        for (let x = 0; x < W; x += random(2, 8))
          if (top(x) < y) branches(x, top(x) + 6, random(4, 9 * i), color)
      for (let j = 0; j < 30; j++)
        glow(random(0, W), y + random(15, 95), random(92, 510), random(15, 79), '#fff7e0bc')
    }
    // A small bell tower surrounded by pines on a granite outcrop.
    const peak = 1327
    const cliff = (x) =>
      781 + 0.29 * (x - peak) + 132 * (1 - exp(-(((x - peak) / 155) ** 2))) + 19 * hills(x / 85, 182)
    ridge(cliff, H, grad(730, H, '#305658', '#90a398', '#efdfbd'))
    for (let x = 1040; x < W; x += random(3, 12)) branches(x, cliff(x) + 18, random(26, 103), '#345655')
    for (let lv = 0; lv < 5; lv++) {
      const y = 768 - lv * 30,
        w = 61 - lv * 7
      rect(peak - w * 0.44, y - 16, w * 0.88, 40, '#633929')
      for (let i = -1; i <= 1; i++) rect(peak - w * 0.09 + i * w * 0.26, y - 13, w * 0.135, 13, '#efce84')
      path(
        [
          [peak - w, y - 25],
          [peak - w * 0.72, y - 21],
          [peak - w * 0.4, y - 30],
          [peak, y - 45],
          [peak + w * 0.4, y - 30],
          [peak + w * 0.72, y - 21],
          [peak + w, y - 25],
          [peak + w * 0.53, y - 11],
          [peak - w * 0.53, y - 11],
        ],
        '#203d3e',
      )
    }
    path(
      [
        [peak - 3, 614],
        [peak, 572],
        [peak + 4, 614],
      ],
      '#203d3e',
    )
    dot(peak, 594, 5, 5, '#203d3e')
    function pine(x, y, length, dir, width, level) {
      const ex = x + length * cos(dir),
        ey = y + length * sin(dir)
      const mx = mix(x, ex, 0.66) + random(-0.16, 0.16) * length,
        my = mix(y, ey, 0.61) + random(-0.13, 0.13) * length
      path(
        [
          [x - width, y],
          [mx - width * 0.7, my],
          [ex, ey],
          [mx + width * 0.5, my],
          [x + width, y],
        ],
        '#1a3635',
        '#193335',
        width * 0.31,
      )
      if (level > 0) {
        pine(ex, ey, length * 0.76, dir + random(-0.41, 0.46), width * 0.68, level - 1)
        pine(mx, my, length * 0.59, random(-1.95, 0.25), width * 0.52, level - 1)
      } else {
        for (let j = 0; j < 48; j++) {
          const X = ex + random(-30, 32),
            Y = ey + random(-10, 13)
          dot(
            X,
            Y,
            random(2, 11),
            random(1, 4),
            pick(['#0b2829c9', '#28453df0', '#1e3331db', '#778467ab']),
            random(-0.3, 0.21),
          )
        }
      }
    }
    pine(-6, 956, 280, -1.06, 26, 6)
    pine(-20, 846, 235, -0.55, 25, 5)
    ridge(
      (x) => 921 - 107 * exp(-((x / 245) ** 2)) + 39 * hills(x / 136, 56),
      H,
      grad(778, H, '#223d3a', '#405849'),
    )
  }
  function coast() {
    wash('#659fca', '#8acce0', '#f9dbac', '#ffde80')
    glow(475, 270, 447, 361, '#fff6bdcc')
    dot(477, 245, 85, 85, '#fff4bd')
    for (let n = 0; n < 60; n++) {
      const x = random(0, W),
        y = random(26, 358),
        w = random(20, 161)
      dot(x, y, w, w * 0.047, '#fff7cd6f', random(-0.07, 0.01))
    }
    for (let i = 0; i < 3; i++) {
      ridge(
        (x) => 413 + 51 * i - 157 * (x / W) + 41 * hills(x / 262, 55 * i),
        464,
        ['#98b5bc', '#5f9eaf', '#37889c'][i],
      )
    }
    sea(433, ['#368aac', '#218aaf', '#1ab6bb', '#6acfc1', '#eff1c2'], '#e6fff3', '#176b93')
    const edge = (x) => 621 - 110 * ((x - 1260) / 442) + 26 * hills(x / 169, 101)
    const bank = []
    for (let x = 918; x < W + 6; x += 4) bank.push([x, edge(x)])
    path([...bank, [W, 181], [1180, 333], [1060, 394], [970, 410]], '#e28f57')
    for (let x = 939; x < W; x += random(4, 26)) {
      const y = edge(x),
        d = random(46, 206)
      path(
        [
          [x, y],
          [x + random(-15, 24), y - d],
          [x + random(20, 100), y - d - 40],
          [x + random(22, 49), y - 27],
        ],
        pick(['#e18246', '#ffbd6e', '#ffc78a', '#d56946']),
      )
    }
    function cypress(x, y, h) {
      rect(x - 1, y - h, 2, h, '#334632')
      dot(x, y - h * 0.63, h * 0.092, h * 0.6, pick(['#125854', '#204943', '#2b6d54']), random(-0.025, 0.06))
    }
    for (let i = 0; i < 74; i++) {
      const x = random(983, W),
        y = random(217, 434)
      if (x < 1203 && y < 329) continue
      cypress(x, y, random(30, 97))
    }
    function house(x, y, w, h) {
      const H = y - h
      rect(x, H, w, h, pick(['#fff4c8', '#ffe8ba', '#ffa473', '#ed8360', '#ffd286']))
      rect(x + w * 0.68, H, w * 0.32, h, '#bf5943')
      path(
        [
          [x - 3, H],
          [x + w * 0.24, H - w * 0.23],
          [x + w * 0.93, H - w * 0.23],
          [x + w + 4, H],
        ],
        '#e74b36',
      )
      path(
        [
          [x + w * 0.65, H],
          [x + w * 0.92, H - w * 0.23],
          [x + w + 4, H],
        ],
        '#982f34',
      )
      for (let t = H + w * 0.13; t < y - 5; t += w * 0.26)
        for (const dx of [0.15, 0.41, 0.79]) rect(x + dx * w, t, w * 0.086, w * 0.14, '#18465b')
    }
    for (let k = 0; k < 7; k++) {
      for (let x = 1360 - 58 * k; x < W; x += random(28, 55)) {
        const y = 254 + 44 * k + random(-17, 21)
        house(x, y, random(39, 70), random(54, 110))
      }
    }
    rect(1380, 107, 50, 177, '#fff2ba')
    rect(1415, 107, 15, 177, '#d9804a')
    dot(1405, 105, 26, 32, '#147690')
    rect(1376, 103, 58, 7, '#ffe298')
    rect(1403, 53, 4, 20, '#354f54')
    rect(1397, 61, 16, 3, '#354f54')
    for (let i = 0; i < 2; i++) {
      dot(1391 + 16 * i, 130, 5, 8, '#2d4951')
      rect(1386 + 16 * i, 130, 10, 16, '#2d4951')
    }
    for (let n = 0; n < 140; n++) {
      const x = random(975, W)
      dot(
        x,
        edge(x) - random(12, 162),
        random(9, 31),
        random(7, 29),
        pick(['#2b6961', '#287668', '#829445', '#6e974d']),
      )
    }
    function boat(x, y, w) {
      path(
        [
          [x - w * 0.56, y],
          [x + w * 0.54, y],
          [x + w * 0.29, y + w * 0.15],
          [x - w * 0.37, y + w * 0.15],
        ],
        '#bb492f',
      )
      path(
        [
          [x - w * 0.5, y - 4],
          [x + w * 0.07, y - w * 1.4],
          [x + w * 0.07, y - 4],
        ],
        '#fffce2',
      )
      path(
        [
          [x + w * 0.13, y - 6],
          [x + w * 0.13, y - w * 1.21],
          [x + w * 0.51, y - 5],
        ],
        '#ffdfae',
      )
      for (let i = 0; i < 13; i++)
        dot(x + random(-0.2, 0.2) * w, y + w * random(0.21, 0.89), random(0.1, 0.32) * w, 1.2, '#ffedc994')
    }
    boat(304, 645, 79)
    boat(817, 533, 36)
    boat(196, 533, 23)
    const beach = (x) => 978 - 312 * exp(-(((x - 1360) / 450) ** 2)) + 14 * hills(x / 314, 169)
    for (const [dy, c] of [
      [-17, '#fffceaa1'],
      [-4, '#fffad7'],
      [0, '#f9da96'],
    ])
      ridge((x) => beach(x) + dy, H, c)
    function parasol(x, y, w) {
      dot(x + w * 0.35, y, w * 0.99, w * 0.34, '#a9624870')
      rect(x - 2, y - w, 4, w, '#98472d')
      for (let j = 0; j < 12; j++) {
        const tip = (a) => [x + cos(a) * w, y - w + sin(a) * w * 0.37]
        path(
          [[x, y - w * 1.42], tip((tau * j) / 12), tip((tau * (j + 1)) / 12)],
          j % 2 ? '#f55637' : '#fffae2',
        )
      }
    }
    for (let i = 0; i < 7; i++) parasol(850 + i * 130, beach(850 + i * 130) + 111, 57)
    for (let i = 0; i < 5; i++) parasol(969 + i * 177, beach(969 + i * 177) + 259, 98)
    // The foreground pine frames the bay from the left.
    path(
      [
        [-10, 0],
        [92, 0],
        [54, 127],
        [176, 310],
        [63, 175],
        [84, 327],
        [-10, 479],
      ],
      '#1b504b',
    )
    for (let i = 0; i < 84; i++) {
      const x = random(-55, 471)
      dot(
        x,
        (random(-34, 96) * (521 - x)) / 340,
        random(27, 106),
        random(15, 67),
        pick(['#23645d', '#2d7763', '#43835d', '#849948']),
      )
    }
  }
  if (name === 'tide' || name === 'twilight') fjord(name === 'twilight')
  if (name === 'lotus') pond()
  if (name === 'grove') forest()
  if (name === 'ink') scroll()
  if (name === 'riviera') coast()

  // Subtle, seeded fibres and pigment pooling tie the line work together
  // without depending on any texture files or assets from another source.
  const w = canvas.width,
    h = canvas.height
  const pixels = ctx.getImageData(0, 0, w, h)
  const source = new Uint8ClampedArray(pixels.data)
  const rough = name === 'lotus' || name === 'ink'
  const grain = rough ? 18 : 11
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const f = noise(x * 0.074, y * 0.074)
      const g = noise(x * 0.018, y * 0.018)
      const u = noise(x * 0.21, y * 0.21)
      const value = (random() - 0.5 + 0.27 * u + 0.31 * f + 0.24 * g) * grain
      const wobble = (rough ? 2 : 1) * (0.5 * f + 0.83 * g + 0.82 * u)
      const i = 4 * (y * w + x)
      const j = 4 * (max(0, min(h - 1, floor(y + wobble + 0.5))) * w + max(0, min(w - 1, floor(x + u + 0.5))))
      for (let c = 0; c < 3; c++) pixels.data[i + c] = 0.73 * source[i + c] + 0.27 * source[j + c] + value
    }
  ctx.putImageData(pixels, 0, 0)
  return canvas.toDataURL('image/jpeg', 0.933).split(',')[1]
}

await mkdir('public/scenes', { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  for (const [id, file] of Object.entries(output)) {
    const bytes = Buffer.from(await page.evaluate(paint, id), 'base64')
    await writeFile('public/' + file + '.jpg', bytes)
    console.log(file, bytes.length)
  }
} finally {
  await browser.close()
}
