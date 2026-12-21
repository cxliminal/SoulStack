// Original stereo soundscapes. Each render is seeded and independent, so a
// worker can discard and regenerate a scene without keeping sample banks.
const catalog = {
  纯噪音: [
    ['white', '白噪音', '均匀明亮的宽频沙声'],
    ['pink', '粉红噪音', '高频渐柔，像绵密的细雨'],
    ['brown', '棕噪音', '低沉、厚实的缓流'],
    ['green', '绿噪音', '集中在中频的温和底声'],
    ['velvet', '天鹅绒', '低频和柔软的中频交叠'],
    ['snow', '雪花屏', '轻薄明亮，低音很少'],
  ],
  雨声: [
    ['drizzle', '初春微雨', '细小雨丝，时疏时密'],
    ['window', '雨落玻璃', '隔窗听雨，近处水滴轻敲'],
    ['tent', '雨夜帐篷', '绷紧的篷布上密集的雨点'],
    ['leaves', '雨打芭蕉', '宽叶承雨，叶尖洒落水珠'],
    ['eaves', '屋檐滴雨', '檐下积水落入小水洼'],
    ['thunder', '远山雷雨', '稳定的雨幕，远处低雷滚动'],
  ],
  水岸: [
    ['shore', '细沙海岸', '长浪慢慢推上沙滩，缓缓退去'],
    ['rocks', '礁石浪花', '低沉涌浪撞上礁石，溅起水雾'],
    ['lake', '小舟轻摇', '近岸细浪轻拍木船'],
    ['brook', '山间小溪', '浅水越过卵石，气泡细碎'],
    ['spring', '空谷清泉', '泉眼冒泡，水滴落下带回声'],
    ['falls', '瀑布水雾', '持续的宽阔水声，底部暗涌'],
    ['dive', '潜入深蓝', '深水低鸣，偶尔有气泡升起'],
  ],
  山野: [
    ['pine', '高山松涛', '高低两股风在树梢来回穿行'],
    ['bamboo', '竹影摇曳', '竹叶摩挲，竹节轻碰'],
    ['birds', '清晨林间', '疏朗的鸟鸣从林间不同方向传来'],
    ['grass', '风过草坡', '柔风掠过长草，带起轻响'],
    ['crickets', '夏夜草虫', '远近交错的断续虫吟'],
    ['frogs', '荷塘夜色', '池畔低低的蛙声和草虫'],
    ['winter', '雪岭山口', '凛冽山风，带有起伏的低哨音'],
    ['cicadas', '午后蝉声', '林荫深处绵延的蝉鸣'],
  ],
  室内: [
    ['fire', '松木壁炉', '木柴缓慢燃烧，火星细碎作响'],
    ['cafe', '街角咖啡馆', '柔和的交谈底声，偶尔杯碟轻碰'],
    ['library', '图书馆', '安静的空调声和远近翻书声'],
    ['pencil', '铅笔速写', '铅笔尖在纸面来回勾画'],
    ['clock', '老钟书房', '轻柔的机械秒针和温暖房间底声'],
    ['vinyl', '黑胶空轨', '细腻的唱针摩擦声与轻微颗粒'],
    ['chimes', '廊下风铃', '微风吹动木制风铃，余音疏落'],
  ],
  旅途: [
    ['rail', '绿皮夜车', '有节律的车轮声，车厢轻轻晃动'],
    ['tram', '城间电车', '电机渐起，滑行穿过隧道'],
    ['cabin', '万米机舱', '平稳的引擎和送风口气流'],
    ['fan', '摇头风扇', '柔和的扇叶脉动由左至右'],
    ['road', '沿海公路', '轮胎滚过细路面，偶有车辆掠过'],
    ['ferry', '夜航轮渡', '低转速柴油机，舷边浪花'],
  ],
}
export const ambiences = Object.entries(catalog).flatMap(([category, items]) =>
  items.map(([name, title, description]) => ({
    id: 'amb-' + name,
    title,
    description,
    category,
    kind: 'ambience',
  })),
)

const tau = 2 * Math.PI
const sin = Math.sin
const sq = (x) => x * x
const fade = (u) => u * u * (3 - 2 * u)

// Difference of two one-pole low passes. Normalize the impulse response's
// energy so mix levels are RMS, independent of the bandwidth and sample rate.
function band(lo, hi, rate) {
  const a = hi ? 1 - Math.exp((-tau * hi) / rate) : 1
  const b = 1 - Math.exp((-tau * lo) / rate)
  const scale = Math.sqrt(3 / (a / (2 - a) + b / (2 - b) - (2 * a * b) / (a + b - a * b)))
  return { a, b, scale }
}

export function renderAmbience(id, sampleRate, seconds, seed = 1) {
  const track = ambiences.find((t) => t.id === id)
  if (!track) throw new RangeError('未找到音景')
  if (
    !Number.isInteger(sampleRate) ||
    sampleRate < 8000 ||
    sampleRate > 192000 ||
    !Number.isFinite(seconds) ||
    seconds <= 0 ||
    sampleRate * seconds > 12000000
  )
    throw new RangeError('音景采样参数无效')
  const rate = sampleRate
  const n = Math.max(1, Math.round(rate * seconds))
  const left = new Float32Array(n),
    right = new Float32Array(n)
  // Mix in the scene name so sharing a seed across tracks does not produce
  // correlated noise. The positive step is intentional even for a zero seed.
  let state = seed | 0
  for (const c of id) state = (Math.imul(31, state) + c.charCodeAt(0)) | 0
  if (!state) state = 1
  function random() {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 4294967296
  }
  const range = (lo, hi) => lo + random() * (hi - lo)
  const position = () => range(-0.91, 0.91)
  const choose = (values) => values[Math.floor(random() * values.length)]
  function scatter(hz, fn) {
    for (let t = range(0, 0.9 / hz); t < seconds; t += -Math.log(random()) / hz) fn(t)
  }
  // Smooth irregular envelopes sampled at control rate. A curve may be
  // shared by wind, foliage and birds without re-ordering the random stream.
  function drift(period, depth) {
    const points = Array.from({ length: Math.ceil(seconds / period) + 4 }, () => range(-1, 1))
    const shift = random()
    return (t) => {
      const u = t / period + shift
      const i = Math.floor(u)
      return 1 + depth * (points[i] + (points[i + 1] - points[i]) * fade(u - i))
    }
  }
  const steady = () => 1
  const center = () => 0
  const hop = Math.round(rate / 100)
  function bed(lo, hi, rms, gain = steady, width = 0.83, balance = center) {
    const { a, b, scale } = band(lo, hi, rate)
    const cross = 1 - width
    const level = (scale * rms) / Math.sqrt(1 + cross * cross)
    let l1 = 0,
      l2 = 0,
      r1 = 0,
      r2 = 0
    let ampL = level * gain(0) * Math.sqrt(1 - balance(0)),
      ampR = level * gain(0) * Math.sqrt(1 + balance(0))
    for (let i = 0; i < n;) {
      const end = Math.min(n, i + hop)
      const next = level * gain(end / rate)
      const pan = balance(end / rate)
      const deltaL = (next * Math.sqrt(1 - pan) - ampL) / (end - i)
      const deltaR = (next * Math.sqrt(1 + pan) - ampR) / (end - i)
      for (; i < end; i++) {
        const x = random() * 2 - 1,
          y = random() * 2 - 1
        l1 += a * (x - l1)
        l2 += b * (x - l2)
        r1 += a * (y - r1)
        r2 += b * (y - r2)
        left[i] += ampL * (l1 - l2 + cross * (r1 - r2))
        right[i] += ampR * (r1 - r2 + cross * (l1 - l2))
        ampL += deltaL
        ampR += deltaR
      }
    }
  }

  // Long resonances and motors. Smooth pitch changes integrate into the
  // phase, avoiding clicks when RPM changes.
  function hum(freq, amp, gain = steady, bend = steady, pan = 0) {
    let phase = random() * tau
    const step = (tau * freq) / rate
    const l = amp * Math.sqrt(1 - pan),
      r = amp * Math.sqrt(1 + pan)
    let v = gain(0),
      w = step * bend(0)
    for (let i = 0; i < n;) {
      const end = Math.min(n, i + hop)
      const dv = (gain(end / rate) - v) / (end - i),
        dw = (step * bend(end / rate) - w) / (end - i)
      for (; i < end; i++) {
        phase += w
        w += dw
        const sample = v * sin(phase)
        left[i] += l * sample
        right[i] += r * sample
        v += dv
      }
    }
  }
  // A short panned noise gesture. The attack is a fraction of the total
  // length. Interaural delay adds depth to nearby splashes and rustling.
  function brush(time, duration, lo, hi, amp, pan, attack = 0.08) {
    const { a, b, scale } = band(lo, hi, rate)
    const start = Math.round(time * rate)
    const offset = Math.round(rate * 0.00054 * pan)
    const il = start + Math.max(0, offset),
      ir = start + Math.max(0, -offset)
    const l = amp * scale * Math.sqrt(1 - pan),
      r = amp * scale * Math.sqrt(1 + pan)
    const count = Math.round(duration * rate)
    const end = Math.min(count, n - Math.max(il, ir))
    let x = 0,
      y = 0
    for (let i = Math.max(0, -start); i < end; i++) {
      const sample = 2 * random() - 1
      x += a * (sample - x)
      y += b * (sample - y)
      const u = i / count
      const env = u < attack ? fade(u / attack) : sq((1 - u) / (1 - attack))
      const v = (x - y) * env
      left[il + i] += v * l
      right[ir + i] += v * r
    }
  }
  // Damped resonator with a short attack. A rising sweep gives the
  // characteristic pitch of a collapsing air bubble or a small water drop.
  function note(time, duration, freq, amp, pan, sweep = 0, attack = 0.05) {
    const start = Math.round(time * rate)
    const count = Math.round(rate * duration)
    const end = Math.min(count, n - start)
    const l = amp * Math.sqrt(1 - pan),
      r = amp * Math.sqrt(1 + pan)
    const step = (tau * Math.min((rate * 0.46) / Math.max(1, 1 + sweep), freq)) / rate
    let phase = 0
    for (let i = Math.max(0, -start); i < end; i++) {
      const u = i / count
      phase += step * (1 + sweep * u)
      const y = sin(phase) * (u < attack ? fade(u / attack) : sq((1 - u) / (1 - attack)))
      left[start + i] += y * l
      right[start + i] += y * r
    }
  }
  const scene = id.slice(4)
  const air = drift(2.7, 0.31)
  const wind = drift(4.7, 0.68)
  const flurry = drift(0.7, 0.27)
  function drops(hz, base, amp, wet = 0.45) {
    scatter(hz, (t) => {
      const p = position(),
        f = base * range(0.65, 1.95),
        s = amp * range(0.2, 1) * air(t)
      const d = range(0.012, 0.043)
      brush(t, d, f * 0.4, f * 3, s * 0.58, p)
      note(t, d * 1.6, f, s, p, wet)
    })
  }
  function fire() {
    bed(45, 260, 0.038, flurry, 0.42)
    bed(400, 2300, 0.012, (t) => air(t) * flurry(t))
    scatter(16, (t) => {
      const p = position(),
        a = 0.075 * sq(random())
      brush(t, range(0.006, 0.024), 620, 4800, a, p)
      note(t, 0.028, range(200, 820), a * 0.65, p, -0.18)
    })
    scatter(0.47, (t) => {
      const p = position()
      for (let k = 0; k < 7; k++) brush(t + range(0, 0.28), 0.04, 150, 1700, range(0.012, 0.05), p)
    })
  }
  function surf(rough) {
    const gap = rough ? 5 : 9
    const phase = range(0, tau)
    const tide = (t) => (tau * t) / gap + phase + 0.25 * sin(t * 0.54) + 0.09 * sin(t * 1.4)
    const surge = (t) => 0.53 + 0.85 * sq(0.5 + 0.5 * sin(tide(t)))
    bed(28, rough ? 350 : 185, 0.046, surge, 0.52)
    bed(180, 1150, 0.023, (t) => surge(t - 0.58) * air(t))
    bed(700, 4150, 0.015, (t) => surge(t - 1.28) * flurry(t))
    for (let t = -gap; t < seconds; t += range(gap * 0.81, gap * 1.18)) {
      const p = position()
      brush(t, gap * 0.91, 690, 5500, 0.019, p, 0.32)
      if (rough) {
        brush(t + 0.42, 2, 45, 380, 0.04, p, 0.16)
        brush(t + 0.56, 1.9, 440, 3900, 0.026, p, 0.1)
      }
    }
  }
  function insects(level) {
    for (let i = 0; i < 4; i++) {
      const p = position(),
        f = range(2500, 3800)
      for (let t = range(0, 1); t < seconds; t += range(0.47, 1.65)) {
        const n = choose([3, 4, 5, 7])
        const a = level * range(0.35, 1) * air(t)
        for (let j = 0; j < n; j++) note(t + j * 0.051, 0.033, f, a, p, range(-0.03, 0.036), 0.29)
      }
    }
  }
  function birds() {
    // A few answering phrases at different distances, separated by quiet.
    for (let t = 0.22; t < seconds; t += range(2.7, 6.1)) {
      const p = position(),
        base = range(1380, 2200),
        size = range(0.014, 0.028)
      const phrase = choose([
        [1, 1.21, 1.12],
        [1, 0.93, 0.86, 0.83],
        [0.84, 1, 0.92, 1.2, 1.13],
        [1, 0.91],
      ])
      let at = t
      for (const f of phrase) {
        const d = range(0.092, 0.255)
        const glide = range(-0.25, 0.26)
        note(at, d, base * f, size, p, glide, 0.32)
        note(at, d * 0.9, base * f * 2, size * 0.13, p, glide, 0.28)
        note(at + 0.087, d * 1.2, base * f, size * 0.22, -p, glide, 0.35)
        at += d * 0.7 + range(0.012, 0.13)
      }
    }
  }
  function room() {
    bed(52, 260, 0.026, air, 0.5)
    bed(240, 1450, 0.011, flurry)
    hum(102, 0.006, air)
  }
  function wheels() {
    bed(38, 265, 0.039, air, 0.43)
    bed(315, 1400, 0.017, flurry)
    hum(58, 0.016, air, drift(2, 0.024))
  }
  switch (scene) {
    case 'white':
      bed(0, 0, 0.05)
      break
    case 'pink': {
      // Independent logarithmic bands have approximately equal energy.
      for (let lo = 16; lo < rate * 0.16; lo *= 2) bed(lo, lo * 2, 0.016, steady, lo < 130 ? 0.44 : 0.86)
      break
    }
    case 'brown':
      bed(22, 52, 0.05, steady, 0.47)
      break
    case 'green':
      bed(325, 740, 0.05)
      break
    case 'velvet':
      bed(34, 105, 0.042, steady, 0.45)
      bed(130, 430, 0.021)
      break
    case 'snow':
      bed(1750, 6700, 0.046, steady, 0.95)
      break
    case 'drizzle':
      bed(330, 3900, 0.026, air)
      bed(155, 1350, 0.022, flurry)
      drops(56, 1900, 0.023)
      break
    case 'window':
      bed(75, 540, 0.035, air)
      bed(450, 2400, 0.018, flurry)
      drops(35, 1030, 0.045, 0.16)
      drops(7, 450, 0.067, -0.18)
      break
    case 'tent':
      bed(140, 1100, 0.03, air)
      bed(560, 3500, 0.014)
      scatter(104, (t) => {
        const f = range(230, 560),
          p = position(),
          a = range(0.016, 0.056)
        note(t, 0.036, f, a, p, -0.18)
        note(t, 0.022, f * 1.63, 0.5 * a, p, -0.09)
        brush(t, 0.011, 540, 4300, 0.36 * a, p)
      })
      break
    case 'leaves':
      bed(85, 640, 0.03, wind)
      bed(680, 3800, 0.016, air)
      scatter(26, (t) => {
        const a = range(0.017, 0.052),
          p = position()
        brush(t, 0.043, 320, 2600, a, p)
        note(t, 0.066, range(300, 520), a, p, -0.21)
      })
      drops(5, 1500, 0.04)
      break
    case 'eaves':
      bed(170, 1500, 0.033, air)
      bed(950, 4400, 0.009, flurry)
      drops(18, 1270, 0.03)
      scatter(3, (t) => {
        const p = position(),
          f = range(530, 1100)
        brush(t, 0.053, 280, 2000, 0.036, p)
        note(t, 0.083, f, 0.085, p, 0.78)
        note(t + 0.06, 0.12, f * 1.04, 0.018, -p, 0.36)
      })
      break
    case 'thunder':
      bed(72, 490, 0.033, air)
      bed(450, 3300, 0.022, flurry)
      drops(27, 1080, 0.026)
      for (let t = 0.44; t < seconds; t += range(12, 19)) {
        const p = position()
        brush(t, 7.2, 24, 87, 0.064, p, 0.23)
        brush(t + 1.16, 5.1, 40, 154, 0.04, -p, 0.26)
        brush(t + 1.83, 5, 25, 98, 0.041, p * 0.3, 0.38)
      }
      break
    case 'shore':
      surf(false)
      break
    case 'rocks':
      surf(true)
      break
    case 'lake':
      bed(32, 240, 0.029, wind, 0.63)
      bed(220, 1600, 0.013, air)
      drops(9, 470, 0.052, 0.71)
      scatter(1.5, (t) => {
        const p = position()
        brush(t, 0.62, 130, 860, 0.027, p, 0.2)
        note(t, 0.28, range(93, 154), 0.04, p, -0.17)
      })
      break
    case 'brook':
      bed(110, 780, 0.025, air)
      bed(650, 3700, 0.018, flurry)
      drops(70, 540, 0.056, 0.63)
      drops(46, 1500, 0.028, 0.48)
      break
    case 'spring':
      bed(77, 620, 0.025, air)
      bed(560, 2300, 0.007, flurry)
      scatter(3, (t) => {
        const p = position(),
          f = range(540, 1360),
          a = range(0.038, 0.08)
        for (let k = 0; k < 4; k++)
          note(t + k * 0.164, 0.09 + k * 0.025, f, a * 0.47 ** k, k % 2 ? -p : p, 0.7)
        brush(t, 0.063, 690, 3300, 0.013, p)
      })
      break
    case 'falls':
      bed(26, 176, 0.041, air, 0.55)
      bed(110, 860, 0.036)
      bed(840, 4600, 0.021, flurry, 0.98)
      break
    case 'dive':
      bed(28, 118, 0.041, wind, 0.51)
      bed(84, 355, 0.015, flurry)
      scatter(0.58, (t) => {
        const p = position()
        for (let j = 0; j < 9; j++)
          note(t + range(0, 0.74), range(0.061, 0.14), range(130, 480), range(0.013, 0.05), p, 0.88)
      })
      break
    case 'pine':
      bed(42, 212, 0.03, wind, 0.48)
      bed(175, 890, 0.024, (t) => air(t) * flurry(t))
      bed(610, 3050, 0.016, (t) => wind(t) * flurry(t))
      break
    case 'bamboo':
      bed(92, 440, 0.024, air)
      bed(610, 2850, 0.014, wind)
      scatter(2, (t) => brush(t, 0.42, 870, 4580, 0.018, position(), 0.45))
      scatter(0.64, (t) => {
        const f = range(255, 620),
          p = position()
        note(t, 0.14, f, 0.05, p)
        note(t, 0.061, f * 2.77, 0.024, p)
        brush(t, 0.054, 340, 1900, 0.022, p)
      })
      break
    case 'birds':
      bed(78, 460, 0.025, wind)
      bed(520, 2050, 0.011, air)
      birds()
      break
    case 'grass':
      bed(60, 320, 0.024, wind)
      bed(340, 2460, 0.016, air)
      scatter(6, (t) => brush(t, range(0.17, 0.8), 1100, 5100, 0.012 * wind(t), position(), 0.37))
      break
    case 'crickets':
      bed(73, 580, 0.028, air)
      bed(920, 3400, 0.008, wind)
      insects(0.024)
      break
    case 'frogs':
      bed(56, 380, 0.027, wind)
      bed(490, 2200, 0.009, air)
      insects(0.009)
      scatter(0.84, (t) => {
        const p = position(),
          f = range(150, 340)
        for (let k = 0; k < 8; k++) {
          const at = t + k * 0.038
          note(at, 0.062, f, 0.041, p, -0.08, 0.2)
          note(at, 0.058, f * 2, 0.029, p, -0.09, 0.2)
          note(at, 0.056, f * 4.02, 0.012, p, -0.16, 0.25)
        }
      })
      break
    case 'winter':
      bed(32, 225, 0.039, wind, 0.48)
      bed(490, 2000, 0.012, air)
      hum(283, 0.014, wind, drift(3.25, 0.13), -0.42)
      hum(471, 0.008, air, drift(1.74, 0.064), 0.55)
      break
    case 'cicadas':
      bed(95, 610, 0.027, air)
      bed(1630, 4120, 0.009, (t) => wind(t) * (1 + 0.31 * sin(18 * t)))
      for (const freq of [2100, 2650, 3280]) {
        const rhythm = range(36, 74)
        hum(freq, 0.006, (t) => wind(t) * (1 + 0.5 * sin(t * rhythm)), drift(0.31, 0.022), position())
      }
      break
    case 'fire':
      fire()
      break
    case 'cafe':
      room()
      // Overlapping, mutually independent formant clouds. No speech samples.
      for (let i = 0; i < 5; i++) {
        const voice = drift(0.16, 0.88)
        const phrasing = drift(0.91, 0.74)
        const f = range(110, 260)
        const gain = (t) => voice(t) * phrasing(t)
        bed(f, 3 * f, 0.009, gain, 0.53)
        hum(f, 0.007, gain, drift(0.18, 0.092), position())
      }
      scatter(0.45, (t) => {
        const p = position(),
          f = range(810, 1550)
        note(t, 0.23, f, 0.028, p)
        note(t, 0.15, f * 1.57, 0.013, p)
        brush(t, 0.057, 760, 3580, 0.018, p)
      })
      break
    case 'library':
      room()
      scatter(0.35, (t) => {
        const p = position()
        brush(t, 0.49, 1020, 4000, 0.026, p, 0.54)
        brush(t + 0.26, 0.28, 340, 2240, 0.029, p, 0.21)
        brush(t + 0.37, 0.17, 170, 780, 0.036, p)
      })
      break
    case 'pencil':
      room()
      for (let t = 0.18; t < seconds; t += range(1.78, 3.12)) {
        const p = position()
        for (let k = 0; k < 11; k++)
          brush(t + 0.118 * k, range(0.061, 0.161), 900, 4600, range(0.013, 0.035), p * 0.7 + 0.02 * k, 0.31)
      }
      break
    case 'clock':
      room()
      for (let t = 0.31, i = 0; t < seconds; t++, i++) {
        const f = i % 2 ? 630 : 755
        note(t, 0.069, f, 0.037, 0.24)
        note(t, 0.042, f * 2.31, 0.02, 0.24)
        brush(t, 0.023, 310, 2200, 0.037, 0.24)
      }
      break
    case 'vinyl':
      bed(37, 180, 0.026, air)
      bed(440, 2300, 0.018, (t) => 1 + 0.13 * sin((tau * t) / 1.8))
      scatter(24, (t) => brush(t, range(0.003, 0.012), 620, 4170, 0.064 * sq(random()), position()))
      break
    case 'chimes':
      bed(62, 490, 0.028, wind)
      bed(510, 2310, 0.011, air)
      scatter(0.52, (t) => {
        const f = choose([294, 330, 392, 440, 494, 588, 660]),
          p = position()
        note(t, 1.46, f, 0.033, p, 0, 0.012)
        note(t, 0.71, f * 2.01, 0.01, p, 0, 0.016)
        note(t, 0.19, f * 3.41, 0.008, p)
      })
      break
    case 'rail':
      wheels()
      for (let t = 0.05; t < seconds; t += range(1.05, 1.11)) {
        for (const ofs of [0, 0.114, 0.46, 0.574]) {
          const at = t + ofs,
            p = position() * 0.51,
            a = range(0.046, 0.078)
          brush(at, 0.156, 52, 350, a, p)
          brush(at, 0.052, 590, 2450, a * 0.23, p)
          note(at, 0.16, 122, a * 0.66, p, -0.22)
        }
      }
      break
    case 'tram': {
      wheels()
      const speed = (t) => 1 + 0.31 * sin(t * 0.35) + 0.15 * sin(t * 0.58)
      hum(245, 0.011, air, speed)
      hum(490, 0.007, air, speed)
      bed(70, 750, 0.018, (t) => 1 + 0.65 * sin(t * 0.38))
      break
    }
    case 'cabin':
      bed(31, 165, 0.04, air, 0.46)
      bed(120, 770, 0.028)
      bed(630, 2350, 0.011, flurry)
      hum(86, 0.019, steady, drift(4, 0.012), -0.5)
      hum(87.2, 0.017, steady, drift(4, 0.012), 0.5)
      break
    case 'fan':
      bed(
        54,
        345,
        0.033,
        (t) => 1 + 0.34 * sin(0.71 * t) + 0.11 * sin(tau * 19 * t),
        0.68,
        (t) => 0.46 * sin(0.71 * t - 1.57),
      )
      bed(
        350,
        1900,
        0.017,
        (t) => 1 + 0.47 * sin(0.71 * t - 0.35),
        0.72,
        (t) => 0.59 * sin(0.71 * t - 1.57),
      )
      hum(99, 0.012, air, drift(3, 0.012))
      break
    case 'road':
      wheels()
      bed(380, 2450, 0.013, wind)
      for (let t = 0.55; t < seconds; t += range(4, 10)) {
        brush(t, 2.2, 65, 610, 0.03, -0.78, 0.48)
        brush(t + 0.57, 1.6, 400, 1720, 0.017, 0.64, 0.26)
      }
      break
    case 'ferry':
      bed(35, 179, 0.037, (t) => 1 + 0.15 * sin(t * 18), 0.46)
      bed(310, 1430, 0.014, air)
      hum(63, 0.025, air, drift(2.5, 0.014))
      hum(126, 0.015, flurry, drift(3, 0.014))
      drops(16, 410, 0.03)
      break
  }
  return [left, right]
}
