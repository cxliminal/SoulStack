// Honey-coloured retriever. Keep the paws planted on y=365 throughout the loop.
const curves = new Map()
function curve(d) {
  if (!curves.has(d)) curves.set(d, new Path2D(d))
  return curves.get(d)
}
const tau = Math.PI * 2
const { sin, cos } = Math
const edge = '#9e552691'
const cream = '#fffae9'

export function drawPuppy(ctx, t) {
  const u = ((t % 12) + 12) % 12
  const a = (tau * u) / 12
  const pulse = (at, span) => (1 + cos(Math.PI * Math.min(1, Math.abs(u - at) / span))) / 2
  const lean = pulse(3.25, 1.8) - pulse(8.6, 2.2)
  const tilt = -0.045 + 0.16 * lean + 0.018 * sin(2 * a)
  const blink = pulse(1.9, 0.15) + pulse(5.4, 0.17) + pulse(5.8, 0.13) + pulse(9.85, 0.19)
  const breath = sin(4 * a)
  // A retriever's tail settles between two happy beats instead of vibrating
  // continuously. The lower frequency also keeps the body and scarf in phase.
  const wag = sin(8 * a + 0.28 * sin(2 * a)) * (0.64 + 0.18 * cos(2 * a))
  function stops(g, colors) {
    colors.forEach((color, n) => g.addColorStop(n / (colors.length - 1), color))
    return g
  }
  const wash = (x, y, X, Y, ...colors) => stops(ctx.createLinearGradient(x, y, X, Y), colors)
  const glow = (x, y, r, ...colors) => stops(ctx.createRadialGradient(x, y, 0, x, y, r), colors)
  function paint(d, fill, stroke, width = 1.6) {
    const path = curve(d)
    if (fill) {
      ctx.fillStyle = fill
      ctx.fill(path)
    }
    if (stroke) {
      ctx.strokeStyle = stroke
      ctx.lineWidth = width
      ctx.stroke(path)
    }
  }
  function spot(x, y, w, h, fill, angle = 0) {
    ctx.beginPath()
    ctx.ellipse(x, y, w, h, angle, 0, tau)
    ctx.fillStyle = fill
    ctx.fill()
  }
  function pivot(x, y, r) {
    ctx.translate(x, y)
    ctx.rotate(r)
    ctx.translate(-x, -y)
  }

  ctx.save()
  ctx.lineCap = ctx.lineJoin = 'round'

  // Fluffy tail with a pale brush tip.
  ctx.save()
  pivot(128, 314, 0.32 * wag)
  const tail =
    'M136 329 C113 340 66 338 43 304 Q44 306 52 310 C33 292 33 277 38 258 Q39 266 44 268 C42 244 60 230 76 236 Q68 239 67 244 C88 240 98 261 96 272 Q93 267 88 266 C97 288 116 283 138 290 Z'
  paint(tail, wash(45, 235, 73, 332, '#ffe8ab', '#ffbb52', '#d47531'), edge)
  ctx.clip(curve(tail))
  paint(
    'M25 280 Q45 299 62 301 Q53 292 51 283 Q60 293 79 294 Q70 286 68 274 Q89 285 109 277 L101 214 H15 Z',
    wash(50, 247, 60, 300, cream, '#ffe2ac'),
  )
  ctx.restore()

  // Rounded haunches and paws.
  paint(
    'M104 291 C86 286 68 302 76 332 C81 349 107 355 138 350 Q206 363 269 350 C305 352 335 350 336 321 C338 300 327 287 309 293 C310 267 298 244 271 222 L144 219 C120 237 105 252 104 291Z',
    glow(187, 254, 151, '#ffc965', '#ffdc89', '#ed9c40', '#c86f30'),
    edge,
  )
  for (const side of [-1, 1]) {
    ctx.save()
    ctx.translate(207, 0)
    ctx.scale(side, 1)
    paint('M63 303 Q98 284 113 307 Q95 295 78 307 Q95 308 99 312 Q83 311 67 328Z', '#f3b04d8f')
    paint(
      'M76 328 C91 306 123 314 121 337 Q115 354 70 348 Z',
      wash(102, 317, 103, 350, cream, '#f9c885'),
      edge,
    )
    paint('M112 336 Q119 337 118 344 M102 339 Q108 341 107 348', null, '#cc8e59a0', 2)
    ctx.restore()
  }
  ctx.save()
  ctx.translate(0, -2 * breath)
  paint(
    'M138 240 Q127 258 136 263 L128 266 Q130 282 150 298 L143 298 Q157 316 183 320 L174 325 Q191 338 215 333 L212 338 Q247 333 259 315 L266 318 Q280 300 285 259 Z',
    wash(211, 242, 209, 336, '#dc9141', '#ffdda4', cream, '#ffda93'),
  )
  ctx.restore()
  for (const side of [-1, 1]) {
    ctx.save()
    ctx.translate(208 + side * 49, 0)
    ctx.scale(side, 1)
    paint(
      'M-30 286 Q-24 302 -32 327 C-48 355 -29 365 -4 364 C26 365 42 357 35 333 Q30 317 31 294 Q35 295 40 302 Q43 281 31 266',
      wash(-39, 342, 36, 300, '#db914f', '#ffde98', '#ffbc59', '#eca342'),
      edge,
    )
    paint('M31 303 Q35 315 29 331 Q20 327 30 314 M-16 298 Q-1 302 7 319 Q-17 308 -16 298', '#fff8c56c')
    paint(
      'M-32 329 Q-15 339 2 326 L1 331 Q19 321 34 330 C45 350 31 365 -4 364 Q-49 366 -32 329Z',
      wash(0, 326, 0, 365, cream, '#ffefcf', '#efbb80'),
      edge,
    )
    paint('M-14 347 Q-21 353 -16 363 M7 347 Q2 354 7 363', null, '#cc875c99', 2)
    ctx.restore()
  }

  // Embroidered kerchief, knotted on one side.
  ctx.save()
  ctx.translate(0, -2.6 * breath)
  const trim = '#116358'
  paint(
    'M132 226 Q88 212 90 255 Q103 265 132 251 Q83 258 85 295 Q133 296 148 248Z',
    wash(102, 219, 124, 289, '#6ddbaf', '#188371', '#0d655d'),
    trim,
  )
  paint(
    'M126 214 Q211 229 286 210 Q303 235 286 253 Q267 277 238 302 Q229 309 217 302 Q154 267 125 249 Q119 237 126 214Z',
    wash(212, 224, 224, 304, '#0f665f', '#17957b', '#56c79b'),
    trim,
  )
  paint('M141 250 Q186 275 220 295 Q229 301 236 295 L281 255', null, '#edffc19c', 2.4)
  paint('M174 253 Q208 272 267 251 Q230 280 174 253', '#0a706377')
  paint(
    'M124 259 Q110 253 101 241 Q103 252 124 259 M123 263 Q103 262 96 283 Q106 267 123 263 M153 253 Q186 259 202 281 Q174 259 153 253',
    '#00434352',
  )
  paint('M197 271 Q220 281 264 263 Q232 286 197 271', '#97f5bb65')
  ctx.save()
  ctx.translate(134, 259)
  ctx.rotate(0.09 * sin(4 * a + 0.1))
  spot(1, 4, 23, 23, '#1044334d')
  for (let j = 0; j < 9; j++) {
    ctx.rotate(tau / 9)
    paint(
      'M0 -4 C-18 -23 0 -32 5 -21 Q10 -15 0 -4Z',
      wash(0, -24, 0, -7, '#fffdf6', '#fffae4', '#ffdb96'),
      '#cc965563',
      1,
    )
  }
  spot(0, 0, 10, 10, glow(-3, -4, 13, '#fff591', '#ffce33', '#ed8622'))
  spot(-3, -3, 3, 2, '#fff3c6', -0.5)
  ctx.restore()
  ctx.restore()

  // The ears follow the head with a small delay.
  ctx.translate(2.5 * lean, -2.8 * breath)
  pivot(207, 195, tilt)
  for (const side of [-1, 1]) {
    ctx.save()
    ctx.translate(209, 0)
    ctx.scale(side === 1 ? 0.98 : -1, 1)
    pivot(89, 86, -side * (0.044 * sin(8 * a) + 0.045 * lean) + 0.046 * wag)
    paint(
      'M64 72 C104 49 126 76 144 104 Q139 101 135 101 C163 126 163 168 153 185 L158 180 Q153 209 123 221 Q96 231 82 204 L52 128Z',
      wash(123, 72, 81, 210, '#ffcb72', '#f19a3c', '#d1742a', '#aa4b25'),
      edge,
      2,
    )
    paint(
      'M138 112 Q162 162 138 182 Q145 152 138 112 M132 174 Q137 195 121 202 Q129 182 132 174',
      '#fff2b94d',
    )
    paint('M90 105 Q116 126 113 179 Q127 167 126 141 Q133 191 103 211 L74 181Z', '#a0462144')
    ctx.restore()
  }

  const head =
    'M100 151 Q93 97 146 61 Q162 51 185 48 Q174 40 167 43 Q182 31 203 41 Q209 26 232 28 Q220 32 221 42 Q249 33 262 53 Q289 59 312 92 Q328 112 325 152 Q337 164 337 179 Q332 175 326 175 Q338 193 327 205 Q328 200 323 196 Q318 220 290 231 L296 232 Q251 259 205 251 Q142 252 111 220 Q114 220 118 217 Q95 210 91 192 L87 198 Q81 175 97 165 L86 165 Q91 155 100 151Z'
  paint(head, glow(185, 84, 182, '#ffe6a2', '#ffcd70', '#f9b04d', '#d46f2e'), edge, 1.9)
  ctx.save()
  ctx.clip(curve(head))
  paint('M88 141 Q114 75 186 50 Q187 43 168 41 L210 42 Q214 31 232 27 L211 16 L82 38Z', '#ffefb875')
  paint('M149 74 Q160 57 188 57 Q169 63 149 74 M126 103 Q129 84 148 77 Q135 92 126 103', '#fff6c291')
  paint(
    'M118 129 Q109 146 111 159 L118 151 L118 159 Q114 175 98 172 L103 166 Q108 141 118 129 M303 92 Q315 108 311 128 Q313 119 305 116 Q311 133 317 139 Q327 113 303 92',
    '#ed9f433b',
  )
  paint('M175 54 Q203 53 206 63 Q205 57 193 53 Q218 48 233 59 Q215 38 175 54', '#fff6c27d')
  paint(
    'M92 198 Q127 177 169 190 Q199 196 211 155 Q220 140 221 125 L225 133 Q228 109 237 103 Q234 130 251 159 Q259 182 282 182 Q307 174 330 188 L334 175 L338 186 Q316 256 228 263 Q114 271 92 198Z',
    glow(222, 175, 112, '#fffdf0', '#fff3d2', '#ffda93'),
  )
  for (const x of [133, 306]) {
    ctx.save()
    ctx.translate(x, 188)
    ctx.scale(1, 0.68)
    spot(0, 0, 37, 37, glow(0, 0, 37, '#f06e509e', '#ff895771', '#ff7d5400'))
    ctx.restore()
    for (let j = -1; j <= 1; j++) spot(x + 6 * j, 189, 1.7, 4.1, '#ed795c91', 0.39)
  }
  ctx.restore()

  // Expressive almond eyes. Only the lids close, reflections stay on the pupils.
  for (const side of [-1, 1]) {
    ctx.save()
    ctx.translate(222 + side * 56, 151 - (side === 1 ? 2 : 0))
    ctx.scale(side === 1 ? 0.93 : 1, 1)
    ctx.save()
    ctx.scale(side, 1)
    ctx.translate(0, -5 * lean * side)
    paint('M-10 -34 Q-7 -50 14 -42 Q23 -36 14 -34 Q3 -39 -10 -34Z', '#fff1b6')
    ctx.restore()
    spot(0, 0, 31, 32, glow(0, 0, 31, '#91451b9e', '#ad571535', '#ac540000'))
    if (blink > 0.52) {
      ctx.save()
      ctx.globalAlpha *= Math.min(1, (blink - 0.52) * 3)
      paint('M-20 6 Q-3 -10 20 6', null, '#68361f', 4.5)
      ctx.restore()
    }
    if (blink > 0.79) {
      ctx.restore()
      continue
    }
    ctx.translate(0, 5 * blink)
    ctx.scale(1, 1 - 1.12 * blink)
    spot(0, 0, 21, 24, wash(0, -23, 0, 23, '#3c201b', '#793b22', '#fff1c5'))
    spot(0, -0.2, 20.7, 22.6, wash(0, -20, 0, 22, '#321d1b', '#401f18', '#ad562b', '#f1ac4a'))
    const look = 2.3 + 2 * lean
    spot(look, -2, 16.8, 18.1, glow(3, 0, 21, '#201722', '#341d20', '#633322'))
    spot(-6, -11, 7, 6.5, '#fffdf6')
    spot(8, -5, 2.5, 2.5, '#fff7d9')
    spot(7, 15, 4, 2, '#fff4b89c', -0.41)
    paint('M-20 -4 Q-18 -23 -2 -23 Q15 -25 20 -7', null, '#66321e', 2.7)
    ctx.restore()
  }

  // Open smile, panting tongue and velvety muzzle.
  paint('M195 197 Q201 232 226 232 Q252 231 256 197Z', '#6b2820')
  ctx.save()
  ctx.translate(226, 210)
  ctx.rotate(0.04 * sin(9 * a) - 0.33 * tilt)
  ctx.scale(1, 1 + 0.11 * sin(16 * a))
  paint(
    'M-18 -1 Q-23 30 -2 32 Q20 33 18 4 Q5 -6 -18 -1Z',
    wash(0, 3, 0, 33, '#cb4f45', '#ff837c', '#ffac99'),
    '#bd4d37',
  )
  paint('M0 6 L0 18', null, '#c842409c', 2.5)
  spot(9, 22, 2.1, 4.5, '#ffdfcdad', 0.6)
  ctx.restore()
  paint(
    'M178 191 C180 177 200 168 225 170 Q270 167 271 194 C264 218 241 220 226 203 C211 224 182 212 178 191Z',
    wash(226, 172, 225, 215, cream, '#fff9dd', '#ffe4b6'),
  )
  paint('M186 197 C190 213 212 219 226 201 Q243 222 264 197 M226 190 L226 202', null, '#6e3828', 3.8)
  for (const side of [-1, 1]) {
    spot(226 + side * 25, 193, 1.95, 1.8, '#b6713f99')
    spot(226 + side * 30, 188, 1.4, 1.6, '#b4714497')
  }
  paint(
    'M207 178 C209 166 242 165 245 177 C248 187 233 195 227 195 C219 195 205 186 207 178Z',
    wash(224, 168, 227, 194, '#835043', '#402527', '#281921'),
    '#502f26',
  )
  spot(220, 175, 7.5, 2.9, '#ffefda99', -0.16)
  spot(232, 174, 2, 1.6, '#ffedce80')
  ctx.restore()
}
