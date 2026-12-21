import { z } from 'zod'
import { one } from './db.mjs'
import { extract } from './extract.mjs'
import { needsPreviewConversion, previewMime } from '../shared/preview.mjs'
import { limits, validPath } from '../shared/attachments.mjs'

// Accept one inclusive byte range, including open-ended and suffix requests.
function range(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!match || !size || !(match[1] || match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return start <= end ? [start, end] : null
}

function matches(mime, bytes) {
  const head = bytes.toString('latin1')
  switch (mime) {
    case 'application/pdf':
      return head.startsWith('%PDF-')
    case 'image/png':
      return head.startsWith('\x89PNG\r\n\x1a\n')
    case 'image/jpeg':
      return head.startsWith('\xff\xd8\xff')
    case 'image/gif':
      return /^GIF8[79]a/.test(head)
    case 'image/webp':
      return head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP'
    case 'image/bmp':
      return head.startsWith('BM')
    case 'image/x-icon':
      return head.startsWith('\0\0\x01\0')
    case 'image/avif':
      return /^ftypavi[fs]/.test(head.slice(4))
    case 'image/heic':
    case 'image/heif':
      return /^ftyp(heic|heix|hevc|hevx|mif1|msf1)/.test(head.slice(4))
    case 'image/tiff':
      return head.startsWith('II*\0') || head.startsWith('MM\0*')
    case 'video/mp4':
    case 'video/quicktime':
    case 'audio/mp4':
      return /^(ftyp|moov|mdat|wide|free)/.test(head.slice(4))
    case 'video/webm':
    case 'audio/webm':
      return head.startsWith('\x1aE\xdf\xa3')
    case 'audio/flac':
      return head.startsWith('fLaC')
    case 'audio/ogg':
    case 'video/ogg':
      return head.startsWith('OggS')
    case 'audio/wav':
      return /^(RIFF|RF64)/.test(head) && head.slice(8, 12) === 'WAVE'
    case 'audio/mpeg':
    case 'audio/aac':
      return head.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224)
    default:
      return false
  }
}

async function slice(db, id, start, length) {
  const row = await one(
    db,
    'SELECT substring(content FROM $2 FOR $3) AS chunk FROM attachments WHERE id=$1',
    [id, start + 1, length],
  )
  return row?.chunk
}

async function stream(db, id, req, res, mime, size) {
  res.set('Accept-Ranges', 'bytes')
  const header = req.headers.range
  const part = header === undefined ? [0, size - 1] : range(header, size)
  if (!part)
    return res
      .status(416)
      .set('Content-Range', 'bytes */' + size)
      .end()
  const [start, end] = part
  if (header) res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`)
  res.set({ 'Content-Type': mime, 'Content-Length': String(end - start + 1) })
  if (req.method === 'HEAD') return res.end()
  // Bounded reads even for bytes=0- and full downloads. Stop when the player seeks away.
  const block = 1024 * 1024
  for (let offset = start; offset <= end && !res.destroyed; offset += block) {
    const length = Math.min(block, end - offset + 1)
    const chunk = await slice(db, id, offset, length)
    if (res.destroyed) return
    if (chunk?.length !== length) return res.destroy()
    await new Promise((resolve) => res.write(chunk, resolve))
  }
  res.end()
}

function prepare(res) {
  res.set({
    'Cache-Control': 'no-store',
    'Content-Disposition': 'inline',
    'Content-Security-Policy':
      "default-src 'none'; object-src 'self'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  })
  return (status, message) => res.status(status).type('text/plain').send(message)
}

async function converted(path, bytes, res, error, fallback) {
  const mime = previewMime(path)
  if (mime !== 'text/plain' && !matches(mime, bytes.subarray(0, 32))) return error(415, fallback)
  if (mime === 'text/plain' && bytes.toString('latin1', 0, 5) === '%PDF-') return error(415, fallback)
  const result = await extract({ path, bytes })
  if (mime === 'text/plain' && result.mode === 'text') {
    const note = result.note ? '\n\n【' + result.note + '】' : ''
    return res.type('text/plain').send(result.text + note)
  }
  if (mime !== 'text/plain' && result.mode === 'image') return res.type('image/jpeg').send(result.image)
  return error(415, (result.note || '') + fallback)
}

export async function previewDraft(file, res) {
  const error = prepare(res)
  const { path, size, bytes } = file ?? {}
  if (!validPath(path) || !Buffer.isBuffer(bytes) || size !== bytes.length)
    return error(400, '草稿附件无效，请重新选择文件。')
  if (size > limits.single) return error(413, '单个附件最多 64 MB。')
  if (!size) return error(415, '文件为空，没有可预览的内容。')
  if (!needsPreviewConversion(path)) return error(415, '此格式不支持本机转换预览。')
  return converted(path, bytes, res, error, '请在本机查看原件。')
}

export async function preview(db, id, req, res) {
  const error = prepare(res)
  if (!z.uuid().safeParse(id).success) return error(400, '附件编号无效。')
  const file = await one(
    db,
    'SELECT path,size,substring(content FROM 1 FOR 32) AS header FROM attachments WHERE id=$1',
    [id],
  )
  if (!file) return error(404, '附件不存在。')
  const { path, size, header } = file
  const mime = previewMime(path)
  if (!size) return error(415, '文件为空，没有可预览的内容。')
  const fallback = '暂时无法预览此文件，请下载原件后查看。'
  if (!mime) return error(415, fallback)
  if (needsPreviewConversion(path)) {
    const length =
      mime === 'text/plain' && !/\.(docx|xlsx|pptx)$/i.test(path) ? Math.min(size, 128 * 1024) : size
    return converted(path, await slice(db, id, 0, length), res, error, '请下载原件后查看。')
  }
  if (!matches(mime, header)) return error(415, fallback)
  return stream(db, id, req, res, mime, size)
}
