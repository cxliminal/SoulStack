import { crc32 } from 'node:zlib'
import { Zip, ZipPassThrough } from 'fflate'
import yauzl from 'yauzl'
import { z } from 'zod'
import { limits } from '../shared/attachments.mjs'
import {
  linkCandidates,
  noteIndex,
  noteKey,
  notePath,
  titleOf,
  validVaultPath,
} from '../shared/note-links.mjs'
import { parseNote } from '../shared/note-document.mjs'
import { byteRange, mediaType } from './note-media.mjs'
import { check, one } from './db.mjs'
import { insertNote, noteLimit } from './notes.mjs'

const assetPattern =
  /\.(?:png|apng|gif|webp|jpe?g|heic|avif|bmp|tiff?|svg|pdf|wav|mp3|mp4|m4a|ogg|oga|opus|flac|mov|webm|docx?|pptx?|xlsx?|csv|txt|canvas|excalidraw)$/i
const pagePattern = /\.(?:md|markdown)$/i
const tooBig = '每次最多导入 5,000 个文件，解压后合计最多 128 MB。请分批导入。'
const invalidZip = 'ZIP 文件已损坏或包含不安全的路径，请检查压缩包。'
const folderPattern = /(?:^|\/)(?:\.|__MACOSX(?:\/|$))/
const allowed = (name) =>
  validVaultPath(name) && !folderPattern.test(name) && (assetPattern.test(name) || pagePattern.test(name))

export async function prepareImport(files) {
  const ready = [],
    issues = []
  let count = 0,
    total = 0,
    skipped = 0
  function skip(path, reason) {
    skipped++
    if (issues.length < 40) issues.push({ path: path.slice(0, 640), reason })
  }
  async function add(name, size, load) {
    const path = name.normalize('NFC')
    check(++count <= 5000, tooBig, 413)
    if (!allowed(path)) return skip(path, '隐藏文件、路径无效或格式不支持')
    const page = pagePattern.test(path)
    const key = page ? notePath(path.replace(pagePattern, '')) : path
    if (!key || (page && key !== path.replace(pagePattern, ''))) return skip(path, '文件名不符合笔记规则')
    if (size > (page ? noteLimit : limits.single))
      return skip(path, page ? '单篇超过 1 MB' : '单个附件超过 64 MB')
    total += size
    check(total <= limits.total, tooBig, 413)
    const bytes = await load()
    if (!page) {
      ready.push({ path: key, bytes })
      return
    }
    try {
      const markdown = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (markdown.includes('\0')) throw new Error()
      ready.push({ path: key, markdown })
    } catch {
      skip(path, '请将文本转成 UTF-8 编码')
    }
  }
  for (const file of files) {
    if (!/\.zip$/i.test(file.path) || folderPattern.test(file.path)) {
      await add(file.path, file.size, () => file.bytes)
      continue
    }
    let archive
    try {
      archive = await yauzl.fromBufferPromise(file.bytes, { strictFileNames: true, validateEntrySizes: true })
      check(archive.entryCount <= 12000, tooBig, 413)
      for await (const entry of archive.eachEntry()) {
        if (entry.fileName.endsWith('/')) continue
        if (((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000 || entry.isEncrypted()) {
          skip(entry.fileName, '链接文件或加密文件')
          continue
        }
        await add(entry.fileName, entry.uncompressedSize, async () => {
          const stream = await archive.openReadStreamPromise(entry)
          const chunks = []
          let read = 0
          for await (const data of stream) {
            read += data.length
            check(read <= entry.uncompressedSize, invalidZip)
            chunks.push(data)
          }
          const bytes = Buffer.concat(chunks)
          check(read === entry.uncompressedSize && crc32(bytes) === entry.crc32, invalidZip)
          return bytes
        })
      }
    } catch (e) {
      if (e.status) throw e
      check(false, invalidZip)
    } finally {
      archive?.close()
    }
  }
  return {
    ready,
    issues,
    skip,
    get skipped() {
      return skipped
    },
  }
}

async function usedPaths(db) {
  const { rows } = await db.query(
    'SELECT "pathKey" FROM note_pages WHERE "deletedAt" IS NULL UNION ALL SELECT "pathKey" FROM note_assets',
  )
  return new Set(rows.map((r) => r.pathKey))
}
function addAsset(db, path, bytes) {
  return one(
    db,
    'INSERT INTO note_assets(path,"pathKey",content) VALUES($1,$2,$3) RETURNING id,path,true AS asset,size,"createdAt"',
    [path, noteKey(path), bytes],
  )
}
// Resolve links only after every path in the batch is known. This dry
// run has no writes and the actual import rechecks conflicts independently.
export async function previewImport(db, batch) {
  const { rows } = await db.query(
    'SELECT path FROM note_assets UNION ALL SELECT path FROM note_pages WHERE "deletedAt" IS NULL',
  )
  const keys = new Set(rows.map(({ path }) => noteKey(path)))
  const notes = []
  let attachments = 0,
    duplicates = 0,
    missing = 0
  const missingFiles = []
  for (const { path, markdown, bytes } of batch.ready) {
    const key = noteKey(path)
    if (keys.has(key)) {
      batch.skip(path, '同名项目已存在，未覆盖')
      duplicates++
      continue
    }
    if (bytes) attachments++
    else {
      const parsed = parseNote(markdown)
      if (parsed.links.length > 8000 || parsed.tags.length > 1000) {
        batch.skip(path, '本篇标签或链接过多，请拆分后再保存。')
        continue
      }
      notes.push({
        path,
        links: parsed.links.filter(
          (link) =>
            assetPattern.test(link.target) ||
            (link.embed && /\.[a-z0-9]{2,10}$/i.test(link.target) && !pagePattern.test(link.target)),
        ),
      })
    }
    keys.add(key)
    rows.push({ path })
  }
  const index = noteIndex(rows)
  for (const { path, links } of notes) {
    const seen = new Set()
    for (const { target, syntax, line } of links) {
      const name = syntax + ' ' + target
      if (seen.has(name)) continue
      seen.add(name)
      const matches = linkCandidates(index, path, target, syntax)
      if (matches.length === 1) continue
      if (missing++ < 40)
        missingFiles.push({
          path,
          line,
          target: target.slice(0, 640),
          reason: matches.length ? '有多个同名附件' : '找不到附件',
        })
    }
  }
  return {
    imported: notes.length,
    attachments,
    duplicates,
    missing,
    missingFiles,
    issues: batch.issues,
    skipped: batch.skipped,
  }
}

export async function importNotes(db, batch) {
  const keys = await usedPaths(db)
  const importedIds = []
  let attachments = 0
  for (const { path, markdown, bytes } of batch.ready) {
    const key = noteKey(path)
    if (keys.has(key)) {
      batch.skip(path, '同名项目已存在，未覆盖')
      continue
    }
    if (bytes) {
      await addAsset(db, path, bytes)
      attachments++
    } else {
      try {
        const note = await insertNote(db, { path, markdown, agentAllowed: false })
        importedIds.push(note.id)
      } catch (error) {
        if (error.status !== 400) throw error
        batch.skip(path, error.message)
        continue
      }
    }
    keys.add(key)
  }
  return {
    imported: importedIds.length,
    importedIds,
    attachments,
    firstId: importedIds[0] ?? null,
    skipped: batch.skipped,
    issues: batch.issues,
  }
}
export async function attachToLibrary(db, files) {
  const keys = await usedPaths(db),
    assets = []
  for (const file of files) {
    const name = titleOf(file.path)
      .normalize('NFC')
      .replace(/[#\[\]^|\\:*?"<>]/g, '-')
      .replace(/^[.\s]+/, '')
      .trim()
    check(allowed(name) && assetPattern.test(name), '请选择图片、音视频、PDF、文本或 Office 文件。')
    const pos = name.lastIndexOf('.'),
      base = '附件/' + name.slice(0, pos),
      ext = name.slice(pos)
    let path = base + ext,
      sequence = 1
    while (keys.has(noteKey(path))) path = base + ' ' + ++sequence + ext
    check(validVaultPath(path), '附件名过长，请缩短名称。')
    keys.add(noteKey(path))
    assets.push(await addAsset(db, path, file.bytes))
  }
  return { assets }
}

function raster(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'image/gif'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp'
  return null
}
export function sendMarkdown(res, note) {
  res
    .attachment(titleOf(note.path) + '.md')
    .set('Content-Type', 'text/markdown; charset=utf-8')
    .send(Buffer.from(note.markdown))
}
export async function sendAsset(db, id, res, download) {
  check(z.uuid().safeParse(id).success, '附件编号无效。')
  const row = await one(db, 'SELECT path,size,substr(content,1,32) AS head FROM note_assets WHERE id=$1', [
    id,
  ])
  check(row, '附件不存在。', 404)
  const type = !download && (raster(row.head) || mediaType(row.path, row.head))
  res.set({
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Accept-Ranges': 'bytes',
  })
  if (!type) res.attachment(titleOf(row.path))
  res.set('Content-Type', type || 'application/octet-stream')
  let start = 0,
    end = row.size - 1
  const range = res.req.headers.range
  if (range && res.req.method === 'GET') {
    const requested = byteRange(range, row.size)
    if (!requested)
      return res
        .status(416)
        .set('Content-Range', 'bytes */' + row.size)
        .end()
    start = requested.start
    end = requested.end
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${row.size}`)
  }
  const length = end - start + 1
  res.set('Content-Length', String(length))
  if (res.req.method === 'HEAD') return res.end()
  const { content } = await one(db, 'SELECT substr(content,$2,$3) AS content FROM note_assets WHERE id=$1', [
    id,
    start + 1,
    length,
  ])
  res.end(content)
}

// A single read-only snapshot keeps links consistent while other windows keep
// editing. Stream one file at a time, without materializing the entire vault.
export async function exportNotes(db, res) {
  const { rows } =
    await db.query(`SELECT id,path||'.md' AS path,false AS asset,octet_length(markdown) AS size FROM note_pages WHERE "deletedAt" IS NULL
 UNION ALL SELECT id,path,true,size FROM note_assets ORDER BY path`)
  const { folders } = await one(db, 'SELECT folders FROM note_library WHERE singleton')
  const files = [...folders.map((f) => ({ path: f + '/', size: 0 })), ...rows]
  check(
    files.length < 65535 &&
      files.reduce((n, f) => n + f.size + 2 * Buffer.byteLength(f.path) + 128, 0) < 0xfff00000,
    '笔记库超过 ZIP 格式容量，请使用系统完整备份。',
    413,
  )
  res.attachment('SoulStack-notes.zip').type('application/zip')
  let pending = false
  const zip = new Zip((err, chunk) => {
    if (err) throw err
    if (!res.write(chunk)) pending = true
  })
  try {
    for (const item of files) {
      if (res.destroyed) return
      const bytes = !item.id
        ? Buffer.alloc(0)
        : item.asset
          ? (await one(db, 'SELECT content FROM note_assets WHERE id=$1', [item.id])).content
          : Buffer.from((await one(db, 'SELECT markdown FROM note_pages WHERE id=$1', [item.id])).markdown)
      const file = new ZipPassThrough(item.path)
      zip.add(file)
      file.push(bytes, true)
      if (pending && res.writableNeedDrain && !res.destroyed) {
        await new Promise((resolve) => {
          const ready = () => {
            res.off('drain', ready)
            res.off('close', ready)
            resolve()
          }
          res.once('drain', ready)
          res.once('close', ready)
        })
      }
      pending = false
    }
    zip.end()
    res.end()
  } catch (e) {
    zip.terminate()
    if (res.headersSent) return res.destroy()
    throw e
  }
}
