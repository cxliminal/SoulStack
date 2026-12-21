import { createHash } from 'node:crypto'
import { z } from 'zod'
import { check } from '../db.mjs'
import {
  audioFormats,
  browsers,
  mediaDefaults,
  mediaTemplates,
  pathTokens,
  sourceUrl,
  sponsorLabels,
  xSources,
} from '../../shared/media-downloads.mjs'

const int = (max, min = 0) => z.int().min(min).max(max)
const bool = z.boolean()
const line = (max) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\x00-\x1f\x7f]*$/u)
const day = z.union([z.literal(''), z.iso.date()])
const spec = z.strictObject({
  mode: z.enum(['video', 'gallery']),
  source: z.enum(Object.keys(xSources)),
  input: line(8192),
  browser: z.enum(['', ...browsers]),
  proxy: line(512),
  direct: bool,
  folder: line(96),
  template: line(256),
  archive: bool,
  after: day,
  before: day,
  threads: int(32, 1),
  delay: z.number().min(0).max(600),
  retries: int(100),
  rate: int(1048576),
  type: z.enum(['video', 'audio', 'live']),
  container: z.enum(['auto', 'mp4', 'mkv', 'webm']),
  audio: z.enum(audioFormats),
  audioQuality: z.enum(['0', '128K', '192K', '256K', '320K']),
  height: int(16384),
  fps: int(480),
  codec: z.enum(['', 'h264', 'h265', 'av1', 'vp9']),
  formatId: line(100).regex(/^[a-zA-Z0-9._-]*$/),
  clipFrom: line(24),
  clipTo: line(24),
  precise: bool,
  playlist: bool,
  fromStart: bool,
  subs: z.enum(['none', 'srt', 'ass', 'vtt', 'original']),
  languages: line(180),
  autoSubs: bool,
  embedSubs: bool,
  thumbnail: bool,
  embedThumbnail: bool,
  embedMetadata: bool,
  info: bool,
  description: bool,
  sponsors: z.array(z.enum(Object.keys(sponsorLabels))).max(Object.keys(sponsorLabels).length),
  kind: z.enum(['all', 'images', 'videos', 'text']),
  minWidth: int(65535),
  minHeight: int(65535),
  filter: line(512),
  stopAfter: int(100000),
  limit: int(1000000),
  cursor: line(4096).regex(/^[\w+/%=.,:~-]*$/),
  videoEngine: z.enum(['ytdl', 'direct']),
  retweets: bool,
  quoted: bool,
  replies: z.enum(['all', 'self', 'none']),
  cards: bool,
  textPosts: bool,
  json: bool,
  txt: bool,
  pack: z.enum(['', 'zip', 'cbz']),
  wait: bool,
})

function duration(value) {
  if (!value) return 0
  check(/^\d{1,7}(?::[0-5]?\d){0,2}(?:\.\d{1,3})?$/.test(value), '时间请填秒数、分:秒或时:分:秒。')
  return value.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
}

function validateTemplate(value) {
  const parts = value.split('/')
  check(
    parts.length <= 6 &&
      parts.every(
        (p) => p && p.trim() === p && !p.startsWith('.') && p.length <= 100 && !/[\\:*?"<>|%$~]/.test(p),
      ),
    '命名模板应为相对路径，最多六层，不能包含隐藏目录或特殊字符。',
  )
  const rest = value.replace(/\{([a-z]+)\}/g, (match, token) => (pathTokens.includes(token) ? '' : match))
  check(!/[{}]/.test(rest), '命名模板中有无法识别的字段，请使用下方列出的字段。')
  check(
    value.endsWith('.{ext}') && value.indexOf('{ext}') === value.length - 5,
    '文件名必须以 .{ext} 结尾，扩展名由下载器确定。',
  )
  check(value.includes('{id}') || value.includes('{title}'), '请在命名模板中包含 {id} 或 {title}。')
}

export function parseMediaSpec(input, { allowLocal = false } = {}) {
  const result = spec.safeParse({ ...mediaDefaults, ...input })
  if (!result.success) {
    const field = result.error.issues[0]?.path?.[0]
    check(
      false,
      {
        after: '开始日期无效。',
        before: '截止日期无效。',
        input: '链接或搜索内容过长，或含有控制字符。',
        threads: '并发分片数为 1 到 32。',
        delay: '请求间隔为 0 到 600 秒。',
        retries: '重试次数为 0 到 100。',
        formatId: '格式编号无效，请重新解析。',
        cursor: '翻页游标格式无效。',
        filter: '筛选表达式最长 512 个字符。',
      }[field] || '下载设置无效，请检查参数范围并重试。',
    )
  }
  const o = result.data
  const gallery = o.mode === 'gallery'
  check(gallery || o.source === 'link', 'X 主页与搜索请在批量归档中使用。')
  const target = sourceUrl(o.source, o.input)
  let url
  try {
    url = new URL(target)
  } catch {}
  check(
    url &&
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !target.includes('\\'),
    o.source === 'link'
      ? '请输入完整的 HTTP 或 HTTPS 媒体链接，不包含登录凭据。'
      : '请输入有效的 X 用户名、主页链接或搜索词。',
  )
  if (!allowLocal) {
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    check(
      !/^(?:localhost|.*\.localhost|.*\.local|127\..*|0\..*|169\.254\..*|10\..*|192\.168\..*|172\.(?:1[6-9]|2\d|3[01])\..*|\[::1?\])$/.test(
        host,
      ),
      '请使用公开站点的媒体链接。',
    )
  }
  if (o.proxy) {
    let proxy
    try {
      proxy = new URL(o.proxy)
    } catch {}
    check(
      proxy &&
        ['http:', 'https:', 'socks5:', 'socks5h:', 'socks4:'].includes(proxy.protocol) &&
        proxy.hostname &&
        !proxy.username &&
        !proxy.password &&
        !proxy.search &&
        !proxy.hash &&
        (!proxy.pathname || proxy.pathname === '/'),
      '代理请填写不含账号密码的 HTTP、HTTPS 或 SOCKS 地址。',
    )
  }
  check(
    !o.folder ||
      o.folder
        .split('/')
        .every(
          (part) =>
            /^[\p{L}\p{N}_-][\p{L}\p{N} ._-]{0,59}$/u.test(part) &&
            !part.endsWith('.') &&
            part === part.trim(),
        ),
    '子目录仅支持文字、数字、空格、点、短横线、下划线和分隔符 /。',
  )
  check(!o.after || !o.before || o.after <= o.before, '截止日期不能早于开始日期。')
  o.template ||= mediaTemplates[o.mode]
  validateTemplate(o.template)
  if (gallery) {
    check(o.kind !== 'text' || o.json || o.txt, '仅导出元数据时，请至少选择 JSON 或 TXT。')
    check(!o.textPosts || o.json || o.txt, '归档纯文字帖需要选择 JSON 或 TXT。')
    check(!o.pack || o.kind !== 'text', '仅元数据模式无需打包，请取消 ZIP / CBZ。')
  } else {
    const start = duration(o.clipFrom)
    const end = duration(o.clipTo)
    check(!o.clipTo || end > start, '片段结束时间必须晚于开始时间。')
    check(
      o.subs === 'none' || /^(?:all|[\w-]+(?:\.\*)?)(?:,(?:[\w-]+(?:\.\*)?))*$/.test(o.languages),
      '字幕语言请用逗号分隔，可填写 zh.*,en.* 或 all。',
    )
    check(!o.embedSubs || (o.type !== 'audio' && o.subs !== 'none'), '内嵌字幕需要选择视频和字幕格式。')
    check(!o.formatId || !['.', '..', '-'].includes(o.formatId), '格式编号无效。')
    if (o.type === 'live') o.archive = false
    if (o.clipFrom || o.clipTo) {
      o.clipFrom = String(start)
      o.clipTo = end ? String(end) : ''
    }
  }
  return { ...o, url: url.href }
}

export function parseBatch(body, policy) {
  check(body && typeof body.input === 'string', '请先输入媒体链接。')
  const lines =
    body.source === 'bookmarks'
      ? ['']
      : body.input
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
  check(lines.length && lines.length <= 50, '每次可添加 1 到 50 个来源，每行一个。')
  const items = lines.map((input) => parseMediaSpec({ ...body, input }, policy))
  check(
    items.length === 1 || (!body.cursor && !body.formatId),
    '指定格式编号或翻页游标时，每次只能提交一个来源。',
  )
  return [...new Map(items.map((item) => [item.url, item])).values()]
}

// Identity is scoped to the output recipe. A new date range should reuse an archive,
// but a clipped or audio-only copy must not cause the full video to be skipped.
export function archiveKey(o) {
  const version =
    o.mode === 'gallery'
      ? [o.videoEngine, o.pack]
      : [
          o.type,
          o.type === 'audio' ? [o.audio, o.audioQuality] : [o.container, o.height, o.fps, o.codec],
          o.formatId,
          o.clipFrom,
          o.clipTo,
          o.precise,
          o.subs,
          o.languages,
          o.autoSubs,
          o.embedSubs,
          o.thumbnail,
          o.embedThumbnail,
          o.embedMetadata,
          o.info,
          o.description,
          o.sponsors,
        ]
  const recipe = JSON.stringify([o.mode, o.folder, o.template, version])
  return createHash('sha256').update(recipe).digest('hex').slice(0, 32)
}
