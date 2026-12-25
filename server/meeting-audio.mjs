import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join, basename } from 'node:path'
import busboy from 'busboy'
import { dropPreview, playbackFile } from './speech-media.mjs'
import { check } from './db.mjs'
import { AUDIO_LIMIT_BYTES } from '../shared/meetings.mjs'

const ALLOWED_EXT = new Set([
  '.webm',
  '.m4a',
  '.mp4',
  '.mp3',
  '.wav',
  '.ogg',
  '.oga',
  '.aac',
  '.caf',
  '.flac',
  '.mkv',
  '.mov',
  '.opus',
  '.aiff',
])
const MIME_BY_EXT = {
  '.webm': 'audio/webm',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.aac': 'audio/aac',
  '.caf': 'audio/x-caf',
  '.flac': 'audio/flac',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.opus': 'audio/ogg',
  '.aiff': 'audio/aiff',
}

export function audioDir() {
  return (
    process.env.SOULSTACK_MEETING_AUDIO_DIR ||
    join(process.env.SOUL_HOME || join(homedir(), '.local', 'share', 'soulstack'), 'meetings')
  )
}

export function audioPathFor(storageKey) {
  check(/^[0-9a-f-]{36}\.[a-z0-9]{2,6}$/i.test(storageKey), '音频存储标识无效。')
  return join(audioDir(), storageKey)
}

function safeExt(filename, mime) {
  const fromName = extname(basename(String(filename || ''))).toLowerCase()
  if (ALLOWED_EXT.has(fromName)) return fromName
  const m = String(mime || '').toLowerCase()
  if (m.includes('webm')) return '.webm'
  if (m.includes('mp4') || m.includes('m4a')) return '.m4a'
  if (m.includes('mpeg') || m.includes('mp3')) return '.mp3'
  if (m.includes('wav')) return '.wav'
  if (m.includes('ogg')) return '.ogg'
  if (m.includes('flac')) return '.flac'
  return '.webm'
}

/**
 * Stream a multipart uploaded meeting audio file directly to the controlled local directory
 * while computing SHA-256 and byte length — avoiding buffering large audio in RAM.
 */
export async function receiveMeetingAudio(req) {
  const maxReq = AUDIO_LIMIT_BYTES + 2 * 1024 * 1024
  check(!(Number(req.headers['content-length']) > maxReq), '单个音频文件最多 256 MB。', 413)
  await mkdir(audioDir(), { recursive: true, mode: 0o700 })

  let reader
  try {
    reader = busboy({
      headers: req.headers,
      defParamCharset: 'utf8',
      limits: { files: 1, fields: 4, fieldSize: 64 * 1024, fileSize: AUDIO_LIMIT_BYTES + 1 },
    })
  } catch {
    check(false, '音频上传请求格式无效。')
  }

  return new Promise((resolve, reject) => {
    let failed = false
    let durationSeconds = 0
    let fileResult = null
    let writing = null
    let tempKey = null
    let output = null

    async function fail(message = '音频上传未完成，请重试。', status = 400) {
      if (failed) return
      failed = true
      output?.destroy()
      req.unpipe(reader)
      req.resume()
      if (tempKey) {
        try {
          await rm(audioPathFor(tempKey), { force: true })
        } catch {}
      }
      reject(Object.assign(new Error(message), { status }))
    }

    reader.on('filesLimit', () => fail('一次只能上传一个音频文件。'))
    reader.on('field', (name, val) => {
      if (name === 'durationSeconds') {
        const n = Math.max(0, Math.round(Number(val) || 0))
        if (Number.isFinite(n)) durationSeconds = Math.min(86400, n)
      }
    })
    reader.on('file', (name, stream, info) => {
      if (failed || name !== 'audio') {
        stream.resume()
        return fail('请通过 audio 字段上传录音文件。')
      }
      const origName = basename(String(info?.filename || 'meeting.webm')).slice(0, 200) || 'meeting.webm'
      const ext = safeExt(origName, info?.mimeType)
      const mimeType =
        (info?.mimeType && /^audio\//i.test(info.mimeType) ? info.mimeType.split(';')[0] : null) ||
        MIME_BY_EXT[ext] ||
        'audio/webm'
      const id = randomUUID()
      const storageKey = id + ext
      tempKey = storageKey
      const dest = audioPathFor(storageKey)
      const out = createWriteStream(dest, { mode: 0o600, flags: 'wx' })
      output = out
      const hash = createHash('sha256')
      let sizeBytes = 0

      stream.on('limit', () => {
        out.destroy()
        fail('单个音频文件最多 256 MB。', 413)
      })
      stream.on('data', (chunk) => {
        sizeBytes += chunk.length
        hash.update(chunk)
      })
      stream.on('error', () => {
        out.destroy()
        fail()
      })
      out.on('error', () => fail('本机音频保存失败，请检查磁盘空间。', 500))

      writing = new Promise((resFinish) => {
        out.on('close', resFinish)
        out.on('finish', () => {
          fileResult = {
            id,
            storageKey,
            originalName: origName,
            mimeType,
            sizeBytes,
            sha256: hash.digest('hex'),
          }
          resFinish()
        })
      })
      stream.pipe(out)
    })

    reader.on('error', () => fail())
    reader.on('close', async () => {
      if (failed) return
      if (writing) await writing
      if (failed) return
      if (!fileResult || fileResult.sizeBytes === 0) return fail('录音文件为空，未保存。')
      resolve({ ...fileResult, durationSeconds })
    })
    req.on('error', () => fail())
    req.on('aborted', () => fail())
    req.pipe(reader)
  })
}

export async function removeAudioFile(storageKey) {
  try {
    await dropPreview(storageKey)
    await rm(audioPathFor(storageKey), { force: true })
  } catch {
    // Ignore missing file on purge
  }
}

export async function streamMeetingAudio(audioRow, req, res) {
  const preview = req.query.listen === '1' && req.query.download !== '1'
  const fullPath = preview ? playbackFile(audioRow.storageKey) : audioPathFor(audioRow.storageKey)
  let info
  try {
    info = await stat(fullPath)
  } catch {
    check(false, '本机音频文件不存在或已被移除。', 404)
  }
  const total = info.size
  const download = req.query.download === '1'
  const encodedName = encodeURIComponent(audioRow.originalName).replace(
    /['()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16),
  )
  res.set('Accept-Ranges', 'bytes')
  res.set('Content-Type', preview ? 'audio/mp4' : audioRow.mimeType || 'audio/webm')
  if (download) {
    res.set('Content-Disposition', `attachment; filename="meeting-audio"; filename*=UTF-8''${encodedName}`)
  }

  const range = req.headers.range
  let start = 0
  let end = total - 1
  if (range) {
    const m = range.trim().match(/^bytes=(\d*)-(\d*)$/i)
    if (!m || (!m[1] && !m[2])) {
      res.status(416).set('Content-Range', `bytes */${total}`).end()
      return
    }
    if (m[1]) {
      start = Number(m[1])
      if (m[2]) end = Math.min(end, Number(m[2]))
    } else {
      start = Math.max(0, total - Number(m[2]))
    }
    if (start >= total || start > end) {
      res.status(416).set('Content-Range', `bytes */${total}`).end()
      return
    }
    res.status(206)
    res.set('Content-Range', `bytes ${start}-${end}/${total}`)
  }
  res.set('Content-Length', String(end - start + 1))
  if (req.method === 'HEAD' || !total) return res.end()
  const stream = createReadStream(fullPath, { start, end })
  res.once('close', () => stream.destroy())
  stream.once('error', () => {
    if (res.headersSent) res.destroy()
    else {
      res.removeHeader('Content-Length')
      res.status(404).end()
    }
  })
  stream.pipe(res)
}
