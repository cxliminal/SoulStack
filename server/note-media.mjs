import { z } from 'zod'
import { check, one, tx } from './db.mjs'
import { runExtract } from './extract.mjs'

// Use extension AND signature. Unrecognized data (including PDF and SVG) is
// never served as an active document under the app's origin.
export function mediaType(path, bytes) {
  const head = bytes.toString('latin1', 0, 32)
  const ext = path.split('.').at(-1).toLowerCase()
  if (ext === 'mp3' && /^(?:ID3|\xff[\xe0-\xff])/.test(head)) return 'audio/mpeg'
  if (ext === 'wav' && /^RIFF[\s\S]{4}WAVE/.test(head)) return 'audio/wav'
  if (ext === 'flac' && head.startsWith('fLaC')) return 'audio/flac'
  if (/^(?:ogg|oga|opus)$/.test(ext) && head.startsWith('OggS')) return 'audio/ogg'
  if (ext === 'webm' && head.startsWith('\x1a\x45\xdf\xa3')) return 'video/webm'
  if (head.slice(4, 8) === 'ftyp') {
    if (ext === 'm4a') return 'audio/mp4'
    if (ext === 'mp4') return 'video/mp4'
    if (ext === 'mov') return 'video/quicktime'
  }
  return null
}

// WebKit probes the first two bytes and seeks by byte offset. Only pull
// the requested slice out of PostgreSQL, even for a 64 MB attachment.
export function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return start <= end && start < size ? { start, end } : null
}

const readOptions = z
  .object({ page: z.number().int().min(1).max(100000).default(1), ocr: z.boolean().default(false) })
  .strict()
let reading = 0
export function mountNoteMedia(app, pool) {
  app.get('/api/notes/assets/:id/duplicates', async (req, res) => {
    check(z.uuid().safeParse(req.params.id).success, '附件编号无效。')
    const result = await tx(
      pool,
      async (db) =>
        db.query(
          `SELECT other.id,other.path FROM note_assets source JOIN note_assets other
        ON other.size = source.size AND other.id <> source.id AND other.content = source.content
        WHERE source.id = $1 ORDER BY other.path LIMIT 101`,
          [req.params.id],
        ),
      false,
    )
    res.json({ items: result.rows.slice(0, 100), more: result.rows.length > 100 })
  })
  app.post('/api/notes/assets/:id/read', async (req, res) => {
    const input = readOptions.safeParse(req.body)
    check(input.success && z.uuid().safeParse(req.params.id).success, '附件编号或页码无效。')
    const { page, ocr } = input.data
    check(reading < 4, '正在读取其他附件，请稍后重试。', 429)
    reading++
    try {
      const item = await tx(
        pool,
        (db) => one(db, 'SELECT path,content FROM note_assets WHERE id=$1', [req.params.id]),
        false,
      )
      check(item, '附件不存在。', 404)
      const pdf = /\.pdf$/i.test(item.path)
      if (pdf) check(item.content.toString('ascii', 0, 5) === '%PDF-', '无法读取这份 PDF。')
      else
        check(
          /\.(?:png|apng|gif|webp|jpe?g|heic|avif|bmp|tiff?)$/i.test(item.path) && page === 1,
          '仅支持图片或 PDF。',
        )
      const mode = (ocr ? 'ocr' : 'preview') + (pdf ? ':' + page : '')
      try {
        const data = await runExtract(mode, item.content)
        res.json(JSON.parse(data.toString('utf8')))
      } catch (error) {
        if (error.code === 2) check(false, 'PDF 已加密或不允许复制文字。')
        if (error.code === 4) check(false, '图片尺寸过大，无法识别。')
        if (error.code === 5) check(false, '页码超出范围。')
        if (error.code === 6) check(false, '本机文字识别未能完成，请稍后重试。')
        check(false, '无法读取附件，请检查文件和 Mac 本机提取组件。')
      }
    } finally {
      reading--
    }
  })
}
