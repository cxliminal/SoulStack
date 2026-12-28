import { posters } from './posters.js'

export { faces, poster, portraitQuery, scenePosition, decodedPoster, sceneBounds } from './posters.js'

// Loaded by the appearance picker and animated scenes. Keep each effect
// coupled to its poster by stable ID, independent of the gallery order.
const effects = {
  tide: {
    name: '潮汐', movement: '湖面涌动与粼粼波光',
    cinema: [1.04, 0.78, 0.22, 0.3], film: 0.82,
  },
  ink: {
    name: '松烟', movement: '山间雾气与飞鸟',
    cinema: [0.93, 0.34, 0.18, 0.16], film: 0.72,
  },
  silk: {
    name: '绯绸', movement: '丝缎起伏与流动高光',
    cinema: [1.16, 0.72, 0.28, 0.36], film: 0.86,
  },
  coast: {
    name: '海岸', movement: '云影掠过海岸，水面闪光',
    cinema: [1.03, 0.18, 0.16, 0.22], film: 0.76,
  },
  twilight: {
    name: '暮色', movement: '极光、星群与流星',
    cinema: [1.12, 0.62, 0.3, 0.28], film: 0.82,
  },
  lake: {
    name: '晨湖', movement: '锦鲤游弋与涟漪',
    cinema: [0.96, 0.28, 0.18, 0.18], film: 0.2,
  },
  orbit: {
    name: '引力', movement: '日食与银色波纹',
    cinema: [1.08, 0.7, 0.3, 0.4], film: 0.86,
  },
  mesa: {
    name: '旷野', movement: '沙丘、浮云与热气球',
    cinema: [1.02, 0.1, 0.2, 0.2], film: 0.78,
  },
  grove: {
    name: '雨林', movement: '叶间光束与滑落的雨滴',
    cinema: [1.08, 0.38, 0.24, 0.3], film: 0.8,
  },
  prism: {
    name: '流晶', movement: '虹彩玻璃与偏光',
    cinema: [1.08, 0.48, 0.17, 0.24], film: 0.76,
  },
  aurora: {
    name: '极光山脊', movement: '极光缓慢起伏，湖中映出流光',
    cinema: [1.08, 0.55, 0.24, 0.24], film: 0.18, params: [0, 0.22, 1, 0.7],
    paletteA: [0.04, 0.11, 0.18, 1], paletteB: [0.12, 0.55, 0.52, 1],
  },
  rainwindow: {
    name: '雨幕窗光', movement: '雨丝滑落，窗外灯光轻晕',
    cinema: [0.96, 0.34, 0.2, 0.18], film: 0.18, params: [1, 0.3, 1, 0.55],
    paletteA: [0.05, 0.09, 0.15, 1], paletteB: [0.25, 0.38, 0.55, 1],
  },
  desertmoon: {
    name: '沙漠月行', movement: '月光掠过沙丘，尘埃缓慢漂移',
    cinema: [1.06, 0.66, 0.24, 0.28], film: 0.18, params: [2, 0.16, 1, 0.48],
    paletteA: [0.19, 0.07, 0.08, 1], paletteB: [0.62, 0.28, 0.14, 1],
  },
  snowlantern: {
    name: '雪夜灯笼', movement: '雪花落下，暖灯在雪幕中呼吸',
    cinema: [1.03, 0.42, 0.22, 0.2], film: 0.18, params: [3, 0.24, 1, 0.5],
    paletteA: [0.05, 0.1, 0.17, 1], paletteB: [0.38, 0.2, 0.12, 1],
  },
  teahouse: {
    name: '茶室蒸汽', movement: '茶盏升起细雾，木纹泛着暖光',
    cinema: [0.98, 0.22, 0.18, 0.12], film: 0.18, params: [4, 0.18, 1, 0.35],
    paletteA: [0.22, 0.1, 0.04, 1], paletteB: [0.68, 0.4, 0.16, 1],
  },
  neonnoir: {
    name: '霓虹暗巷', movement: '霓虹倒影流动，湿地面缓慢闪烁',
    cinema: [1.12, 0.72, 0.3, 0.34], film: 0.18, params: [5, 0.32, 1, 0.75],
    paletteA: [0.04, 0.03, 0.12, 1], paletteB: [0.42, 0.08, 0.48, 1],
  },
  lavender: {
    name: '薰衣草暮野', movement: '花海随风起伏，萤火在远处闪动',
    cinema: [1.02, 0.42, 0.2, 0.16], film: 0.18, params: [6, 0.2, 1, 0.42],
    paletteA: [0.22, 0.16, 0.31, 1], paletteB: [0.56, 0.42, 0.68, 1],
  },
  coral: {
    name: '珊瑚浅湾', movement: '水下光斑穿过珊瑚，气泡缓缓上升',
    cinema: [1.02, 0.28, 0.18, 0.18], film: 0.18, params: [7, 0.24, 1, 0.45],
    paletteA: [0.03, 0.23, 0.25, 1], paletteB: [0.16, 0.61, 0.5, 1],
  },
  cloudwatch: {
    name: '云上观月', movement: '云层平移，月光从云隙间露出',
    cinema: [1.08, 0.6, 0.24, 0.26], film: 0.18, params: [8, 0.14, 1, 0.55],
    paletteA: [0.06, 0.1, 0.2, 1], paletteB: [0.29, 0.38, 0.62, 1],
  },
  citydawn: {
    name: '城市初醒', movement: '晨雾穿行楼宇，天际线泛起暖光',
    cinema: [1.02, 0.2, 0.18, 0.14], film: 0.18, params: [9, 0.12, 1, 0.36],
    paletteA: [0.12, 0.16, 0.26, 1], paletteB: [0.86, 0.38, 0.2, 1],
  },
  candlelibrary: {
    name: '烛火书阁', movement: '烛火轻晃，书脊上的暖光缓慢游走',
    cinema: [1.06, 0.48, 0.28, 0.3], film: 0.18, params: [10, 0.18, 1, 0.4],
    paletteA: [0.08, 0.035, 0.02, 1], paletteB: [0.48, 0.2, 0.06, 1],
  },
  bamboo: {
    name: '竹影风声', movement: '竹叶在微风中摆动，光束穿过叶隙',
    cinema: [1.01, 0.3, 0.16, 0.14], film: 0.18, params: [11, 0.2, 1, 0.38],
    paletteA: [0.05, 0.17, 0.08, 1], paletteB: [0.34, 0.62, 0.26, 1],
  },
  firefly: {
    name: '萤火草坡', movement: '草坡呼吸，萤火以不同节奏闪烁',
    cinema: [1.04, 0.44, 0.2, 0.2], film: 0.18, params: [12, 0.16, 1, 0.45],
    paletteA: [0.03, 0.12, 0.06, 1], paletteB: [0.3, 0.52, 0.18, 1],
  },
  marble: {
    name: '大理石潮线', movement: '水光游过石纹，金线微闪',
    cinema: [1.04, 0.36, 0.18, 0.2], film: 0.18, params: [13, 0.18, 1, 0.32],
    paletteA: [0.18, 0.2, 0.24, 1], paletteB: [0.55, 0.58, 0.66, 1],
  },
  volcano: {
    name: '火山暮光', movement: '熔岩在山腹中流动，火星缓慢升起',
    cinema: [1.1, 0.78, 0.3, 0.38], film: 0.18, params: [14, 0.24, 1, 0.7],
    paletteA: [0.08, 0.015, 0.01, 1], paletteB: [0.52, 0.09, 0.015, 1],
  },
  biolum: {
    name: '荧光海湾', movement: '蓝绿浮游生物在潮线中发光',
    cinema: [1.08, 0.52, 0.24, 0.26], film: 0.18, params: [15, 0.2, 1, 0.6],
    paletteA: [0.015, 0.09, 0.12, 1], paletteB: [0.02, 0.52, 0.46, 1],
  },
  autumnlake: {
    name: '秋水枫影', movement: '枫叶缓慢飘过，水面反光横向流动',
    cinema: [1.02, 0.3, 0.18, 0.16], film: 0.18, params: [16, 0.14, 1, 0.42],
    paletteA: [0.18, 0.11, 0.05, 1], paletteB: [0.72, 0.32, 0.08, 1],
  },
  frost: {
    name: '霜花玻璃', movement: '冬日斜光缓移，冰晶细微闪烁',
    cinema: [1.04, 0.3, 0.2, 0.18], film: 0.18, params: [17, 0.12, 1, 0.4],
    paletteA: [0.1, 0.22, 0.32, 1], paletteB: [0.48, 0.75, 0.9, 1],
  },
  cosmicdust: {
    name: '星尘深空', movement: '星尘缓慢漂移，远处星群有呼吸感',
    cinema: [1.12, 0.7, 0.3, 0.34], film: 0.18, params: [18, 0.1, 1, 0.7],
    paletteA: [0.015, 0.02, 0.08, 1], paletteB: [0.26, 0.18, 0.54, 1],
  },
  goldenfield: {
    name: '金色麦浪', movement: '日光随风掠过麦田，花粉在夕阳中飘动',
    cinema: [1.03, 0.24, 0.18, 0.16], film: 0.18, params: [19, 0.16, 1, 0.38],
    paletteA: [0.22, 0.12, 0.03, 1], paletteB: [0.85, 0.48, 0.1, 1],
  },
  // Original carved zodiac figures, with WebGL volume lighting and moving foregrounds.
  zodiac_rat: {
    name: '鼠 · 月下粮仓', movement: '月色映亮玉鼠，细尘掠过粮仓',
    cinema: [1.06, 0.62, 0.24, 0.26], film: 0.18, params: [0, 0.18, 1, 0.62],
    paletteA: [0.055, 0.075, 0.13, 1], paletteB: [0.52, 0.34, 0.18, 1],
  },
  zodiac_ox: {
    name: '牛 · 雾岭牧场', movement: '山雾穿过田埂，晨光滑过牛角',
    cinema: [1.02, 0.22, 0.18, 0.18], film: 0.18, params: [1, 0.1, 1, 0.56],
    paletteA: [0.12, 0.09, 0.065, 1], paletteB: [0.66, 0.4, 0.18, 1],
  },
  zodiac_tiger: {
    name: '虎 · 竹影山谷', movement: '竹影摇曳，金虎的琥珀纹理明暗交替',
    cinema: [1.08, 0.38, 0.24, 0.3], film: 0.18, params: [2, 0.14, 1, 0.68],
    paletteA: [0.055, 0.11, 0.065, 1], paletteB: [0.72, 0.42, 0.1, 1],
  },
  zodiac_rabbit: {
    name: '兔 · 月庭草坡', movement: '银色月光下，桂花从玉兔身旁飘落',
    cinema: [1.06, 0.64, 0.2, 0.24], film: 0.18, params: [3, 0.12, 1, 0.58],
    paletteA: [0.08, 0.09, 0.18, 1], paletteB: [0.54, 0.4, 0.58, 1],
  },
  zodiac_dragon: {
    name: '龙 · 云海天门', movement: '云海流过青玉盘龙，鳞缘映出冷光',
    cinema: [1.1, 0.58, 0.26, 0.34], film: 0.18, params: [4, 0.16, 1, 0.82],
    paletteA: [0.03, 0.07, 0.12, 1], paletteB: [0.1, 0.58, 0.52, 1],
  },
  zodiac_snake: {
    name: '蛇 · 玉石雨林', movement: '雨丝穿过叶隙，露珠映着蛇身金线',
    cinema: [1.06, 0.34, 0.2, 0.3], film: 0.18, params: [5, 0.13, 1, 0.64],
    paletteA: [0.025, 0.09, 0.06, 1], paletteB: [0.2, 0.58, 0.33, 1],
  },
  zodiac_horse: {
    name: '马 · 风起荒原', movement: '风中扬起细沙，琥珀马沐浴在夕照中',
    cinema: [1.05, 0.25, 0.2, 0.2], film: 0.18, params: [6, 0.18, 1, 0.7],
    paletteA: [0.14, 0.075, 0.035, 1], paletteB: [0.76, 0.4, 0.14, 1],
  },
  zodiac_goat: {
    name: '羊 · 雪岭晨光', movement: '雪花飘过山岩，羊角迎着熹微晨光',
    cinema: [1.04, 0.32, 0.2, 0.2], film: 0.18, params: [7, 0.1, 1, 0.62],
    paletteA: [0.12, 0.17, 0.22, 1], paletteB: [0.74, 0.82, 0.9, 1],
  },
  zodiac_monkey: {
    name: '猴 · 雨林金光', movement: '林间光束与花粉轻拂抱桃金猴',
    cinema: [1.08, 0.42, 0.22, 0.3], film: 0.18, params: [8, 0.17, 1, 0.7],
    paletteA: [0.04, 0.09, 0.065, 1], paletteB: [0.5, 0.28, 0.09, 1],
  },
  zodiac_rooster: {
    name: '鸡 · 朝霞村舍', movement: '霞光映亮玉鸡，晨烟飘过村舍',
    cinema: [1.03, 0.2, 0.2, 0.18], film: 0.18, params: [9, 0.13, 1, 0.64],
    paletteA: [0.18, 0.07, 0.035, 1], paletteB: [0.84, 0.34, 0.12, 1],
  },
  zodiac_dog: {
    name: '狗 · 松林篝火', movement: '篝火映着守夜的犬，火星随风飘起',
    cinema: [1.06, 0.48, 0.22, 0.28], film: 0.18, params: [10, 0.12, 1, 0.7],
    paletteA: [0.045, 0.065, 0.11, 1], paletteB: [0.62, 0.25, 0.08, 1],
  },
  zodiac_pig: {
    name: '猪 · 荷塘晨雾', movement: '荷瓣飘落，晨光照亮粉色玉猪',
    cinema: [1.02, 0.28, 0.18, 0.18], film: 0.18, params: [11, 0.1, 1, 0.58],
    paletteA: [0.13, 0.18, 0.18, 1], paletteB: [0.78, 0.42, 0.38, 1],
  },
  lamb: {
    name: '迎春小羊', movement: '小羊拜年，灯笼轻晃、梅花飘落',
    cinema: [1.02, 0.2, 0.2, 0.18],
  },
  kitten: {
    name: '星月小猫', movement: '小猫招手，流星划过云海',
    cinema: [1.08, 0.62, 0.28, 0.28],
  },
  puppy: {
    name: '花田小狗', movement: '小狗歪头摇尾，蝴蝶飞过雏菊',
    cinema: [1.04, 0.28, 0.2, 0.2],
  },
}

export const scenes = Object.fromEntries(
  Object.entries(effects).map(([id, effect]) => [
    id,
    { ...posters[id], ...effect, sample: '/scenes/samples/' + id + '.jpg' },
  ]),
)
