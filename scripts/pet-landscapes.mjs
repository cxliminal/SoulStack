// Full-resolution backplates. Bake fine, stationary details only once, outside
// the animation loop. All coordinates below use a 1600 by 1000 design grid.
export function landscape(ctx, id) {
  const c = ctx,
    tau = Math.PI * 2
  let seed = 317
  function rand() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const between = (a, b) => a + (b - a) * rand()
  const pick = (a) => a[Math.floor(rand() * a.length)]
  function grad(g, colors) {
    colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color))
    return g
  }
  const v = (a, b, ...colors) => grad(c.createLinearGradient(0, a, 0, b), colors)
  const radial = (x, y, r, ...colors) => grad(c.createRadialGradient(x, y, 0, x, y, r), colors)
  function oval(x, y, w, h, color, angle = 0) {
    c.beginPath()
    c.ellipse(x, y, w, h, angle, 0, tau)
    c.fillStyle = color
    c.fill()
  }
  function glow(x, y, w, h, color) {
    c.save()
    c.translate(x, y)
    c.scale(w, h)
    oval(0, 0, 1, 1, radial(0, 0, 1, color, color + '00'))
    c.restore()
  }
  function rect(x, y, w, h, paint) {
    c.fillStyle = paint
    c.fillRect(x, y, w, h)
  }
  function shape(d, color, edge, width = 1) {
    const p = new Path2D(d)
    if (color) {
      c.fillStyle = color
      c.fill(p)
    }
    if (edge) {
      c.strokeStyle = edge
      c.lineWidth = width
      c.stroke(p)
    }
  }
  function place(x, y, size, fn, a = 0, mirror = 1) {
    c.save()
    c.translate(x, y)
    c.rotate(a)
    c.scale(size * mirror, size)
    fn()
    c.restore()
  }
  function range(y, amp, base, freq, phase) {
    const p = new Path2D()
    p.moveTo(-10, 1050)
    for (let x = -10; x < 1620; x += 3) {
      const top =
        y +
        amp *
          (Math.sin(x / freq + phase) +
            0.32 * Math.sin((x / freq) * 2.37 + phase) +
            0.15 * Math.cos((x / freq) * 4.8 + phase))
      p.lineTo(x, top + rand() * 2.7)
    }
    p.lineTo(1620, 1050)
    c.fillStyle = base
    c.fill(p)
  }
  function blossom(x, y, r) {
    place(
      x,
      y,
      r / 22,
      () => {
        const palette = pick([
          ['#ff9375', '#ed2332'],
          ['#ff847c', '#d71c3b'],
          ['#ffb595', '#f04a4a'],
          ['#f76252', '#b31029'],
        ])
        for (let i = 0; i < 5; i++) {
          c.rotate(tau / 5)
          const color = v(-23, 1, palette[0], palette[1])
          oval(0, -13, 9.7, 11, color)
          oval(1, -17, 5, 4, '#fff0cd3d', -0.38)
        }
        oval(0, 0, 6, 6, '#cd1e17')
        for (let i = 0; i < 12; i++) {
          c.rotate(tau / 12)
          const l = between(5, 12)
          shape('M0 0L0 -' + l, null, '#ffdf8e', 0.65)
          oval(0, -l, 1.05, 1.2, '#fff5c1')
        }
      },
      rand() * tau,
    )
  }
  // Tapered plum branches carry buds along the stems, not just at their ends.
  function plum(x, y, angle, len, weight, level) {
    const x2 = x + Math.cos(angle) * len,
      y2 = y + Math.sin(angle) * len
    const mx = (x + x2) / 2,
      my = (y + y2) / 2 + len * between(-0.17, 0.13)
    shape('M' + x + ' ' + y + 'Q' + mx + ' ' + my + ' ' + x2 + ' ' + y2, null, '#733637', weight)
    shape(
      'M' +
        x +
        ' ' +
        (y - weight * 0.24) +
        'Q' +
        mx +
        ' ' +
        (my - weight * 0.24) +
        ' ' +
        x2 +
        ' ' +
        (y2 - weight * 0.24),
      null,
      '#c96545',
      weight * 0.27,
    )
    if (level > 0) {
      plum(x2, y2, angle + between(-0.5, 0.5), len * 0.75, weight * 0.67, level - 1)
      plum(
        mx,
        my * 0.5 + (y + y2) * 0.25,
        angle + pick([-1, 1]) * between(0.5, 1.22),
        len * 0.56,
        weight * 0.51,
        level - 1,
      )
    }
    if (level < 3) blossom(x2, y2, between(6, 19))
    if (level < 2) oval(mx, my * 0.5 + (y + y2) * 0.25, 5, 7, '#c42438', angle - 0.9)
  }
  function roof() {
    rect(-103, 7, 206, 119, v(12, 130, '#832c38', '#d95737'))
    for (let i = -2; i <= 2; i++) {
      rect(i * 39 - 14, 40, 28, 57, v(46, 96, '#ffd785', '#ef8050'))
      for (let j = -1; j <= 1; j++) rect(i * 39 + j * 7, 40, 2, 57, '#b44332')
      for (let j = 0; j < 3; j++) rect(i * 39 - 14, 43 + j * 23, 28, 2, '#b44332')
    }
    shape(
      'M-151 -27Q-60 -7 -39 -57L38 -57 Q77 -9 151 -27Q112 12 86 26H-86 Q-130 7 -151 -27Z',
      v(-61, 25, '#752c42', '#b23837', '#802139'),
    )
    for (let j = -12; j <= 12; j++) {
      const x = j * 11
      shape(
        'M' + x * 0.23 + ' -51 Q' + x * 0.42 + ' -14 ' + x + ' ' + (18 - 32 * (x / 132) ** 4),
        null,
        '#e76b47',
        1.6,
      )
    }
    shape(
      'M-156 -39 Q-89 -10 -43 -65 L43 -65Q93 -7 156 -39Q145 8 0 1Q-133 7 -156 -39Z',
      v(-48, 5, '#fff2d5', '#ffc2a6'),
    )
    shape('M-152 -25Q-93 23 0 15Q93 23 152 -25', null, '#ffb04e', 4)
  }
  function festival() {
    rect(0, 0, 1600, 1000, v(0, 950, '#f49181', '#ffba99', '#ffe6bc', '#ffd4ad', '#f25b49'))
    glow(685, 357, 720, 512, '#fff8d7')
    glow(1046, 278, 295, 295, '#ffae60')
    oval(1045, 275, 131, 131, v(128, 398, '#ffedac', '#fffbdc'))
    for (let i = 0; i < 100; i++) {
      const x = rand() * 1800,
        y = between(187, 630)
      oval(x, y, between(30, 250), between(1, 5), '#fffadc34')
    }
    for (let i = 0; i < 4; i++)
      range(
        492 + i * 62,
        53,
        v(393 + i * 67, 630 + i * 50, ['#f99577', '#f49775', '#ea6a57', '#c74642'][i], '#ffdfb3'),
        136 + i * 19,
        i * 5.2,
      )
    for (const [x, y, s, a] of [
      [330, 671, 0.6, 0.43],
      [1494, 622, 0.72, 0.48],
      [1085, 596, 0.9, 0.64],
      [693, 719, 0.56, 0.35],
    ]) {
      c.globalAlpha = a
      place(x, y, s, () => {
        rect(-4, -312, 8, 145, '#99243b')
        oval(0, -298, 12, 13, '#fe9d32')
        for (let i = 0; i < 4; i++) place(0, -213 + i * 85, 0.6 + i * 0.17, roof)
      })
    }
    c.globalAlpha = 1
    rect(0, 520, 1600, 294, v(520, 810, '#ffb79500', '#ffd5aeab', '#ffbea8'))
    for (let i = 0; i < 5; i++) {
      const x = [1445, 1213, 927, 70, 490][i]
      place(x, 748 + 57 * Math.cos(i * 2.8), [1.4, 0.87, 1.2, 1.47, 1.2][i], roof)
    }
    // Overlapping drifts of snow at the edge of the courtyard.
    for (let i = 0; i < 3; i++) {
      const y = 804 + i * 63
      range(y, 35, v(y - 39, y + 65, '#fff5d9', '#ffdfc8', '#e99690'), 261, i * 2.77)
    }
    for (let i = 0; i < 240; i++) {
      const x = rand() * 1600,
        y = between(810, 1000)
      oval(x, y, between(0.4, 4), between(0.3, 1.5), '#fffde2')
    }
    plum(-47, 247, -0.69, 179, 15, 5)
    plum(1660, 364, -2.05, 225, 21, 5)
    plum(1710, 931, -2.3, 168, 19, 5)
    plum(-52, 1067, -0.97, 124, 11, 4)
  }
  function sparkle(x, y, r, color) {
    place(x, y, r, () =>
      shape('M0 -1 Q.075 -.07 .76 0 Q.075 .07 0 1 Q-.075 .07 -.76 0 Q-.075 -.07 0 -1', color),
    )
  }
  function clouds(y, scale, top, bottom) {
    const tops = []
    for (let x = -180; x < 1860;) {
      const w = between(80, 180) * scale
      const cy = y + Math.sin(x / 214) * 41 + between(-29, 29) * scale
      tops.push([x, cy, w])
      x += w * between(0.66, 1.12)
    }
    rect(-5, y + 80, 1650, 1000, v(y + 80, y + 167, top, bottom))
    for (const [x, cy, r] of tops) {
      const h = r * between(0.56, 0.92)
      oval(x, cy, r, h, radial(x - 0.26 * r, cy - h, 2.64 * h, top, bottom))
      for (let j = 0; j < 8; j++) {
        const a = between(3.4, 6.1),
          w = r * between(0.13, 0.4)
        const xx = x + Math.cos(a) * r * 0.87,
          yy = cy + Math.sin(a) * h * 0.89
        oval(xx, yy, w, w * 0.84, radial(xx - w * 0.32, yy - w * 0.84, w * 3.5, top, bottom))
      }
    }
    rect(0, y - 94, 1600, 600, v(y - 94, y + 47, bottom + '00', bottom))
    for (let i = 0; i < 28; i++) {
      c.globalAlpha = 0.2
      glow(rand() * 1600, y + between(-76, 9), between(80, 217), between(32, 82), top)
    }
    c.globalAlpha = 1
  }
  function night() {
    rect(0, 0, 1600, 1000, v(0, 860, '#192861', '#38499b', '#776ac9', '#db9bd0', '#ffcfbe'))
    c.globalAlpha = 0.46
    glow(480, 423, 390, 520, '#596fe9')
    glow(1350, 226, 660, 255, '#895eda')
    c.globalAlpha = 1
    for (let i = 0; i < 1300; i++) {
      const x = rand() * 1600,
        y = rand() * 735,
        r = rand() ** 5 * 1.74 + 0.28
      c.globalAlpha = between(0.32, 1)
      oval(x, y, r, r, pick(['#fdfdff', '#ffeab9', '#aec6ff']))
      if (r > 1.96) sparkle(x, y, between(5, 13), '#ffedc6')
    }
    c.globalAlpha = 1
    c.globalAlpha = 0.65
    glow(1253, 242, 252, 244, '#ffcc89')
    c.globalAlpha = 1
    place(
      1254,
      222,
      1,
      () => {
        shape(
          'M45 -127 A134 134 0 1 0 130 37 A105 105 0 0 1 45 -127Z',
          v(-145, 124, '#fff9cd', '#ffe58c', '#ffbd7b'),
          '#fff8cb',
          4,
        )
        for (let i = 0; i < 5; i++) sparkle(between(-14, 95), between(-116, 18), between(6, 21), '#fff2ac')
      },
      -0.3,
    )
    clouds(735, 1.22, '#ffd9ce', '#aa84d7')
    clouds(840, 1.04, '#fde4fa', '#978bd8')
    clouds(972, 1.07, '#ffdcf5', '#9184d3')
    clouds(1134, 1.34, '#dad8ff', '#767ac5')
    for (let i = 0; i < 89; i++) {
      const x = rand() * 1600,
        y = between(566, 990)
      sparkle(x, y, between(1, 8), '#fff4d6')
    }
  }
  function flower(x, y, size, petal) {
    place(
      x,
      y,
      size,
      () => {
        for (let i = 0; i < 9; i++) {
          c.rotate(tau / 9)
          oval(0, -9, 3.6, 7, petal)
          oval(0.7, -10, 1.4, 6, '#fffde687')
        }
        oval(0, 0, 5.7, 5.7, radial(-1, -3, 9, '#fffbb8', '#ffc436', '#d47916'))
      },
      between(-0.74, 0.74),
    )
  }
  function tree(x, y, s) {
    place(x, y, s, () => {
      shape('M-25 0Q-7 -96 -29 -254L8 -270Q-7 -70 30 0Z', '#836344')
      for (let i = 0; i < 27; i++) {
        const a = rand() * tau,
          r = rand() * 90
        const xx = Math.sin(a) * r,
          yy = -248 + Math.cos(a) * r
        oval(xx, yy, 70, 70, radial(xx - 20, yy - 64, 166, '#d4ed7a', '#78c662', '#3f9a65'))
      }
    })
  }
  function meadow() {
    rect(0, 0, 1600, 1000, v(0, 620, '#5ec8ed', '#a4e5f7', '#fff6c6'))
    glow(1100, 350, 432, 373, '#fffdd8')
    for (const [x, y, s] of [
      [30, 286, 1.26],
      [738, 343, 0.49],
      [1351, 272, 0.92],
      [558, 143, 0.35],
    ]) {
      place(x, y, s, () => {
        for (let j = 0; j < 41; j++) {
          const u = rand() * 500 - 250,
            r = between(14, 86) * (1 - 0.0021 * Math.abs(u))
          const cy = -rand() * 125 * (1 - Math.abs(u / 250))
          oval(u, cy, r, r * 0.88, v(cy - r, cy + r, '#fffef2', '#e0f2ee'))
        }
        oval(0, 5, 284, 29, v(-12, 28, '#fffef0', '#e0f2ee'))
        for (let i = 0; i < 12; i++)
          oval(between(-290, 290), between(16, 59), between(35, 140), between(2, 9), '#fffff3a6')
      })
    }
    range(535, 57, v(390, 616, '#74bdd0', '#d9edc0'), 129, 1.6)
    range(574, 62, v(498, 643, '#72beab', '#bde292'), 187, 0.47)
    for (let i = 0; i < 132; i++) {
      const x = rand() * 1840 - 120
      tree(x, 692 + Math.cos(x / 110) * 22, between(0.12, 0.33))
    }
    for (let i = 0; i < 3; i++) {
      const y = 610 + i * 93
      range(y, 64, v(y - 65, y + 92, '#d5ee77', '#85cc6d', '#3fa677'), 298, i * 2.5 + 2.77)
      const fill = ['#ebfa9e', '#80c765', '#50b877', '#f9f6cd']
      for (let n = 0; n < 750; n++) {
        const x = rand() * 1600
        oval(x, between(y + 13, y + 133), between(0.5, 5), between(0.5, 2.5), pick(fill))
      }
    }
    tree(1434, 631, 0.85)
    tree(1267, 643, 0.51)
    for (let i = 0; i < 4200; i++) {
      const x = rand() * 1600,
        y = between(850, 1080)
      oval(
        x,
        y,
        between(1, 6),
        between(6, 42),
        pick(['#7fca50', '#b6e558', '#63c467', '#358d5f', '#dedf51']),
        between(-0.8, 0.8),
      )
    }
    for (let i = 0; i < 264; i++) {
      const x = rand() * 1600,
        y = between(728, 1011),
        s = between(0.15, 1.45) * ((y - 620) / 350) ** 1.5
      flower(x, y, s, pick(['#fffff6', '#fff9f5', '#fff8dc', '#ffb777', '#fffdee']))
    }
    // A leafy canopy frames the sky.
    for (const side of [0, 1600]) {
      for (let i = 0; i < 430; i++) {
        const x = side + (side ? -1 : 1) * between(-85, 315),
          y = between(-74, 240) - Math.abs(x - side) * 0.63
        const g = pick(['#2c9976', '#79c15a', '#a7de60', '#cce868', '#51b072', '#319d71'])
        oval(x, y, between(8, 27), between(14, 39), g, between(-1.43, 1.43))
      }
    }
    c.globalAlpha = 0.5
    glow(197, 46, 365, 287, '#fffba6')
    glow(1457, 599, 325, 251, '#ffec95')
    c.globalAlpha = 1
  }
  c.save()
  c.scale(c.canvas.width / 1600, c.canvas.height / 1000)
  c.lineCap = 'round'
  ;({ lamb: festival, kitten: night, puppy: meadow })[id]()
  // Fine paper grain, deterministic so regenerating the plates is reproducible.
  const pixels = c.getImageData(0, 0, c.canvas.width, c.canvas.height),
    data = pixels.data
  for (let i = 0; i < data.length; i += 4) {
    const n = (rand() + rand() - 1) * 6
    for (let j = 0; j < 3; j++) data[i + j] += n
  }
  c.putImageData(pixels, 0, 0)
  c.restore()
}
