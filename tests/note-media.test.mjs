import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { zipSync, strToU8 } from 'fflate'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { byteRange, mediaType } from '../server/note-media.mjs'

test('音视频预览校验签名并正确处理拖动进度时的字节范围', () => {
  assert.equal(mediaType('伪装.mp3', Buffer.from('<script>')), null)
  assert.equal(mediaType('测试.svg', Buffer.from('ID3')), null)
  assert.equal(mediaType('测试.mp3', Buffer.from('ID3')), 'audio/mpeg')
  assert.deepEqual(byteRange('bytes=0-1', 100), { start: 0, end: 1 })
  assert.deepEqual(byteRange('bytes=-3', 100), { start: 97, end: 99 })
  assert.deepEqual(byteRange('bytes=70-', 100), { start: 70, end: 99 })
  for (const invalid of ['bytes=-', 'bytes=33-9', 'bytes=100-', 'bytes=-0', 'bytes=0-1,3-5'])
    assert.equal(byteRange(invalid, 100), null)
})

test('预检无写入，识别跨目录引用、同名与未支持文件。重复附件不误判相同大小，媒体可以分段请求', async (t) => {
  const { pool, close } = await fixture()
  const app = appFor(pool)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await app.locals.closeAgents?.()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
    await close()
  })
  const url = 'http://127.0.0.1:' + server.address().port + '/api/notes'
  const upload = async (route, files) => {
    const form = new FormData()
    form.append('payload', JSON.stringify({ paths: Object.keys(files) }))
    for (const [name, bytes] of Object.entries(files)) form.append('files', new Blob([bytes]), name)
    const r = await fetch(url + route, { method: 'POST', headers: { 'X-Soul-Stack': 'local' }, body: form })
    assert.equal(r.status, 200)
    return r.json()
  }
  const music = 'ID3--hello!!'
  const { assets } = await upload('/assets', {
    '甲.mp3': music,
    '乙.mp3': music,
    '丙.mp3': music.replace('h', 'H'),
  })
  const src = url + '/assets/' + assets[0].id
  const duplicates = await (await fetch(src + '/duplicates')).json()
  assert.deepEqual(
    duplicates.items.map((a) => a.path),
    ['附件/乙.mp3'],
  )
  const chunk = await fetch(src, { headers: { Range: 'bytes=0-1' } })
  assert.equal(chunk.status, 206)
  assert.equal(chunk.headers.get('content-type'), 'audio/mpeg')
  assert.equal(chunk.headers.get('content-range'), 'bytes 0-1/12')
  assert.equal(await chunk.text(), 'ID')
  assert.equal((await fetch(src, { headers: { Range: 'bytes=55-' } })).status, 416)
  const zip = zipSync({
    '学习/记录.md': strToU8('![[甲.mp3]]\n![表](../配图.png)\n![[无图.png]]\n![[无图.png]]\n[[新笔记]]'),
    '附件/甲.mp3': strToU8(music),
    '配图.png': strToU8('foo'),
    '脚本.js': strToU8('bar'),
  })
  const preview = await upload('/import?preview=1', { '记录.zip': zip })
  assert.deepEqual(
    [preview.imported, preview.attachments, preview.duplicates, preview.skipped, preview.missing],
    [1, 1, 1, 2, 1],
  )
  assert.equal(preview.missingFiles[0].target, '无图.png')
  assert.equal(preview.missingFiles[0].line, 3)
  const snapshot = await (await fetch(url)).json()
  assert.equal(snapshot.pages.length, 0)
  assert.equal(snapshot.assets.length, 3)
})
