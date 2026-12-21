// The same source builder is used for the on-screen preview and validated again by the server.
export const MEDIA_ID = 'media-downloads'
export const browsers = ['chrome', 'safari', 'firefox', 'edge', 'brave', 'chromium', 'opera', 'vivaldi']
export const audioFormats = ['mp3', 'm4a', 'flac', 'wav', 'opus', 'vorbis', 'aac']
export const sponsorLabels = {
  sponsor: '赞助段',
  intro: '片头',
  outro: '片尾',
  selfpromo: '自我推广',
  interaction: '互动提醒',
  preview: '预告',
  music_offtopic: '非音乐段',
  filler: '填充内容',
  hook: '开场问候',
}
export const xSources = {
  link: '完整链接',
  media: '媒体页',
  timeline: '全部时间线',
  with_replies: '含回复',
  likes: '点赞',
  bookmarks: '我的书签',
  highlights: '精选',
  photo: '头像',
  header_photo: '背景图',
  search: '关键词搜索',
}
export const pathTokens = ['platform', 'author', 'year', 'month', 'date', 'id', 'num', 'title', 'ext']
export const mediaTemplates = {
  video: '{platform}/{author}/{title} [{id}].{ext}',
  gallery: '{platform}/{author}/{year}-{month}/{id}_{num}.{ext}',
}
export const mediaDefaults = {
  mode: 'video',
  source: 'link',
  input: '',
  browser: '',
  proxy: '',
  direct: false,
  folder: '',
  template: '',
  archive: true,
  after: '',
  before: '',
  threads: 4,
  delay: 1,
  retries: 5,
  rate: 0,
  type: 'video',
  container: 'mp4',
  audio: 'mp3',
  audioQuality: '0',
  height: 0,
  fps: 0,
  codec: '',
  formatId: '',
  clipFrom: '',
  clipTo: '',
  precise: false,
  playlist: false,
  fromStart: false,
  subs: 'none',
  languages: 'zh.*,en.*',
  autoSubs: false,
  embedSubs: false,
  thumbnail: false,
  embedThumbnail: false,
  embedMetadata: true,
  info: false,
  description: false,
  sponsors: [],
  kind: 'all',
  minWidth: 0,
  minHeight: 0,
  filter: '',
  stopAfter: 0,
  limit: 0,
  cursor: '',
  videoEngine: 'ytdl',
  retweets: false,
  quoted: false,
  replies: 'all',
  cards: false,
  textPosts: false,
  json: true,
  txt: false,
  pack: '',
  wait: true,
}

export function xHost(hostname) {
  return /^(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com$/i.test(hostname)
}

export function sourceUrl(source, input) {
  const value = input.trim()
  if (source === 'link') return value
  if (source === 'bookmarks') return 'https://x.com/i/bookmarks'
  if (!value) return ''
  if (source === 'search') return 'https://x.com/search?q=' + encodeURIComponent(value) + '&f=live'
  let account = value
  try {
    const url = new URL(value)
    if (xHost(url.hostname)) account = url.pathname.split('/')[1]
  } catch {}
  account = account.replace(/^@/, '')
  return /^[a-zA-Z0-9_]{1,15}$/.test(account) ? 'https://x.com/' + account + '/' + source : ''
}

export function sourceMode(input) {
  try {
    const { hostname, pathname } = new URL(input.trim())
    if (xHost(hostname)) {
      if (/^\/i\/(?:spaces|broadcasts)\//.test(pathname) || /\/video\/\d+/.test(pathname)) return 'video'
      return 'gallery'
    }
    if (
      /(^|\.)(?:pixiv\.net|pinterest\.\w+|tumblr\.com|instagram\.com|reddit\.com|twimg\.com)$/i.test(
        hostname,
      ) &&
      !/\/reels?\//.test(pathname)
    )
      return 'gallery'
    if (/\.(?:jpe?g|png|webp|gif|avif)$/i.test(pathname)) return 'gallery'
  } catch {}
  return 'video'
}

export function mediaLabel(options) {
  if (options.mode === 'gallery')
    return {
      all: '图文与视频',
      images: '仅图片',
      videos: '仅视频',
      text: '仅元数据',
    }[options.kind]
  if (options.type === 'audio') return options.audio.toUpperCase() + ' 音频'
  return [
    options.type === 'live' ? '直播' : '',
    options.container === 'auto' ? '原格式' : options.container.toUpperCase(),
    options.formatId ? '#' + options.formatId : options.height ? options.height + 'p' : '最佳画质',
  ]
    .filter(Boolean)
    .join(' ')
}
