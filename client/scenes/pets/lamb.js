// Little New Year lamb. Artboard 400×400, with the hooves on y=365.
// Reuse the outlines at any backing resolution, including the tiny theme tiles.
const outlines = new Map()
const tau = Math.PI * 2
const { sin, cos } = Math
function drawing(ctx) {
  function color(g, colors) {
    colors.forEach((c, i) => g.addColorStop(i / (colors.length - 1), c))
    return g
  }
  function light(x, y, r, ...colors) {
    return color(ctx.createRadialGradient(x, y, 0, x, y, r), colors)
  }
  function gradient(x, y, dx, dy, ...colors) {
    return color(ctx.createLinearGradient(x, y, dx, dy), colors)
  }
  function paint(shape, fill, line, width = 1) {
    if (fill) {
      ctx.fillStyle = fill
      ctx.fill(shape)
    }
    if (line) {
      ctx.strokeStyle = line
      ctx.lineWidth = width
      ctx.stroke(shape)
    }
  }
  function path(d, ...style) {
    if (!outlines.has(d)) outlines.set(d, new Path2D(d))
    paint(outlines.get(d), ...style)
  }
  function oval(x, y, rx, ry, ...style) {
    const p = new Path2D()
    p.ellipse(x, y, rx, ry, 0, 0, tau)
    paint(p, ...style)
  }
  function at(x, y, a, sx, sy, draw) {
    ctx.save()
    ctx.translate(x, y)
    if (a) ctx.rotate(a)
    ctx.scale(sx, sy)
    draw()
    ctx.restore()
  }
  return { path, oval, at, light, gradient }
}

const edge = '#b0654066'
const silk = ['#ff7661', '#ee3034', '#c11930', '#941837']
const wool = ['#fffefa', '#fffbf1', '#ffe8cc', '#edb49e']
const gold = ['#fff6ab', '#ffc04b', '#d76819']

function scarfEnds({ at, path, gradient }, phase, wave) {
  for (let i = 0; i < 2; i++) {
    at(
      153,
      231 + 7 * i,
      (i ? -0.98 : 0.065 - 0.64 * wave) + 0.17 * sin(4 * phase - i),
      i ? 0.65 : 0.97,
      0.95,
      () => {
        path(
          'M0 4 Q-17 -11 -45 5 C-69 18 -91 9 -108 1 L-118 29 Q-83 56 -48 37 Q-20 21 0 27Z',
          gradient(-110, 0, 0, 30, ...silk),
          '#aa172b',
          1,
        )
        path('M-18 5 C-46 4 -45 33 -105 10 Q-71 30 -51 18 Q-31 5 -18 5', '#ffb772a8')
        path('M-99 7 L-108 32 M-94 10 L-102 35', null, '#ffd069', 2)
        for (let j = 0; j < 6; j++)
          at(-106 - j * 1.85, 4 + j * 4.45, 0.2 * sin(phase * 5 + j * 0.6), 1, 1, () => {
            path('M0 0l-9 -4', null, '#bd2134', 3)
          })
      },
    )
  }
}

function foot({ path, at, gradient, light }, x, side) {
  at(x, 328, side * 0.37, side, 1, () => {
    path(
      'M-22 13 C-39 1 -27 -25 -8 -29 Q12 -33 18 -28 C33 -27 41 -11 32 4 Q31 23 15 22Z',
      gradient(-2, -26, 9, 22, ...wool),
      edge,
    )
    path(
      'M-19 6 Q-16 -7 -1 -4 Q12 -6 18 10 C31 32 10 38 5 32 C-3 38 -27 29 -19 6Z',
      light(-9, 3, 29, '#b27462', '#8b5140', '#52303a'),
      '#663133',
      1.4,
    )
    path('M-10 2 Q-6 -1 -2 0', null, '#ffd7ac91', 3)
    path('M5 32 L4 23 Q1 29 2 33', '#4f2632')
    path('M-22 -11 Q-27 -22 -13 -22', null, '#ffffffcc', 3)
  })
}

function body(art, phase, wave) {
  const { path, gradient, light, at } = art
  const bob = sin(3 * phase)
  scarfEnds(art, phase, wave)
  path(
    'M115 276 C91 251 113 227 137 232 Q146 204 178 211 C197 187 232 204 237 220 Q283 209 285 253 Q304 264 294 295 C309 317 273 347 248 338 Q233 359 204 350 Q176 364 151 348 Q122 353 112 329 Q79 307 115 276Z',
    light(190, 275, 90, ...wool),
    edge,
    1.5,
  )
  foot(art, 130, -1)
  foot(art, 275, 1)
  at(211, 305 + bob * 2, 0.16 + 0.025 * sin(phase * 3), 1, 1, () => {
    path(
      'M-33 -43 H33 Q38 -43 38 -38 L38 42 Q38 46 33 46 H-33 Q-38 46 -38 41 V-39 Q-38 -43 -33 -43Z',
      gradient(0, -35, 0, 50, ...silk),
      '#a02121',
      1.4,
    )
    path('M-32 -36 H32 V40 H-32Z', null, '#ffc45e', 1.4)
    path('M0 -12 L22 10 0 32 -22 10Z', gradient(-10, -8, 16, 32, ...gold), '#ffeda3', 1.6)
    at(0, 10, 0, 0.65, 0.65, () => flower(art))
    path('M-34 -35 Q0 -3 34 -35', null, '#9e152970', 3)
  })

  // One foreleg stays on the lucky envelope. The other opens into a greeting.
  at(266, 262 + bob * 2, 0.42, 1, 1, () => {
    path(
      'M-17 -6 Q-5 -19 12 -10 C25 -7 28 8 21 16 Q28 36 10 44 C-12 56 -24 36 -20 23 Q-31 9 -17 -6Z',
      light(2, 4, 45, ...wool),
      edge,
      1,
    )
    path(
      'M-19 32 Q-11 27 4 41 C1 61 -21 58 -23 48 Q-27 38 -19 32Z',
      gradient(-6, 30, -13, 54, '#b67956', '#78403a', '#4d2633'),
    )
    path('M-18 53l2 -6', null, '#532537', 1.5)
  })
  at(
    119 - 7 * wave,
    277 + bob * 1.8 - 8 * wave,
    -0.6 + wave * (1.24 + 0.21 * sin(8 * phase)),
    1.08,
    1,
    () => {
      path(
        'M16 -20 Q-3 -31 -17 -19 Q-36 -20 -36 -1 Q-40 21 -15 21 Q-1 29 15 17 Q28 -3 16 -20Z',
        gradient(4, -19, -10, 26, ...wool),
        edge,
        1.5,
      )
      path(
        'M-32 -14 Q-24 -2 -32 13 Q-50 17 -52 4 C-59 -8 -47 -19 -32 -14Z',
        gradient(-32, -10, -42, 17, '#be795a', '#844739', '#49252d'),
      )
      path('M-52 4l7 -1', null, '#572938', 1.7)
      path('M-46 -9l4 -1', null, '#ffd5a599', 2.6)
    },
  )
}

function flower({ at, oval, light }) {
  for (let i = 0; i < 5; i++)
    at(0, 0, (i * tau) / 5, 1, 1, () => {
      oval(0, -10, 8.7, 10, light(-3, -16, 19, '#ff927b', '#ee2e3a', '#a41431'), '#b51d2c', 1)
      oval(-2.1, -15, 3, 1.8, '#ffbea57d')
    })
  oval(0, 0, 6, 6, light(-1, -3, 10, ...gold))
  for (let i = 0; i < 5; i++) at(0, 0, (i * tau) / 5, 1, 1, () => oval(0, -8, 1.5, 1.5, '#ffe58e'))
}

function scarf({ at, path, oval, gradient, light }, phase) {
  path(
    'M126 207 Q191 221 266 203 C292 201 290 229 282 232 C294 241 278 258 256 259 Q181 279 123 253 C104 245 104 229 113 224 Q106 208 126 207Z',
    gradient(182, 205, 183, 269, '#b62038', '#eb162c', '#ff5c45', '#be102b', '#a41127'),
    '#9d2030',
    1.4,
  )
  path('M121 227 Q169 255 269 230 Q200 266 121 227Z', '#b2172bb5')
  path('M128 244 Q175 268 270 246', null, '#ff9962ad', 3.2)
  at(210, 242, 0.12 * sin(phase * 5 - 0.4), 1, 1, () => {
    oval(0, 7, 5, 6, null, '#ea8421', 4)
    oval(0, 6, 5, 6, null, '#ffdf68', 2.3)
    oval(0, 25, 19, 19, light(-8, 13, 33, ...gold), '#b14a187d', 1.3)
    path('M-17 18 Q-15 10 -6 10', null, '#fff4bb', 3)
    path('M-18 22 Q-2 26 18 20', null, '#b5621e', 5)
    path('M-18 21 Q-2 25 18 19', null, '#ffe777', 3.5)
    oval(1, 34, 3.4, 3.4, '#963e1e')
    path('M1 36 L1 43', null, '#963e1e', 1.8)
    const glint = 0.24 + 0.76 * Math.max(0, sin(phase * 3 + 2)) ** 7
    at(-12, 13, 0.4 * cos(phase * 3), glint, glint, () => {
      oval(0, 0, 17, 17, light(0, 0, 17, '#fffeb6da', '#ffe08000'))
      path('M-9 0 C-2 -1 -2 -1 0 -12 C2 -1 2 -1 9 0 C2 1 2 1 0 12 C-2 1 -2 1 -9 0', '#fff')
    })
  })
}

function ear({ path, gradient, at }, side, twitch) {
  at(side < 0 ? 99 : 304, 124, -side * twitch, side, side < 0 ? 1 : 0.93, () => {
    path(
      'M-6 -2 C17 -14 50 -9 67 5 C78 16 77 34 64 45 C46 61 13 46 -2 19Z',
      gradient(23, -7, 45, 59, ...wool),
      edge,
      1.6,
    )
    path(
      'M8 11 Q53 -2 66 18 C73 34 55 48 42 44 Q19 40 8 11Z',
      gradient(22, 2, 39, 45, '#d67263', '#f69188', '#ffc5b0'),
    )
    path('M24 15 Q49 5 61 21', null, '#b3524845', 3.5)
    path('M35 -1 Q62 0 68 11', null, '#fffefa', 3.5)
  })
}
function horn({ at, path, light }, x, side) {
  at(x, 89, side * 0.05, side * (side < 0 ? 1 : 0.91), 0.98, () => {
    path(
      'M-18 -19 C-16 -34 3 -48 25 -37 C62 -21 57 28 29 37 C-4 49 -29 23 -13 -1 Q-19 -9 -18 -19Z',
      light(17, -32, 73, '#ffe6a7', '#f7b358', '#e09044', '#c15a31'),
      '#ba6538',
      1.7,
    )
    path(
      'M-16 8 C-12 -24 27 -19 25 4 C24 18 4 24 5 6 C7 14 17 13 17 4 C17 -7 -1 -9 -3 5 C-6 26 23 30 32 12 C34 39 -19 40 -16 8Z',
      '#aa4b1e98',
    )
    path('M-15 0 C-7 -25 28 -19 27 4 Q26 17 14 19', null, '#ffe29888', 3.5)
    path(
      'M-7 -35 Q4 -30 2 -17 M13 -39 Q22 -30 17 -17 M35 -29 Q39 -17 28 -9 M47 -11 Q42 -1 32 0 M48 12 L34 9 M37 30 L28 19',
      null,
      '#aa4d2854',
      2.5,
    )
    path('M-10 -26 Q-5 -35 5 -33 M15 -32 L21 -30', null, '#fff1beaf', 4)
  })
}

function eye({ at, oval, path, gradient, light }, x, side, blink, gaze) {
  at(x, 160, -side * 0.06, side < 0 ? 1 : 0.95, 1, () => {
    oval(0, 0, 22, 21, light(0, 0, 22, '#df835c80', '#cf774000'))
    if (blink < 0.9)
      at(0, 6 * blink, 0, 1, 1 - blink, () => {
        oval(0, 0, 14, 17, '#fff8ea')
        at(gaze, 0, 0, 1, 1, () => {
          oval(1, 0, 12.5, 16, gradient(0, -16, 0, 16, '#321d29', '#552a2a', '#b36536'), '#673527', 1.5)
          oval(1, -3, 10.5, 12, '#351d28')
          oval(-3, -8, 4.1, 4.6, '#fff')
          oval(7, 3, 2.3, 2.3, '#fffcda')
          path('M-4 12 Q1 15 5 11', null, '#ffc570', 1.5)
        })
        path('M-13 -5 Q-10 -17 0 -17 Q11 -17 14 -5', null, '#5c322a', 2.4)
      })
    else path('M-12 4 Q0 -8 12 4', null, '#68362e', 4.5)
  })
}

function face(art, phase, blink, wave) {
  const { at, path, oval, light, gradient } = art
  const twitch = Math.pow(Math.max(0, cos(3 * phase - 1.6)), 10) * sin(12 * phase)
  ear(art, 1, 0.22 * twitch + 0.035 * cos(phase * 6))
  ear(art, -1, 0.07 * sin(phase * 5) - 0.23 * twitch)
  path(
    'M89 108 Q70 84 99 72 Q93 55 132 54 Q145 24 174 32 C181 10 224 12 232 32 Q262 23 280 51 Q306 53 312 81 Q336 100 314 124 C330 133 338 153 325 168 Q338 202 302 211 Q289 245 253 232 Q221 252 194 238 Q163 252 135 231 Q95 231 93 203 Q59 194 70 159 Q56 128 89 108Z',
    light(182, 104, 148, '#f1ba88', '#ffcb96', '#fff4da', '#efa377'),
    edge,
    1.5,
  )
  path(
    'M70 158 Q89 107 127 120 Q140 210 172 207 Q218 226 270 196 Q305 122 315 124 C332 149 332 159 324 168 C323 191 316 206 295 204 C288 227 271 235 250 228 C242 240 212 244 192 234 Q159 247 138 223 C116 231 95 211 100 191 C86 192 73 179 70 158',
    gradient(193, 123, 193, 236, '#ffc78b00', '#fffdf1', '#fff9eb', '#ffe7c9'),
  )
  path(
    'M81 167 Q81 182 99 182 M113 209 Q122 218 137 214 M305 195 Q314 194 319 184 M155 227 Q166 235 182 229',
    null,
    '#fff9f2',
    4,
  )
  path(
    'M79 159 C72 119 115 114 134 135 C122 164 95 167 79 159',
    light(103, 141, 34, '#fffefaab', '#fff0d000'),
  )
  path(
    'M115 135 C114 98 149 69 213 69 C270 69 308 95 303 139 C318 184 291 217 246 219 Q210 228 169 215 C118 208 98 175 117 135Z',
    light(208, 175, 103, '#fff2da', '#ffeac7', '#ffdeb5', '#efa185'),
    '#db835977',
    1.5,
  )
  for (const side of [-1, 1]) {
    at(211 + side * 65, 182, 0, 1, 0.65, () => {
      oval(0, 0, 34, 34, light(0, 0, 34, '#ff6a63b3', '#ff76687e', '#f86d5a00'))
      path('M-8 4 l3 -8 M-1 4l3 -8 M6 3l3 -8', null, '#ffc4ae', 2.8)
    })
  }

  // The muzzle and eye highlights stay lit from the upper left on both sides.
  oval(211, 187, 42, 30, light(211, 180, 34, '#fffdf3', '#fff3df', '#fffae600'))
  const gaze = 1.6 * sin(2 * phase - 0.3)
  eye(art, 162, -1, blink, gaze)
  eye(art, 260, 1, blink, gaze)
  path('M193 188 Q199 195 211 185 Q218 195 227 188 M211 177 L211 185', null, '#8c4836', 2.9)
  path(
    'M204 191 Q211 207 218 191 L211 186Z',
    gradient(211, 187, 211, 198, '#924238', '#f7887b'),
    '#8c4836',
    1.7,
  )
  path(
    'M203 174 C203 169 220 169 220 174 Q219 179 211 180 Q204 179 203 174Z',
    gradient(0, 170, 0, 179, '#a2513f', '#612e2b'),
  )
  oval(208, 173, 2, 1, '#ffba8a')
  path('M146 131 Q155 124 166 130 M257 129 Q266 124 273 130', null, '#ad6145a1', 3)

  // Overlapping curls frame the face and cast warm shadows into the fleece.
  path(
    'M113 108 C88 94 103 59 135 60 Q137 32 173 36 C186 11 231 19 235 41 Q266 28 278 62 C314 64 321 102 299 114 Q285 132 256 113 Q236 141 197 116 Q169 128 149 110 Q119 128 113 108',
    gradient(0, 34, 0, 126, '#ba601c', '#e08558', '#cb69315e'),
  )
  path(
    'M110 101 C94 78 108 56 129 57 Q130 26 170 33 C185 10 225 11 234 33 Q267 24 279 54 C319 55 321 101 295 111 Q276 120 254 103 Q230 130 197 110 Q163 121 149 102 Q127 118 110 101Z',
    gradient(198, 26, 219, 118, '#fff', '#fffcf4', '#fff8e7', '#f5c9a5'),
    edge,
  )
  path(
    'M129 60 C125 42 144 28 166 33 Q172 17 205 17 C245 18 251 67 222 76 C195 84 185 55 204 50 Q193 69 215 68 C236 66 226 36 204 34 Q165 30 165 60',
    light(179, 28, 69, '#fff', '#fff9ea', '#fadcb7'),
  )
  path('M136 61 Q143 43 162 43 M185 31 Q207 18 226 36', null, '#ffffff', 5)
  path(
    'M112 89 Q107 69 127 68 M157 83 Q153 101 176 100 M236 100 Q225 108 212 101 M278 71 Q293 70 295 85',
    null,
    '#fffefa',
    5,
  )

  horn(art, 107, -1)
  horn(art, 297, 1)
  at(96, 132, 0.18 * wave, 0.98, 0.98, () => {
    at(-8, 11, 0.13 * sin(phase * 4), 1, 1, () => {
      path('M0 2V31', null, '#f0a03d', 2.5)
      oval(0, 16, 5.5, 5.5, light(-2, 14, 8, ...gold))
      path('M0 21 Q-8 22 -7 45 Q-3 48 7 45 Q8 25 0 21', gradient(-7, 0, 7, 0, ...silk))
      path('M-5 26 H5', null, '#ffcc55', 3.5)
    })
    at(-8, -6, 0.37, 1.12, 1.12, () => flower(art))
    at(11, -15, -0.4, 0.58, 0.58, () => flower(art))
  })
}

export function drawLamb(ctx, t) {
  const clock = ((t % 12) + 12) % 12
  const phase = (clock * tau) / 12
  const lift = Math.min(1, Math.max(0, 1.7 * cos(phase * 2 - 0.35) - 0.35))
  const wave = lift * lift * (3 - 2 * lift)
  let blink = 0
  for (const time of [1.46, 4.25, 4.62, 7.64, 10.88]) {
    const fraction = Math.min(1, Math.abs(clock - time) / 0.17)
    blink = Math.max(blink, 0.5 + 0.5 * cos(Math.PI * fraction))
  }
  ctx.save()
  ctx.lineCap = ctx.lineJoin = 'round'
  const art = drawing(ctx)
  body(art, phase, wave)
  const breath = sin(3 * phase)
  art.at(201, 213 + 2.6 * breath, -0.03 * wave, 0.998, 1, () => {
    ctx.translate(-201, -213)
    scarf(art, phase)
    art.at(200, 163, 0.062 * sin(2 * phase - 0.4) - 0.045 * wave, 1, 1, () => {
      ctx.translate(-200, -163)
      face(art, phase, blink, wave)
    })
  })
  ctx.restore()
}
