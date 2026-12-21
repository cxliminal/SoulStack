import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import express from 'express'
import { fixture } from './fixture.mjs'
import { existsSync } from 'node:fs'
import { preview, previewDraft } from '../server/preview.mjs'
import { previewKind, needsPreviewConversion } from '../shared/preview.mjs'

// A tiny synthetic ZIP containing just word/document.xml.
const doc = Buffer.from(
  'UEsDBBQAAAAAAIeIkV2CCgIuIgAAACIAAAARAAAAd29yZC9kb2N1bWVudC54bWw8dzpwPjx3OnQ+5pyI5rm+57q46Ii5PC93OnQ+PC93OnA+UEsBAhQDFAAAAAAAh4iRXYIKAi4iAAAAIgAAABEAAAAAAAAAAAAAAIABAAAAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAABAAEAPwAAAFEAAAAAAA==',
  'base64',
)

async function setup(t) {
  const { pool, close } = await fixture()
  const queries = []
  const db = {
    query(sql, params) {
      queries.push({ sql, params })
      return pool.query(sql, params)
    },
  }
  const app = express()
  app.get('/api/attachments/:id/preview', (req, res) => preview(db, req.params.id, req, res))
  const server = app.listen(0, '127.0.0.1')
  t.after(async () => {
    try {
      await server[Symbol.asyncDispose]()
    } finally {
      await close()
    }
  })
  await once(server, 'listening')
  const url = (id) => 'http://127.0.0.1:' + server.address().port + '/api/attachments/' + id + '/preview'
  const save = async (path, data) => {
    const { rows } = await pool.query('INSERT INTO attachments(path,content) VALUES ($1,$2) RETURNING id', [
      path,
      Buffer.from(data),
    ])
    return url(rows[0].id)
  }
  return { save, url, queries }
}

test('预览格式映射将脚本与活动文档当作源文本', () => {
  for (const [path, kind] of Object.entries({
    '视频/片段.MP4': 'video',
    '录音.mp3': 'audio',
    '图.png': 'image',
    '资料.PDF': 'pdf',
    '图.svg': 'text',
    '说明.html': 'text',
    'a.js': 'text',
    '附件.docx': 'text',
    '演示.pptx': 'text',
    '预算.xlsx': 'text',
    '资料.zip': null,
    '无关.constructor': null,
  }))
    assert.equal(previewKind(path), kind)
})

test('MP4 范围请求包含闭区间、末段、越界与 HEAD，PG 仅读请求片段', async (t) => {
  const { save, queries } = await setup(t)
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 53)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251
  bytes.write('\0\0\0\x18ftypisom')
  const url = await save('演示.MP4', bytes)
  const head = await fetch(url, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('Content-Length'), String(bytes.length))
  assert.equal(head.headers.get('Accept-Ranges'), 'bytes')
  assert.equal(await head.text(), '')
  assert.equal(queries.length, 1)
  for (const [range, start, end] of [
    ['bytes=42-77', 42, 77],
    ['bytes=-7', bytes.length - 7, bytes.length - 1],
    ['bytes=2097152-', 2097152, bytes.length - 1],
    ['bytes=2097152-99999999', 2097152, bytes.length - 1],
  ]) {
    const response = await fetch(url, { headers: { Range: range } })
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('Content-Type'), 'video/mp4')
    assert.equal(response.headers.get('Content-Range'), `bytes ${start}-${end}/${bytes.length}`)
    assert.equal(response.headers.get('Content-Length'), String(end - start + 1))
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1))
    assert.deepEqual(queries.at(-1).params.slice(1), [start + 1, end - start + 1])
  }
  for (const range of [
    'bytes=-0',
    'bytes=10-2',
    'bytes=0-1,5-8',
    'bytes=',
    'items=3-4',
    'bytes=' + bytes.length + '-',
  ]) {
    const response = await fetch(url, { headers: { Range: range } })
    assert.equal(response.status, 416)
    assert.equal(response.headers.get('Content-Range'), 'bytes */' + bytes.length)
    assert.equal(await response.text(), '')
  }
  queries.length = 0
  const full = await fetch(url)
  assert.equal(full.status, 200)
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes)
  assert.deepEqual(
    queries.slice(1).map((q) => q.params[2]),
    [1048576, 1048576, 53],
  )
})

test('音频、图片和 PDF 内联，HTML、SVG、Office 与代码输出纯文本', async (t) => {
  const { save } = await setup(t)
  for (const [path, data, mime] of [
    ['录音.wav', 'RIFF0000WAVE', 'audio/wav'],
    ['星图.png', Buffer.from('89504e470d0a1a0a', 'hex'), 'image/png'],
    ['资料.pdf', '%PDF-1.7\n%%EOF', 'application/pdf'],
  ]) {
    const res = await fetch(await save(path, data))
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('Content-Disposition'), 'inline')
    assert.equal(res.headers.get('Content-Type'), mime)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), Buffer.from(data))
  }
  const source = '<script>alert("仅显示源码")</script>'
  for (const path of ['片段.html', '内容.svg', '数据.js']) {
    const res = await fetch(await save(path, source))
    assert.equal(res.status, 200)
    assert.match(res.headers.get('Content-Type'), /^text\/plain; charset=utf-8/)
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.match(res.headers.get('Content-Security-Policy'), /default-src 'none'/)
    assert.equal(res.headers.get('Cross-Origin-Resource-Policy'), 'same-origin')
    assert.equal(await res.text(), source)
  }
  assert.equal((await (await fetch(await save('演示.docx', doc))).text()).trim(), '月湾纸船')
  const long = await fetch(await save('文稿.md', '甲'.repeat(200000)))
  assert.match(await long.text(), /32,000/)
})

test('不支持、伪装、损坏、空附件和错误编号均不会执行内容', async (t) => {
  const { url, save } = await setup(t)
  for (const [path, data] of [
    ['附件.rar', 'binary'],
    ['假图片.png', '<svg>'],
    ['错误.pdf', 'hello'],
    ['空白.txt', ''],
    ['损坏.docx', 'xxx'],
  ]) {
    const res = await fetch(await save(path, data))
    assert.equal(res.status, 415)
    assert.match(await res.text(), /下载|空/)
  }
  assert.equal((await fetch(url(randomUUID()))).status, 404)
  assert.equal((await fetch(url('not-an-id'))).status, 400)
})

test('草稿只做本机解码，安全返回纯文本或 JPEG，不需要数据库', async (t) => {
  const app = express()
  app.post('/', express.raw({ type: 'application/octet-stream' }), (req, res) =>
    previewDraft({ path: req.query.path, bytes: req.body, size: req.body.length }, res),
  )
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server[Symbol.asyncDispose]())
  await once(server, 'listening')
  const draft = (path, body) =>
    fetch('http://127.0.0.1:' + server.address().port + '/?path=' + encodeURIComponent(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body,
    })
  for (const path of [
    '稿件.txt',
    '源码.ts',
    '文档.docx',
    '表格.xlsx',
    '简报.pptx',
    'a.heic',
    'b.heif',
    'c.tiff',
    'd.tif',
  ])
    assert.equal(needsPreviewConversion(path), true)
  const source = '<script>alert("只展示源码")</script>'
  const html = await draft('草稿/测试.html', source)
  assert.equal(html.status, 200)
  assert.equal(html.headers.get('Cache-Control'), 'no-store')
  assert.equal(html.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.match(html.headers.get('Content-Type'), /^text\/plain/)
  assert.equal(await html.text(), source)
  assert.equal((await (await draft('演示.docx', doc)).text()).trim(), '月湾纸船')
  if (process.platform === 'darwin' && existsSync(new URL('../native/build/Extract', import.meta.url))) {
    // A single grayscale pixel in uncompressed TIFF.
    const image = await draft(
      '草稿/示意图.TIFF',
      Buffer.from(
        'SUkqAAgAAAAJAAABBAABAAAAAQAAAAEBBAABAAAAAQAAAAIBAwABAAAACAAAAAMBAwABAAAAAQAAAAYBAwABAAAAAQAAABEBBAABAAAAegAAABUBAwABAAAAAQAAABYBBAABAAAAAQAAABcBBAABAAAAAQAAAAAAAAAA',
        'base64',
      ),
    )
    assert.equal(image.headers.get('Content-Type'), 'image/jpeg')
    assert.equal(Buffer.from(await image.arrayBuffer()).readUInt16BE(0), 0xffd8)
  }
  for (const path of ['a.mp4', 'b.mp3', 'c.pdf', 'd.png', 'e.rar']) {
    assert.equal(needsPreviewConversion(path), false)
    assert.equal((await draft(path, source)).status, 415)
  }
  assert.equal((await draft('a.heic', source)).status, 415)
  assert.equal((await draft('../x.txt', source)).status, 400)
})
