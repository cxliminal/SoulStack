// Scene ids are persisted. The original four keys stay valid on upgrade.
export const scenes = {
  tide: {
    name: '潮汐',
    tone: 'dark',
    color: '#23547f',
    clock: 'glass',
    source: '/tide.jpg',
    movement: '湖面涌动与粼粼波光',
    cinema: [1.04, 0.78, 0.22, 0.3],
    film: 0.82,
  },
  ink: {
    name: '松烟',
    tone: 'light',
    color: '#f2e1c6',
    clock: 'serif',
    source: '/scenes/ink.jpg',
    movement: '山间雾气与飞鸟',
    focus: 83,
    cinema: [0.93, 0.34, 0.18, 0.16],
    film: 0.72,
  },
  silk: {
    name: '绯绸',
    tone: 'dark',
    color: '#5e0c23',
    clock: 'serif',
    movement: '丝缎起伏与流动高光',
    cinema: [1.16, 0.72, 0.28, 0.36],
    film: 0.86,
  },
  coast: {
    name: '海岸',
    tone: 'light',
    color: '#ffde81',
    clock: 'dial',
    source: '/scenes/riviera.jpg',
    movement: '云影掠过海岸，水面闪光',
    focus: 73,
    cinema: [1.03, 0.18, 0.16, 0.22],
    film: 0.76,
  },
  twilight: {
    name: '暮色',
    tone: 'dark',
    color: '#101635',
    clock: 'orbit',
    source: '/twilight.jpg',
    movement: '极光、星群与流星',
    focus: 13,
    cinema: [1.12, 0.62, 0.3, 0.28],
    film: 0.82,
  },
  lake: {
    name: '晨湖',
    tone: 'light',
    color: '#c0e9d6',
    clock: 'glass',
    source: '/scenes/lotus.jpg',
    movement: '锦鲤游弋与涟漪',
    focus: 88,
    cinema: [0.96, 0.28, 0.18, 0.18],
    film: 0.2,
  },
  orbit: {
    name: '引力',
    tone: 'dark',
    color: '#101115',
    clock: 'orbit',
    movement: '日食与银色波纹',
    cinema: [1.08, 0.7, 0.3, 0.4],
    film: 0.86,
  },
  mesa: {
    name: '旷野',
    tone: 'light',
    color: '#f6c181',
    clock: 'serif',
    movement: '沙丘、浮云与热气球',
    cinema: [1.02, 0.1, 0.2, 0.2],
    film: 0.78,
  },
  grove: {
    name: '雨林',
    tone: 'dark',
    color: '#193d2c',
    clock: 'dial',
    source: '/scenes/grove.jpg',
    movement: '叶间光束与滑落的雨滴',
    focus: 34,
    cinema: [1.08, 0.38, 0.24, 0.3],
    film: 0.8,
  },
  prism: {
    name: '流晶',
    tone: 'light',
    color: '#d8def5',
    clock: 'glass',
    movement: '虹彩玻璃与偏光',
    cinema: [1.08, 0.48, 0.17, 0.24],
    film: 0.76,
  },
  aurora: {
    name: '极光山脊', tone: 'dark', color: '#203a58', clock: 'orbit', source: '/scenes/atlas/aurora.jpg',
    movement: '极光缓慢起伏，湖中映出流光', cinema: [1.08, 0.55, 0.24, 0.24], film: 0.18,
    params: [0, 0.22, 1, 0.7], paletteA: [0.04, 0.11, 0.18, 1], paletteB: [0.12, 0.55, 0.52, 1],
  },
  rainwindow: {
    name: '雨幕窗光', tone: 'dark', color: '#334d69', clock: 'glass', source: '/scenes/atlas/rainwindow.jpg',
    movement: '雨丝滑落，窗外灯光轻晕', cinema: [0.96, 0.34, 0.2, 0.18], film: 0.18,
    params: [1, 0.3, 1, 0.55], paletteA: [0.05, 0.09, 0.15, 1], paletteB: [0.25, 0.38, 0.55, 1],
  },
  desertmoon: {
    name: '沙漠月行', tone: 'dark', color: '#4a2942', clock: 'serif', source: '/scenes/atlas/desertmoon.jpg',
    movement: '月光掠过沙丘，尘埃缓慢漂移', cinema: [1.06, 0.66, 0.24, 0.28], film: 0.18,
    params: [2, 0.16, 1, 0.48], paletteA: [0.19, 0.07, 0.08, 1], paletteB: [0.62, 0.28, 0.14, 1],
  },
  snowlantern: {
    name: '雪夜灯笼', tone: 'dark', color: '#273d59', clock: 'glass', source: '/scenes/atlas/snowlantern.jpg',
    movement: '雪花落下，暖灯在雪幕中呼吸', cinema: [1.03, 0.42, 0.22, 0.2], film: 0.18,
    params: [3, 0.24, 1, 0.5], paletteA: [0.05, 0.1, 0.17, 1], paletteB: [0.38, 0.2, 0.12, 1],
  },
  teahouse: {
    name: '茶室蒸汽', tone: 'light', color: '#d5b58e', clock: 'serif', source: '/scenes/atlas/teahouse.jpg',
    movement: '茶盏升起细雾，木纹泛着暖光', cinema: [0.98, 0.22, 0.18, 0.12], film: 0.18,
    params: [4, 0.18, 1, 0.35], paletteA: [0.22, 0.1, 0.04, 1], paletteB: [0.68, 0.4, 0.16, 1],
  },
  neonnoir: {
    name: '霓虹暗巷', tone: 'dark', color: '#241a4d', clock: 'orbit', source: '/scenes/atlas/neonnoir.jpg',
    movement: '霓虹倒影流动，湿地面缓慢闪烁', cinema: [1.12, 0.72, 0.3, 0.34], film: 0.18,
    params: [5, 0.32, 1, 0.75], paletteA: [0.04, 0.03, 0.12, 1], paletteB: [0.42, 0.08, 0.48, 1],
  },
  lavender: {
    name: '薰衣草暮野', tone: 'light', color: '#b4a7d6', clock: 'glass', source: '/scenes/atlas/lavender.jpg',
    movement: '花海随风起伏，萤火在远处闪动', cinema: [1.02, 0.42, 0.2, 0.16], film: 0.18,
    params: [6, 0.2, 1, 0.42], paletteA: [0.22, 0.16, 0.31, 1], paletteB: [0.56, 0.42, 0.68, 1],
  },
  coral: {
    name: '珊瑚浅湾', tone: 'light', color: '#b7e3d9', clock: 'dial', source: '/scenes/atlas/coral.jpg',
    movement: '水下光斑穿过珊瑚，气泡缓缓上升', cinema: [1.02, 0.28, 0.18, 0.18], film: 0.18,
    params: [7, 0.24, 1, 0.45], paletteA: [0.03, 0.23, 0.25, 1], paletteB: [0.16, 0.61, 0.5, 1],
  },
  cloudwatch: {
    name: '云上观月', focus: 70, tone: 'dark', color: '#384a74', clock: 'orbit', source: '/scenes/atlas/cloudwatch.jpg',
    movement: '云层平移，月光从云隙间露出', cinema: [1.08, 0.6, 0.24, 0.26], film: 0.18,
    params: [8, 0.14, 1, 0.55], paletteA: [0.06, 0.1, 0.2, 1], paletteB: [0.29, 0.38, 0.62, 1],
  },
  citydawn: {
    name: '城市初醒', tone: 'light', color: '#f1b17a', clock: 'dial', source: '/scenes/atlas/citydawn.jpg',
    movement: '晨雾穿行楼宇，天际线泛起暖光', cinema: [1.02, 0.2, 0.18, 0.14], film: 0.18,
    params: [9, 0.12, 1, 0.36], paletteA: [0.12, 0.16, 0.26, 1], paletteB: [0.86, 0.38, 0.2, 1],
  },
  candlelibrary: {
    name: '烛火书阁', tone: 'dark', color: '#4a2b24', clock: 'serif', source: '/scenes/atlas/candlelibrary.jpg',
    movement: '烛火轻晃，书脊上的暖光缓慢游走', cinema: [1.06, 0.48, 0.28, 0.3], film: 0.18,
    params: [10, 0.18, 1, 0.4], paletteA: [0.08, 0.035, 0.02, 1], paletteB: [0.48, 0.2, 0.06, 1],
  },
  bamboo: {
    name: '竹影风声', tone: 'light', color: '#c5dfb8', clock: 'glass', source: '/scenes/atlas/bamboo.jpg',
    movement: '竹叶在微风中摆动，光束穿过叶隙', cinema: [1.01, 0.3, 0.16, 0.14], film: 0.18,
    params: [11, 0.2, 1, 0.38], paletteA: [0.05, 0.17, 0.08, 1], paletteB: [0.34, 0.62, 0.26, 1],
  },
  firefly: {
    name: '萤火草坡', tone: 'dark', color: '#1b3827', clock: 'glass', source: '/scenes/atlas/firefly.jpg',
    movement: '草坡呼吸，萤火以不同节奏闪烁', cinema: [1.04, 0.44, 0.2, 0.2], film: 0.18,
    params: [12, 0.16, 1, 0.45], paletteA: [0.03, 0.12, 0.06, 1], paletteB: [0.3, 0.52, 0.18, 1],
  },
  marble: {
    name: '大理石潮线', tone: 'light', color: '#d5d8e2', clock: 'serif', source: '/scenes/atlas/marble.jpg',
    movement: '水光游过石纹，金线微闪', cinema: [1.04, 0.36, 0.18, 0.2], film: 0.18,
    params: [13, 0.18, 1, 0.32], paletteA: [0.18, 0.2, 0.24, 1], paletteB: [0.55, 0.58, 0.66, 1],
  },
  volcano: {
    name: '火山暮光', tone: 'dark', color: '#351717', clock: 'orbit', source: '/scenes/atlas/volcano.jpg',
    movement: '熔岩在山腹中流动，火星缓慢升起', cinema: [1.1, 0.78, 0.3, 0.38], film: 0.18,
    params: [14, 0.24, 1, 0.7], paletteA: [0.08, 0.015, 0.01, 1], paletteB: [0.52, 0.09, 0.015, 1],
  },
  biolum: {
    name: '荧光海湾', tone: 'dark', color: '#0d3c49', clock: 'glass', source: '/scenes/atlas/biolum.jpg',
    movement: '蓝绿浮游生物在潮线中发光', cinema: [1.08, 0.52, 0.24, 0.26], film: 0.18,
    params: [15, 0.2, 1, 0.6], paletteA: [0.015, 0.09, 0.12, 1], paletteB: [0.02, 0.52, 0.46, 1],
  },
  autumnlake: {
    name: '秋水枫影', tone: 'light', color: '#d7b17a', clock: 'glass', source: '/scenes/atlas/autumnlake.jpg',
    movement: '枫叶缓慢飘过，水面反光横向流动', cinema: [1.02, 0.3, 0.18, 0.16], film: 0.18,
    params: [16, 0.14, 1, 0.42], paletteA: [0.18, 0.11, 0.05, 1], paletteB: [0.72, 0.32, 0.08, 1],
  },
  frost: {
    name: '霜花玻璃', tone: 'light', color: '#c9e5f0', clock: 'glass', source: '/scenes/atlas/frost.jpg',
    movement: '冬日斜光缓移，冰晶细微闪烁', cinema: [1.04, 0.3, 0.2, 0.18], film: 0.18,
    params: [17, 0.12, 1, 0.4], paletteA: [0.1, 0.22, 0.32, 1], paletteB: [0.48, 0.75, 0.9, 1],
  },
  cosmicdust: {
    name: '星尘深空', tone: 'dark', color: '#151b3e', clock: 'orbit', source: '/scenes/atlas/cosmicdust.jpg',
    movement: '星尘缓慢漂移，远处星群有呼吸感', cinema: [1.12, 0.7, 0.3, 0.34], film: 0.18,
    params: [18, 0.1, 1, 0.7], paletteA: [0.015, 0.02, 0.08, 1], paletteB: [0.26, 0.18, 0.54, 1],
  },
  goldenfield: {
    name: '金色麦浪', tone: 'light', color: '#f2c36d', clock: 'serif', source: '/scenes/atlas/goldenfield.jpg',
    movement: '日光随风掠过麦田，花粉在夕阳中飘动', cinema: [1.03, 0.24, 0.18, 0.16], film: 0.18,
    params: [19, 0.16, 1, 0.38], paletteA: [0.22, 0.12, 0.03, 1], paletteB: [0.85, 0.48, 0.1, 1],
  },
  // Original carved zodiac figures, with WebGL volume lighting and moving foregrounds.
  zodiac_rat: {
    name: '鼠 · 月下粮仓', tone: 'dark', color: '#2d3650', clock: 'orbit', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_rat.jpg', movement: '月色映亮玉鼠，细尘掠过粮仓',
    cinema: [1.06, 0.62, 0.24, 0.26], film: 0.18, params: [0, 0.18, 1, 0.62],
    paletteA: [0.055, 0.075, 0.13, 1], paletteB: [0.52, 0.34, 0.18, 1],
  },
  zodiac_ox: {
    name: '牛 · 雾岭牧场', tone: 'light', color: '#b7c9bc', clock: 'serif', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_ox.jpg', movement: '山雾穿过田埂，晨光滑过牛角',
    cinema: [1.02, 0.22, 0.18, 0.18], film: 0.18, params: [1, 0.1, 1, 0.56],
    paletteA: [0.12, 0.09, 0.065, 1], paletteB: [0.66, 0.4, 0.18, 1],
  },
  zodiac_tiger: {
    name: '虎 · 竹影山谷', tone: 'dark', color: '#263c2d', clock: 'orbit', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_tiger.jpg', movement: '竹影摇曳，金虎的琥珀纹理明暗交替',
    cinema: [1.08, 0.38, 0.24, 0.3], film: 0.18, params: [2, 0.14, 1, 0.68],
    paletteA: [0.055, 0.11, 0.065, 1], paletteB: [0.72, 0.42, 0.1, 1],
  },
  zodiac_rabbit: {
    name: '兔 · 月庭草坡', tone: 'dark', color: '#3d416b', clock: 'glass', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_rabbit.jpg', movement: '银色月光下，桂花从玉兔身旁飘落',
    cinema: [1.06, 0.64, 0.2, 0.24], film: 0.18, params: [3, 0.12, 1, 0.58],
    paletteA: [0.08, 0.09, 0.18, 1], paletteB: [0.54, 0.4, 0.58, 1],
  },
  zodiac_dragon: {
    name: '龙 · 云海天门', tone: 'dark', color: '#1f3e59', clock: 'orbit', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_dragon.jpg', movement: '云海流过青玉盘龙，鳞缘映出冷光',
    cinema: [1.1, 0.58, 0.26, 0.34], film: 0.18, params: [4, 0.16, 1, 0.82],
    paletteA: [0.03, 0.07, 0.12, 1], paletteB: [0.1, 0.58, 0.52, 1],
  },
  zodiac_snake: {
    name: '蛇 · 玉石雨林', tone: 'dark', color: '#1d493a', clock: 'glass', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_snake.jpg', movement: '雨丝穿过叶隙，露珠映着蛇身金线',
    cinema: [1.06, 0.34, 0.2, 0.3], film: 0.18, params: [5, 0.13, 1, 0.64],
    paletteA: [0.025, 0.09, 0.06, 1], paletteB: [0.2, 0.58, 0.33, 1],
  },
  zodiac_horse: {
    name: '马 · 风起荒原', tone: 'light', color: '#d5b27d', clock: 'serif', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_horse.jpg', movement: '风中扬起细沙，琥珀马沐浴在夕照中',
    cinema: [1.05, 0.25, 0.2, 0.2], film: 0.18, params: [6, 0.18, 1, 0.7],
    paletteA: [0.14, 0.075, 0.035, 1], paletteB: [0.76, 0.4, 0.14, 1],
  },
  zodiac_goat: {
    name: '羊 · 雪岭晨光', tone: 'light', color: '#b7cfe0', clock: 'glass', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_goat.jpg', movement: '雪花飘过山岩，羊角迎着熹微晨光',
    cinema: [1.04, 0.32, 0.2, 0.2], film: 0.18, params: [7, 0.1, 1, 0.62],
    paletteA: [0.12, 0.17, 0.22, 1], paletteB: [0.74, 0.82, 0.9, 1],
  },
  zodiac_monkey: {
    name: '猴 · 雨林金光', tone: 'dark', color: '#24483c', clock: 'dial', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_monkey.jpg', movement: '林间光束与花粉轻拂抱桃金猴',
    cinema: [1.08, 0.42, 0.22, 0.3], film: 0.18, params: [8, 0.17, 1, 0.7],
    paletteA: [0.04, 0.09, 0.065, 1], paletteB: [0.5, 0.28, 0.09, 1],
  },
  zodiac_rooster: {
    name: '鸡 · 朝霞村舍', tone: 'light', color: '#e0a66f', clock: 'serif', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_rooster.jpg', movement: '霞光映亮玉鸡，晨烟飘过村舍',
    cinema: [1.03, 0.2, 0.2, 0.18], film: 0.18, params: [9, 0.13, 1, 0.64],
    paletteA: [0.18, 0.07, 0.035, 1], paletteB: [0.84, 0.34, 0.12, 1],
  },
  zodiac_dog: {
    name: '狗 · 松林篝火', tone: 'dark', color: '#32455d', clock: 'glass', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_dog.jpg', movement: '篝火映着守夜的犬，火星随风飘起',
    cinema: [1.06, 0.48, 0.22, 0.28], film: 0.18, params: [10, 0.12, 1, 0.7],
    paletteA: [0.045, 0.065, 0.11, 1], paletteB: [0.62, 0.25, 0.08, 1],
  },
  zodiac_pig: {
    name: '猪 · 荷塘晨雾', tone: 'light', color: '#c0d9d4', clock: 'glass', shader: 'zodiac3d',
    source: '/scenes/atlas/zodiac_pig.jpg', movement: '荷瓣飘落，晨光照亮粉色玉猪',
    cinema: [1.02, 0.28, 0.18, 0.18], film: 0.18, params: [11, 0.1, 1, 0.58],
    paletteA: [0.13, 0.18, 0.18, 1], paletteB: [0.78, 0.42, 0.38, 1],
  },
  lamb: {
    name: '迎春小羊',
    pet: true,
    tone: 'light',
    color: '#ffd6ae',
    clock: 'glass',
    movement: '小羊拜年，灯笼轻晃、梅花飘落',
    cinema: [1.02, 0.2, 0.2, 0.18],
  },
  kitten: {
    name: '星月小猫',
    pet: true,
    tone: 'dark',
    color: '#354394',
    clock: 'glass',
    movement: '小猫招手，流星划过云海',
    cinema: [1.08, 0.62, 0.28, 0.28],
  },
  puppy: {
    name: '花田小狗',
    pet: true,
    tone: 'light',
    color: '#b4edec',
    clock: 'glass',
    movement: '小狗歪头摇尾，蝴蝶飞过雏菊',
    cinema: [1.04, 0.28, 0.2, 0.2],
  },
}
// The gallery uses inexpensive rendered previews, never all full-size plates.
for (const [id, scene] of Object.entries(scenes)) scene.sample = '/scenes/samples/' + id + '.jpg'
export const faces = { auto: '跟随主题', glass: '琉璃', dial: '表盘', serif: '书卷', orbit: '轨道' }
export const portraitQuery = '(max-aspect-ratio: 4/5)'
export function poster(id, aspect) {
  const item = scenes[id]
  if (item.shader === 'zodiac3d') {
    const portrait = aspect === undefined ? globalThis.matchMedia?.(portraitQuery)?.matches : aspect <= .8
    if (portrait) return '/scenes/atlas/portrait/' + id + '.jpg'
  }
  return item.source || '/scenes/' + id + '.jpg'
}
export const scenePosition = (id) => [scenes[id].focus || 50, id === 'tide' ? 46 : 50]

// WebKit can fire load before the pixels are available to drawImage and
// texImage2D. Share a single decode across the wallpaper and both glass passes.
let currentPoster
export function decodedPoster(id, aspect) {
  const url = poster(id, aspect)
  if (currentPoster?.url === url) return currentPoster.ready
  const image = new Image()
  image.src = url
  const ready = image
    .decode()
    .then(() => image)
    .catch((error) => {
      if (currentPoster?.ready === ready) currentPoster = null
      throw error
    })
  currentPoster = { url, ready }
  return ready
}

// CSS cover, shader sample and glass refraction must use the same crop.
export function sceneBounds({ width, height }, image, id) {
  const aspect = image.naturalWidth / image.naturalHeight
  const w = Math.max(width, height * aspect)
  const h = w / aspect
  const [x, y] = scenePosition(id)
  return [((width - w) * x) / 100, ((height - h) * y) / 100, w, h]
}
