import { drawLamb } from './lamb'
import { drawKitten } from './kitten'
import { drawPuppy } from './puppy'

const portraits = { lamb: drawLamb, kitten: drawKitten, puppy: drawPuppy }
const { sin, cos, PI, min, max } = Math
const tau = 2 * PI
const noise = (i) => (((sin(9.37 * i + 1.63) * 3791.9) % 1) + 1) % 1
const paths = new Map()
function shape(c, data, fill, line, width = 1) {
  if (!paths.has(data)) paths.set(data, new Path2D(data))
  const path = paths.get(data)
  if (fill) {
    c.fillStyle = fill
    c.fill(path)
  }
  if (line) {
    c.strokeStyle = line
    c.lineWidth = width
    c.stroke(path)
  }
}
function oval(c, x, y, w, h, col, angle = 0) {
  c.fillStyle = col
  c.beginPath()
  c.ellipse(x, y, w, h, angle, 0, tau)
  c.fill()
}
function gradient(g, ...colors) {
  colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color))
  return g
}
function light(c, x, y, r, color) {
  oval(c, x, y, r, r, gradient(c.createRadialGradient(x, y, 0, x, y, r), color, color.slice(0, 7) + '00'))
}
function star(c, x, y, r, color) {
  c.save()
  c.translate(x, y)
  c.scale(r, r)
  shape(c, 'M0 -1 Q.1 -.11 .77 0 Q.1 .11 0 1Q-.1 .11 -.77 0 Q-.1 -.11 0 -1', color)
  c.restore()
}
function lantern(c, x, s, rope, p) {
  c.save()
  c.translate(x, -8)
  c.scale(s, s)
  c.rotate(0.066 * sin(3 * p) + 0.025 * sin(5 * p))
  c.translate(0, rope)
  c.fillStyle = '#952730'
  c.fillRect(-2, -rope - 10, 4, rope)
  const gold = gradient(
    c.createLinearGradient(-26, 0, 26, 0),
    '#cf6d11',
    '#ffe273',
    '#fff6ad',
    '#ffca52',
    '#d45b12',
  )
  light(c, 0, 0, 148, '#ffbb4dcc')
  oval(
    c,
    0,
    0,
    72,
    60,
    gradient(c.createRadialGradient(-17, 0, 3, 0, 0, 73), '#ff994a', '#f83a21', '#b61430'),
  )
  for (let j = -2; j <= 2; j++) {
    c.save()
    c.scale(0.03 + j * 0.47, 1)
    shape(c, 'M20 -55 C87 -30 87 30 20 55', null, '#ffd37888', 2 / max(0.2, Math.abs(j * 0.47)))
    c.restore()
  }
  c.fillStyle = gold
  for (const y of [-63, 54]) {
    c.beginPath()
    c.roundRect(-27, y, 54, 10, 3)
    c.fill()
  }
  shape(c, 'M-56 -36 Q0 -61 56 -36 M-56 36 Q0 61 56 36', null, '#ffc049', 2.3)
  for (let j = 0; j < 5; j++) {
    c.rotate(tau / 5)
    oval(c, 0, -12, 6, 8, '#ffd575')
  }
  oval(c, 0, 0, 4, 4, '#fff8bc')
  c.translate(0, 60)
  c.rotate(0.16 * sin(3 * p - 0.59))
  shape(c, 'M0 0V35', null, '#a83233', 3)
  oval(c, 0, 18, 6, 7, '#ce2831')
  oval(c, 0, 30, 8, 9, gold)
  shape(
    c,
    'M-6 37 L-11 90 Q0 94 11 90 L6 37Z',
    gradient(c.createLinearGradient(-10, 0, 10, 0), '#cc1623', '#ff5633', '#ca1326'),
  )
  shape(c, 'M-8 43H8M-8 47H8', null, '#ffc25c', 2)
  c.restore()
}
function butterfly(c, x, y, k, p) {
  c.save()
  c.translate(x, y)
  c.scale(k, k)
  c.rotate(0.2 + 0.46 * cos(2 * p))
  for (const side of [-1, 1]) {
    c.save()
    c.scale(side * (0.18 + 0.82 * Math.abs(cos(14 * p))), 1)
    const paint = gradient(c.createLinearGradient(3, 12, 22, -21), '#ffe172', '#ff982d', '#ff7239')
    shape(c, 'M0 -1 C30 -45 43 -15 20 1C37 6 12 34 1 5Z', paint, '#d95927', 1.5)
    oval(c, 23, -12, 3.5, 5, '#fff6be', 0.72)
    oval(c, 17, 8, 2.5, 3.5, '#fff6be', 0.5)
    shape(c, 'M0 -5Q0 -14 6 -14', null, '#84462b', 1.1)
    c.restore()
  }
  oval(c, 0, 0, 2, 9, '#84462b')
  c.restore()
}
function spray(c, id, w, p) {
  const night = id === 'kitten'
  for (let i = 0; i < (night ? 84 : 56); i++) {
    const phase = noise(i + 701) * tau
    const x = w * noise(i) + (night ? 0 : 47 * sin(phase + p))
    const y = night
      ? 700 * noise(i + 87) + 14 * cos(p + phase)
      : ((noise(i + 91) + (p / tau) * (i % 4 === 0 ? 2 : 1)) % 1) * 1080 - 42
    const size = 1 + noise(811 + i) * 5.6
    if (night) {
      const k = 0.53 + 0.47 * cos(phase + (2 + (i % 4)) * p)
      light(c, x, y, k * size * 3 + 0.05, '#fff9dc62')
      star(c, x, y, size * (0.32 + 1.24 * k), i % 3 === 0 ? '#ffe492' : '#fffffe')
    } else if (id === 'lamb' && i % 4 === 0) {
      c.save()
      c.translate(x, y)
      c.rotate(phase + 3 * p)
      c.scale(size * 0.82, max(1, size * Math.abs(sin(4 * p + phase))))
      shape(c, 'M0 1.6C-2 -1 0 -2.2 .43 -1.2C1.3 -1.3 1.8 .3 0 1.6', '#f34756b8')
      c.restore()
    } else if (id === 'puppy' && i % 3 === 0) {
      oval(c, x, y, size * 0.47, size * 1.82, '#88bd3bbb', phase + 3 * p)
    } else {
      const radius = size * (0.42 + 0.17 * cos(p + phase))
      light(c, x, y, size * 2.5, '#fff5b681')
      oval(c, x, y, radius, radius, '#fffce6dd')
    }
  }
}
function meteor(c, w, p, offset, y) {
  const fraction = (p / tau + offset) % 1
  if (fraction > 0.23) return
  const a = fraction / 0.23
  c.save()
  c.globalAlpha = sin(a * PI)
  c.translate(w * (0.9 - offset * 0.82) - a * 470, y + a * 207)
  shape(c, 'M0 0 L270 -122 L0 5Z', gradient(c.createLinearGradient(0, 0, 220, -100), '#fffde7', '#ffdab400'))
  light(c, 0, 0, 28, '#fff6c89c')
  star(c, 0, 0, 9, '#fff8d2')
  c.restore()
}
function daisies(c, p) {
  for (const [x, y, s] of [
    [67, 390, 0.9],
    [38, 380, 1.2],
    [342, 384, 1.13],
    [372, 393, 0.75],
  ]) {
    c.save()
    c.translate(x, y)
    c.scale(s, s)
    c.rotate(0.18 * sin(3 * p + x * 0.08) + 0.24)
    shape(c, 'M0 0Q-6 -28 0 -60', null, '#508e48', 3)
    oval(c, -9, -21, 5, 12, '#80bc36', -0.84)
    oval(c, 5, -14, 5, 12, '#549e52', 0.89)
    c.translate(0, -61)
    for (let i = 0; i < 10; i++) {
      c.rotate(tau / 10)
      oval(c, 0, -10, 3.9, 9, '#fffef3')
    }
    oval(c, 0, 0, 6.6, 6.6, gradient(c.createLinearGradient(0, -6, 0, 6), '#ffed84', '#fa970e'))
    c.restore()
  }
}
function cinemaOverlay(c, id, w, h, p) {
  // Keep the illustrated plates bright while adding the same lens discipline
  // as the GL scenes. The vignette is only present near the frame edge, so it
  // never darkens the character or the workspace clock.
  c.save()
  const radius = Math.max(w, h) * 0.72
  const edge = c.createRadialGradient(w * 0.5, h * 0.46, Math.min(w, h) * 0.2, w * 0.5, h * 0.46, radius)
  edge.addColorStop(0, 'rgba(0,0,0,0)')
  edge.addColorStop(0.72, id === 'kitten' ? 'rgba(17,20,64,0.015)' : 'rgba(56,30,18,0.012)')
  edge.addColorStop(1, id === 'kitten' ? 'rgba(10,16,54,0.18)' : 'rgba(43,22,12,0.12)')
  c.fillStyle = edge
  c.fillRect(0, 0, w, h)
  const sheen = c.createLinearGradient(0, 0, w * 0.68, h * 0.58)
  sheen.addColorStop(0, 'rgba(255,255,255,0.055)')
  sheen.addColorStop(0.38, 'rgba(255,245,220,0.008)')
  sheen.addColorStop(1, 'rgba(255,255,255,0)')
  c.fillStyle = sheen
  c.fillRect(0, 0, w, h)
  // A barely visible travelling highlight gives the flat plate a glassy,
  // cinematic camera move without changing its focal point.
  c.globalAlpha = 0.035
  const glow = c.createRadialGradient(
    w * (0.22 + 0.12 * sin(p * 0.5)),
    h * (0.18 + 0.08 * cos(p * 0.7)),
    0,
    w * (0.22 + 0.12 * sin(p * 0.5)),
    h * (0.18 + 0.08 * cos(p * 0.7)),
    Math.max(w, h) * 0.34,
  )
  glow.addColorStop(0, 'rgba(255,255,220,1)')
  glow.addColorStop(1, 'rgba(255,255,220,0)')
  c.fillStyle = glow
  c.fillRect(0, 0, w, h)
  c.restore()
}
// A transparent, responsive foreground above the fixed painted plate. Set
// hero for an unobstructed wallpaper, or supply a free spot beside the clock.
export function paintPets(c, id, t, w, h, slot) {
  const p = (tau * (((t % 12) + 12) % 12)) / 12
  c.save()
  c.lineCap = 'round'
  c.lineJoin = 'round'
  const aspect = w / h
  const span = 1000 * aspect
  c.scale(h / 1000, h / 1000)
  const small = min(1, aspect * 0.98)
  if (id === 'lamb') {
    if (!slot || slot.thumb) {
      lantern(c, span * 0.099, 0.94 * small, 240, p)
      lantern(c, span * 0.185, 0.57 * small, 222, p + 1.2)
      lantern(c, span * 0.94, 0.72 * small, 285, p + 0.42)
    } else {
      // Keep the cords and tassels out of the clock's reading area.
      const gutter = ((slot.gutter || 0) * 1000) / h
      if (gutter) {
        const k = min(0.96, gutter / 190)
        lantern(c, gutter * 0.5, k, 244 / k, p)
        lantern(c, span - gutter * 0.47, k * 0.8, 271 / k, p + 0.42)
      } else {
        lantern(c, span * 0.956, 0.65 * small, 342, p + 0.42)
      }
    }
  }
  if (id === 'kitten') {
    meteor(c, span, p, 0.152, 66)
    meteor(c, span, p, 0.58, 130)
  }
  spray(c, id, span, p)
  c.restore()
  const size = slot?.size ?? min(h * 0.6, w * 0.68)
  const x = slot?.x ?? w * (aspect > 1 ? 0.42 : 0.5)
  const bottom = slot?.bottom ?? h * 0.904
  c.save()
  c.translate(x, bottom)
  c.scale(size / 400, size / 400)
  c.translate(-200, -365)
  c.lineCap = 'round'
  c.lineJoin = 'round'
  if (id === 'kitten') {
    c.translate(0, sin(2 * p) * 6)
    const cloud = gradient(c.createLinearGradient(0, 315, 0, 416), '#fff9ff', '#f7deff', '#b1acee')
    shape(
      c,
      'M23 365Q13 328 68 335Q89 306 135 323Q176 302 222 323Q281 303 310 335Q381 318 378 363Q382 389 330 388Q293 413 253 391Q207 418 150 396Q98 411 79 388Q26 398 23 365Z',
      cloud,
    )
    for (let i = 0; i < 5; i++)
      star(c, 40 + i * 79, 354 + 24 * cos(i * 3 + p), 5 + 3 * sin(i + 3 * p), '#fff6bc')
  }
  c.save()
  c.translate(200, 363)
  c.scale(1, 0.137)
  light(c, 0, 0, 165, id === 'kitten' ? '#7853a49b' : '#813c2b7a')
  c.restore()
  c.save()
  portraits[id](c, t)
  c.restore()
  if (id === 'puppy') {
    daisies(c, p)
    butterfly(c, 351 + 53 * cos(p), 65 + 36 * sin(2 * p), 0.98, p)
    if (!slot) butterfly(c, 43 + 36 * cos(2 * p), 205 + 61 * cos(p + 0.7), 0.42, p + 1.8)
  }
  c.restore()
  cinemaOverlay(c, id, w, h, p)
}

// The ten GL scenes and these illustrations use the same timing, pause,
// visibility and power-saving policy in wallpaper.js.
export function createStage(canvas) {
  const c = canvas.getContext('2d')
  if (!c) return null
  let id
  return {
    mount(next) {
      id = next
    },
    resize(w, h) {
      if (canvas.width !== Math.round(w)) canvas.width = Math.round(w)
      if (canvas.height !== Math.round(h)) canvas.height = Math.round(h)
    },
    frame(t, preview = false) {
      const w = canvas.width,
        h = canvas.height
      c.clearRect(0, 0, w, h)
      paintPets(c, id, t, w, h, preview ? null : workspaceSlot(w, h))
    },
    dispose() {
      canvas.width = 1
    },
  }
}
export function sceneImage() {
  return null
}
function workspaceSlot(w, h) {
  const scale = w / innerWidth
  const margin = (innerWidth - 1120) * 0.5
  if (margin >= 104) {
    return {
      size: min(h * 0.34, margin * scale * 0.997),
      x: margin * scale * 0.5,
      bottom: h * 0.922,
      gutter: margin * scale,
    }
  }
  // Smaller windows reserve part of the clock row. Track its real position
  // even when the user has made the composer taller or scrolled the day.
  const clock = document.querySelector('.page-today .clock-face')
  if (clock) {
    const rect = clock.getBoundingClientRect()
    const size = min(rect.width * 0.312, rect.height * 1.15)
    return {
      size: size * scale,
      x: (rect.left + size * 0.42) * scale,
      bottom: (rect.top + rect.height * 0.5 + size * 0.397) * scale,
    }
  }
  return { size: min(w * 0.28, h * 0.25), x: w * 0.113, bottom: h * 0.953 }
}
