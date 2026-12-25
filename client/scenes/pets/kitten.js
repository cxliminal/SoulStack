// A little orange tabby with a star charm. Artwork coordinates use a 400 × 400 square.
const paths = new Map()
function path(d) {
  if (!paths.has(d)) paths.set(d, new Path2D(d))
  return paths.get(d)
}

const tau = Math.PI * 2
const outline = '#a25c52b5'
const ginger = '#da6836'
const cream = '#fff9eb'

// An eased event on a twelve-second circle. The cosine keeps the joins at rest.
function pulse(t, at, span) {
  const u = Math.abs(t - at)
  return (1 + Math.cos(Math.PI * Math.min(1, Math.min(u, 12 - u) / span))) / 2
}

export function drawKitten(ctx, t) {
  t = ((t % 12) + 12) % 12
  const p = (tau * t) / 12
  const { sin, cos } = Math
  const wave = pulse(t, 2.45, 1.4) + pulse(t, 9.45, 1.6)
  const breath = sin(3 * p)
  const look = pulse(t, 5.7, 1.95)
  const blink = Math.min(
    1,
    1.25 *
      (pulse(t, 1.45, 0.2) +
        pulse(t, 4.2, 0.15) +
        pulse(t, 7.65, 0.22) +
        pulse(t, 8.02, 0.14) +
        pulse(t, 11.2, 0.18)),
  )
  const linear = (x, y, u, v, ...colors) => stops(ctx.createLinearGradient(x, y, u, v), colors)
  const radial = (x, y, r, ...colors) => stops(ctx.createRadialGradient(x, y, 0, x, y, r), colors)
  function stops(g, colors) {
    colors.forEach((s, i) => g.addColorStop(i / (colors.length - 1), s))
    return g
  }
  function fill(d, color, edge, width = 1.6) {
    const shape = path(d)
    ctx.fillStyle = color
    ctx.fill(shape)
    if (edge) line(d, edge, width)
  }
  function line(d, color, width = 1.6) {
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.stroke(path(d))
  }
  function oval(x, y, rx, ry, color, angle = 0) {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.ellipse(x, y, rx, ry, angle, 0, tau)
    ctx.fill()
  }
  function pivot(x, y, a) {
    ctx.translate(x, y)
    ctx.rotate(a)
    ctx.translate(-x, -y)
  }
  function inside(d) {
    ctx.save()
    ctx.clip(path(d))
  }
  ctx.save()
  ctx.lineCap = ctx.lineJoin = 'round'

  // The tail winds up slightly before she raises a paw.
  ctx.save()
  pivot(123, 314, 0.12 * cos(3 * p - 0.65) + 0.06 * sin(5 * p) + 0.12 * wave)
  const tail = 'M155 305C103 343 67 318 76 273C85 231 52 224 37 250C14 295 50 379 155 343Z'
  fill(tail, linear(49, 287, 36, 342, '#ffce78', '#ff9c43', '#db6a42'), outline)
  inside(tail)
  fill(
    'M23 295Q45 289 55 276Q53 285 50 288Q66 285 80 294L81 220H21Z',
    linear(42, 237, 57, 290, '#fffffa', '#fff2d5', '#efc1a4'),
  )
  fill('M86 290Q59 304 37 302Q58 314 93 304ZM104 306Q90 333 65 338Q102 341 125 317Z', ginger)
  line('M32 274Q33 245 53 241', '#ffffffea', 4)
  line('M32 297Q34 311 47 325', '#ffd798cb', 2.6)
  line('M40 312Q56 352 123 349', '#bb51574a', 10)
  ctx.restore()
  ctx.restore()

  // Haunches, bib and paws
  ctx.save()
  pivot(193, 359, 0.018 * sin(2 * p))
  fill(
    'M130 238Q92 262 102 295C66 304 79 358 132 355L245 356C303 366 316 313 283 299Q283 255 257 233Z',
    radial(171, 271, 119, '#fff2c1', '#ffbc62', '#f4863e', '#c66c60'),
    outline,
  )
  fill('M118 251Q119 288 97 283Q100 293 110 301L126 305L146 242Z', '#c760344c')
  fill('M82 318Q88 297 116 298Q108 306 82 318M84 330Q101 313 124 319Q106 321 89 339Z', '#d45a32a6')
  fill(
    'M149 235C121 266 128 304 125 330C154 365 228 368 252 342Q245 285 261 227Z',
    radial(188, 282, 82, '#fffefa', '#fff5dc', '#e0b6b2'),
    outline,
    1.2,
  )
  // Far foot and toes
  fill(
    'M235 332C245 308 269 307 282 325C300 341 286 364 258 362C234 362 223 352 235 332Z',
    linear(255, 320, 264, 366, '#fffff4', '#ffedd7', '#d6a7a4'),
    outline,
  )
  line('M266 362Q270 353 264 348M281 357Q282 348 278 344', '#bd8475aa', 1.7)
  fill(
    'M112 313C88 309 90 352 114 357C133 362 151 353 142 337Q129 316 112 313Z',
    linear(117, 316, 112, 355, cream, '#ffe8cd', '#dfb2ac'),
    outline,
  )
  line('M111 354Q110 347 114 343M125 358Q122 350 126 346', '#bd8475aa', 1.7)
  fill(
    'M131 263Q119 292 137 333C119 352 137 366 167 364C197 363 203 347 186 330L189 299Z',
    linear(123, 315, 197, 312, '#be7663', '#ffd57e', '#ffac53', '#db7365'),
    outline,
  )
  fill('M127 286Q150 295 164 286Q152 303 129 304M134 312Q152 319 172 307Q165 320 136 325Z', '#dc622fa8')
  fill(
    'M135 324Q142 328 147 324L146 329Q162 319 186 324L189 332C203 347 194 365 164 365C130 366 121 347 137 333Z',
    radial(155, 331, 36, '#fffff7', '#fff3d9', '#dfb4a9'),
    outline,
    1.2,
  )
  line('M147 363Q142 353 148 348M168 364Q162 355 167 349', '#ba786e9c', 1.8)
  oval(148, 337, 9, 5, '#fffef5', -0.4)
  ctx.restore()

  // Blue ribbon and enamel star
  ctx.save()
  ctx.translate(0, -2.2 * breath)
  fill(
    'M119 225C131 269 169 274 202 284Q242 275 275 242L267 220Z',
    linear(150, 238, 146, 271, '#374e94', '#547fe1', '#59c6ee'),
    '#405eab',
    1.8,
  )
  line('M143 257Q163 269 184 272M224 271Q243 264 255 255', '#bceffd', 2)
  ctx.save()
  pivot(204, 267, 0.11 * sin(4 * p - 0.7) + 0.17 * wave)
  oval(204, 274, 5, 8, '#be7344')
  oval(204, 273, 3, 7, '#ffe88a')
  fill(
    'M201 278Q205 270 209 279L214 288L225 290Q233 291 228 297L219 306L220 317Q221 324 214 321L204 315L193 321Q186 324 188 316L189 305L180 297Q175 291 183 290L195 288Z',
    linear(197, 276, 212, 322, '#fff8a8', '#ffd052', '#ee8b28'),
    '#a95b34',
    1.8,
  )
  fill('M204 280L198 292L184 294L196 298L204 312L214 302L224 294L211 292Z', '#ffe777')
  line('M204 281L197 293L184 294', '#fffadb', 2.6)
  ctx.restore()
  ctx.restore()

  // Head turn, sleepy tilts and ear twitches
  ctx.save()
  ctx.translate(1.6 * sin(2 * p), -2.8 * breath - 1.8 * look)
  pivot(196, 224, -0.033 + 0.035 * sin(p) + 0.105 * wave - 0.062 * look)
  function ear(x, y, sign, twitch) {
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(sign, 1)
    ctx.rotate(0.04 * sin(3 * p) + twitch)
    fill(
      'M-33 54C-38 32 -50 -48 -32 -58C-12 -70 35 -29 57 0L9 58Z',
      linear(-32, -59, 5, 30, '#ffe699', '#ffb453', '#eb7542'),
      outline,
      2,
    )
    fill(
      'M-25 37C-29 -2 -38 -42 -27 -45Q-14 -50 38 1Z',
      linear(-29, -34, -3, 20, '#e87978', '#ffb8aa', '#f98272'),
      '#ea8859',
    )
    fill('M-27 33Q-19 17 -26 -7Q-13 -3 -14 7L-8 0L-6 13L19 14L9 41Z', '#fff6d6')
    line('M-36 12Q-42 -53 -26 -55Q-18 -58 -4 -45', '#fff2c0', 4.3)
    ctx.restore()
  }
  ear(114, 94, 1, -0.19 * pulse(t, 3.9, 0.26) - 0.14 * pulse(t, 4.34, 0.18) - 0.09 * wave)
  ear(278, 95, -1, -0.22 * pulse(t, 7.6, 0.24) - 0.14 * pulse(t, 10.2, 0.3))
  const face =
    'M82 144C84 95 130 60 180 56Q172 47 160 48Q177 42 195 54Q194 46 190 43Q207 45 213 55C271 59 309 86 320 143Q325 162 335 169Q333 171 329 172Q332 185 339 190Q336 192 330 192C327 236 265 259 206 259C133 262 85 242 72 204Q64 205 61 203Q68 200 70 195Q61 195 57 190Q67 187 71 168Q66 169 62 168Q76 162 82 144Z'
  fill(face, radial(196, 132, 144, '#fffff8', '#fffaed', '#fff3db', '#e9c4b8'), outline, 2)
  inside(face)
  fill(
    'M54 170C98 199 121 172 156 161Q185 152 201 132L198 140Q209 129 210 119Q216 98 223 121C238 167 273 160 307 178Q336 185 346 168L330 43L82 44Z',
    radial(166, 74, 164, '#ffda83', '#ffbc5e', '#f99344', '#e6683f'),
  )
  fill(
    'M190 49Q187 72 198 91Q171 80 166 53M207 47C204 75 215 95 220 91Q229 75 231 49M254 48Q251 73 234 91Q262 84 276 57Z',
    '#df6a37bd',
  )
  fill(
    'M73 110Q96 136 119 128Q104 111 81 103ZM64 141Q100 158 123 146Q91 141 79 126ZM313 111Q298 116 292 130Q312 128 325 115ZM319 129Q306 146 290 148Q307 155 331 141Z',
    '#d96336c9',
  )
  line('M80 153Q105 61 187 59Q271 54 312 111', '#ffe3a870', 9)
  fill(
    'M64 186Q98 237 158 234L146 241Q238 259 298 214L295 221Q325 208 331 180L339 264L78 272Z',
    linear(179, 218, 181, 260, '#d4998400', '#f4beae85', '#c897ae82'),
  )
  line('M71 209Q114 271 246 255Q316 244 333 199', '#c5dfff8c', 6)
  line('M305 108Q321 137 320 147M327 184L332 187M320 219Q309 233 283 241', '#ffd4a7bf', 4)
  line('M105 119Q116 96 140 84M150 79L157 76', '#fff1c6b3', 5.5)
  line('M191 154Q202 142 206 129M220 139Q221 144 227 148M135 181L141 188', '#fff8ebba', 3)
  line(
    'M127 98L134 92M142 90L149 86M156 83L161 80M267 97L272 102M127 159L120 165M121 174L127 168',
    '#fff3be91',
    3,
  )
  for (const x of [122, 294]) {
    ctx.save()
    ctx.translate(x, 196)
    ctx.scale(1, 0.59)
    oval(0, 0, 35, 35, radial(0, 0, 34, '#ff9093c9', '#ffa4a18c', '#ff938b00'))
    ctx.restore()
    line(
      x === 122
        ? 'M111 199L115 193M121 200L125 194M131 199L135 193'
        : 'M284 199L288 193M294 200L298 194M304 199L308 193',
      '#dc6e6eab',
      2.4,
    )
  }
  ctx.restore()

  for (const [x, y, r] of [
    [159, 159, 1],
    [267, 159, 0.934],
  ]) {
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(r, 1)
    // The two lids meet over the iris, keeping its glints round during a blink.
    const end = -8 + 14 * blink
    const top = -37 + 34 * blink
    const bottom = 47 - 50 * blink
    const width = 32 - 13 * blink
    if (blink > 0) {
      ctx.save()
      ctx.beginPath()
      ctx.moveTo(-25, end)
      ctx.bezierCurveTo(-19, top, 19, top, 25, end)
      ctx.bezierCurveTo(width, bottom, -width, bottom, -25, end)
      ctx.clip()
    }
    oval(0, 0, 27.1, 30.1, '#fffdf8')
    oval(0, -0.5, 25.7, 29.7, linear(0, -30, 0, 31, '#392330', '#453248', '#27626c'))
    oval(0, 1, 23, 27, linear(0, -26, 0, 28, '#131f41', '#114960', '#1eb6b7', '#b9fff1'))
    const gx = 2 + 3 * sin(p) - 6 * look
    const gy = -3 - 4 * look
    oval(gx, gy, 16.5, 21.9, linear(0, -19, 0, 18, '#201724', '#19213a', '#202f4c'))
    oval(-5, -11, 17, 8, linear(0, -18, 0, -3, '#d5e2ff63', '#8aafea00'), -0.3)
    oval(-8, -13, 7.4, 6.4, '#fffef2', -0.35)
    oval(10, 7, 3.5, 3.5, '#fffef2')
    oval(4, -18, 2.6, 2.6, '#c2fffc')
    oval(-9, 19, 5, 2.7, '#a6fcea', 0.4)
    line('M4 25 Q14 22 18 14', '#a5fffa9c', 1.7)
    if (blink > 0) ctx.restore()
    ctx.beginPath()
    ctx.moveTo(-25, end)
    ctx.bezierCurveTo(-19, top, 19, top, 25, end)
    ctx.strokeStyle = '#603333'
    ctx.lineWidth = 4
    ctx.stroke()
    ctx.restore()
  }
  line('M145 119Q151 112 162 114M263 115Q274 113 280 120', '#894235a6', 3)
  oval(210, 198, 21, 15, '#fffdf4')
  oval(233, 198, 17, 14, '#fffdf4')
  ctx.save()
  ctx.translate(217, 203)
  ctx.scale(1, 0.68 + 0.34 * wave + 0.12 * cos(3 * p))
  fill('M-12 1Q0 -10 12 1C10 23 -11 21 -12 1Z', '#763941', '#6f3838', 2.4)
  fill('M-8 9Q-2 2 9 10Q0 20 -8 9Z', '#ff9299')
  ctx.restore()
  line('M217 190L217 197Q205 212 197 198M217 197Q226 211 236 197', '#783b36', 3.2)
  fill(
    'M209 184Q218 180 225 184Q228 187 218 193Q216 194 209 188Q207 185 209 184Z',
    linear(216, 183, 216, 193, '#ff979d', '#d46067'),
    '#ab5251',
    1.4,
  )
  oval(214, 185, 3, 1.3, '#ffddd2')
  line(
    'M106 193Q69 181 39 188M104 203Q70 203 45 217M116 213Q94 225 88 235M308 190Q334 173 361 178M309 199Q340 191 367 202M306 208Q329 212 345 226',
    '#945456ab',
    2,
  )
  ctx.restore()

  // A waving paw. The wrist turns independently from the shoulder.
  ctx.save()
  pivot(252, 307, 0.12 - 0.43 * wave + 0.085 * sin(3 * p))
  fill(
    'M237 269C213 296 234 349 263 345Q287 343 308 297L271 268Z',
    linear(257, 286, 243, 344, '#e48a49', '#ffcb78', '#d3784c'),
    outline,
  )
  fill('M264 345Q269 334 254 320Q280 322 278 341Z', '#ce6338c9')
  pivot(286, 292, 0.1 * sin(6 * p) + wave * 0.46 * sin(10 * p))
  fill(
    'M258 302C242 300 237 273 251 263C244 245 260 231 274 237C282 216 311 221 313 238C340 233 352 267 336 280C342 302 323 324 301 325Q268 330 258 302Z',
    radial(279, 250, 72, '#ffffff', '#fffbed', '#f2d1bb'),
    outline,
  )
  line('M254 268Q257 261 264 262M275 238L276 247M313 239Q316 245 314 251', '#e2ae99', 2.2)
  for (const [x, y, a] of [
    [265, 257, -0.36],
    [294, 244, 0.18],
    [324, 261, 0.5],
  ]) {
    oval(x, y, 8.8, 11, linear(x, y - 11, x, y + 11, '#d86f72', '#f69599', '#ffb9a0'), a)
    oval(x + 2, y - 4, 2.9, 1.9, '#ffd3c7', a)
  }
  fill(
    'M263 290C264 282 271 282 275 276C284 258 298 260 305 276C312 282 321 293 312 302C303 311 297 301 288 302C276 304 259 306 263 290Z',
    linear(289, 265, 293, 305, '#db7579', '#fe9697', '#ffbfaa'),
    '#d071757a',
    1.3,
  )
  oval(292, 272, 6, 3, '#ffd5bf', 0.3)
  ctx.restore()

  ctx.restore()
}
