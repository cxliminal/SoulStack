// Scene ids are persisted. The original four keys stay valid on upgrade.
export const scenes = {
  tide: {
    name: '潮汐',
    tone: 'dark',
    color: '#23547f',
    clock: 'glass',
    source: '/tide.jpg',
    movement: '湖面涌动与粼粼波光',
  },
  ink: {
    name: '松烟',
    tone: 'light',
    color: '#f2e1c6',
    clock: 'serif',
    source: '/scenes/ink.jpg',
    movement: '山间雾气与飞鸟',
    focus: 83,
  },
  silk: { name: '绯绸', tone: 'dark', color: '#5e0c23', clock: 'serif', movement: '丝缎起伏与流动高光' },
  coast: {
    name: '海岸',
    tone: 'light',
    color: '#ffde81',
    clock: 'dial',
    source: '/scenes/riviera.jpg',
    movement: '云影掠过海岸，水面闪光',
    focus: 73,
  },
  twilight: {
    name: '暮色',
    tone: 'dark',
    color: '#101635',
    clock: 'orbit',
    source: '/twilight.jpg',
    movement: '极光、星群与流星',
    focus: 13,
  },
  lake: {
    name: '晨湖',
    tone: 'light',
    color: '#c0e9d6',
    clock: 'glass',
    source: '/scenes/lotus.jpg',
    movement: '锦鲤游弋与涟漪',
    focus: 88,
  },
  orbit: { name: '引力', tone: 'dark', color: '#101115', clock: 'orbit', movement: '日食与银色波纹' },
  mesa: { name: '旷野', tone: 'light', color: '#f6c181', clock: 'serif', movement: '沙丘、浮云与热气球' },
  grove: {
    name: '雨林',
    tone: 'dark',
    color: '#193d2c',
    clock: 'dial',
    source: '/scenes/grove.jpg',
    movement: '叶间光束与滑落的雨滴',
    focus: 34,
  },
  prism: { name: '流晶', tone: 'light', color: '#d8def5', clock: 'glass', movement: '虹彩玻璃与偏光' },
}
export const faces = { auto: '跟随主题', glass: '琉璃', dial: '表盘', serif: '书卷', orbit: '轨道' }
export const poster = (id) => scenes[id].source || '/scenes/' + id + '.jpg'
export const scenePosition = (id) => [scenes[id].focus || 50, id === 'tide' ? 46 : 50]

// WebKit can fire load before the pixels are available to drawImage and
// texImage2D. Share a single decode across the wallpaper and both glass passes.
let currentPoster
export function decodedPoster(id) {
  const url = poster(id)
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
