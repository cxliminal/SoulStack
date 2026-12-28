// These persisted IDs and static settings restore the first frame without
// importing animation parameters, preview data or the WebGL renderer.
export const posters = {
  tide: { tone: 'dark', color: '#23547f', clock: 'glass', source: '/tide.jpg' },
  ink: { tone: 'light', color: '#f2e1c6', clock: 'serif', source: '/scenes/ink.jpg', focus: 83 },
  silk: { tone: 'dark', color: '#5e0c23', clock: 'serif' },
  coast: { tone: 'light', color: '#ffde81', clock: 'dial', source: '/scenes/riviera.jpg', focus: 73 },
  twilight: { tone: 'dark', color: '#101635', clock: 'orbit', source: '/twilight.jpg', focus: 13 },
  lake: { tone: 'light', color: '#c0e9d6', clock: 'glass', source: '/scenes/lotus.jpg', focus: 88 },
  orbit: { tone: 'dark', color: '#101115', clock: 'orbit' },
  mesa: { tone: 'light', color: '#f6c181', clock: 'serif' },
  grove: { tone: 'dark', color: '#193d2c', clock: 'dial', source: '/scenes/grove.jpg', focus: 34 },
  prism: { tone: 'light', color: '#d8def5', clock: 'glass' },
  aurora: { tone: 'dark', color: '#203a58', clock: 'orbit', source: '/scenes/atlas/aurora.jpg' },
  rainwindow: { tone: 'dark', color: '#334d69', clock: 'glass', source: '/scenes/atlas/rainwindow.jpg' },
  desertmoon: { tone: 'dark', color: '#4a2942', clock: 'serif', source: '/scenes/atlas/desertmoon.jpg' },
  snowlantern: { tone: 'dark', color: '#273d59', clock: 'glass', source: '/scenes/atlas/snowlantern.jpg' },
  teahouse: { tone: 'light', color: '#d5b58e', clock: 'serif', source: '/scenes/atlas/teahouse.jpg' },
  neonnoir: { tone: 'dark', color: '#241a4d', clock: 'orbit', source: '/scenes/atlas/neonnoir.jpg' },
  lavender: { tone: 'light', color: '#b4a7d6', clock: 'glass', source: '/scenes/atlas/lavender.jpg' },
  coral: { tone: 'light', color: '#b7e3d9', clock: 'dial', source: '/scenes/atlas/coral.jpg' },
  cloudwatch: { focus: 70, tone: 'dark', color: '#384a74', clock: 'orbit', source: '/scenes/atlas/cloudwatch.jpg' },
  citydawn: { tone: 'light', color: '#f1b17a', clock: 'dial', source: '/scenes/atlas/citydawn.jpg' },
  candlelibrary: { tone: 'dark', color: '#4a2b24', clock: 'serif', source: '/scenes/atlas/candlelibrary.jpg' },
  bamboo: { tone: 'light', color: '#c5dfb8', clock: 'glass', source: '/scenes/atlas/bamboo.jpg' },
  firefly: { tone: 'dark', color: '#1b3827', clock: 'glass', source: '/scenes/atlas/firefly.jpg' },
  marble: { tone: 'light', color: '#d5d8e2', clock: 'serif', source: '/scenes/atlas/marble.jpg' },
  volcano: { tone: 'dark', color: '#351717', clock: 'orbit', source: '/scenes/atlas/volcano.jpg' },
  biolum: { tone: 'dark', color: '#0d3c49', clock: 'glass', source: '/scenes/atlas/biolum.jpg' },
  autumnlake: { tone: 'light', color: '#d7b17a', clock: 'glass', source: '/scenes/atlas/autumnlake.jpg' },
  frost: { tone: 'light', color: '#c9e5f0', clock: 'glass', source: '/scenes/atlas/frost.jpg' },
  cosmicdust: { tone: 'dark', color: '#151b3e', clock: 'orbit', source: '/scenes/atlas/cosmicdust.jpg' },
  goldenfield: { tone: 'light', color: '#f2c36d', clock: 'serif', source: '/scenes/atlas/goldenfield.jpg' },
  zodiac_rat: { tone: 'dark', color: '#2d3650', clock: 'orbit', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_rat.jpg' },
  zodiac_ox: { tone: 'light', color: '#b7c9bc', clock: 'serif', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_ox.jpg' },
  zodiac_tiger: { tone: 'dark', color: '#263c2d', clock: 'orbit', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_tiger.jpg' },
  zodiac_rabbit: { tone: 'dark', color: '#3d416b', clock: 'glass', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_rabbit.jpg' },
  zodiac_dragon: { tone: 'dark', color: '#1f3e59', clock: 'orbit', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_dragon.jpg' },
  zodiac_snake: { tone: 'dark', color: '#1d493a', clock: 'glass', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_snake.jpg' },
  zodiac_horse: { tone: 'light', color: '#d5b27d', clock: 'serif', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_horse.jpg' },
  zodiac_goat: { tone: 'light', color: '#b7cfe0', clock: 'glass', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_goat.jpg' },
  zodiac_monkey: { tone: 'dark', color: '#24483c', clock: 'dial', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_monkey.jpg' },
  zodiac_rooster: { tone: 'light', color: '#e0a66f', clock: 'serif', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_rooster.jpg' },
  zodiac_dog: { tone: 'dark', color: '#32455d', clock: 'glass', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_dog.jpg' },
  zodiac_pig: { tone: 'light', color: '#c0d9d4', clock: 'glass', shader: 'zodiac3d', source: '/scenes/atlas/zodiac_pig.jpg' },
  lamb: { pet: true, tone: 'light', color: '#ffd6ae', clock: 'glass' },
  kitten: { pet: true, tone: 'dark', color: '#354394', clock: 'glass' },
  puppy: { pet: true, tone: 'light', color: '#b4edec', clock: 'glass' },
}

export const faces = { auto: '跟随主题', glass: '琉璃', dial: '表盘', serif: '书卷', orbit: '轨道' }
export const portraitQuery = '(max-aspect-ratio: 4/5)'
export function poster(id, aspect) {
  const item = posters[id]
  if (item.shader === 'zodiac3d') {
    const portrait = aspect === undefined ? globalThis.matchMedia?.(portraitQuery)?.matches : aspect <= .8
    if (portrait) return '/scenes/atlas/portrait/' + id + '.jpg'
  }
  return item.source || '/scenes/' + id + '.jpg'
}
export const scenePosition = (id) => [posters[id].focus || 50, id === 'tide' ? 46 : 50]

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
