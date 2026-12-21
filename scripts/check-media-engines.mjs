// Real local downloads using generated media. No workspace DB, site login, or external URL needed.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import express from 'express'
import { unzipSync } from 'fflate'
import { runMediaProcess } from '../server/media/process.mjs'
import { archiveKey, parseMediaSpec } from '../server/media/spec.mjs'
import { childEnv, inspectTools, mediaTools } from '../server/media/tools.mjs'

const tools = await mediaTools()
assert.ok((await inspectTools(true)).ready, '请先运行 npm run media:setup 并安装 FFmpeg 和 FFprobe。')
const temp = await mkdtemp(join(tmpdir(), 'soulstack-engine-'))
const root = join(temp, 'media')
const pub = join(temp, 'public')
const archiveId = randomUUID()
const exec = promisify(execFile)
const ff = (...args) =>
  exec(join(tools.ffmpegDir, 'ffmpeg'), ['-hide_banner', '-loglevel', 'error', ...args], {
    cwd: pub,
    timeout: 30000,
  })
const inspect = async (file) =>
  JSON.parse(
    (
      await exec(join(tools.ffmpegDir, 'ffprobe'), [
        '-v',
        'error',
        '-show_format',
        '-show_streams',
        '-show_chapters',
        '-of',
        'json',
        join(root, file),
      ])
    ).stdout,
  )
process.env.SOUL_HOME = join(temp, 'home')
process.env.SOULSTACK_MEDIA_DIR = root
process.env.SOULSTACK_MEDIA_PYTHON = tools.python
process.env.SOULSTACK_FFMPEG_DIR = tools.ffmpegDir

let server, base, liveStarted, startedAt
const requested = []
async function fixtures() {
  await mkdir(pub)
  await mkdir(root)
  await mkdir(join(temp, 'index'))
  await ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=duration=4:size=480x270:rate=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=550:duration=4',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-g',
    '30',
    '-c:a',
    'aac',
    'clip.mp4',
  )
  await ff('-i', 'clip.mp4', '-frames:v', '1', 'sample.jpg')
  await ff('-stream_loop', '3', '-i', 'clip.mp4', '-c', 'copy', 'long.mp4')
  for (const [map, stem] of [
    ['0:v', 'video'],
    ['0:a', 'audio'],
    ['0', 'full'],
  ]) {
    await ff(
      '-i',
      'clip.mp4',
      '-map',
      map,
      '-c',
      'copy',
      '-hls_time',
      '1',
      '-hls_playlist_type',
      'vod',
      stem + '.m3u8',
    )
  }
  await writeFile(
    join(pub, 'captions.vtt'),
    'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello from SoulStack\n',
  )
  await writeFile(
    join(pub, 'master.m3u8'),
    [
      '#EXTM3U',
      '#EXT-X-VERSION:4',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",LANGUAGE="en",NAME="English",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=1050000,RESOLUTION=480x270,FRAME-RATE=30,CODECS="avc1.4d401e,mp4a.40.2",AUDIO="audio"',
      'video.m3u8',
      '',
    ].join('\n'),
  )
  const app = express()
  app.use((req, res, next) => {
    requested.push(req.originalUrl)
    next()
  })
  app.get('/sample', (req, res) => res.sendFile(join(pub, 'sample.jpg')))
  app.get(['/second.mp4', '/other/clip.mp4'], (req, res) => res.sendFile(join(pub, 'clip.mp4')))
  app.get('/live.m3u8', (req, res) => {
    if (!startedAt) startedAt = Date.now()
    const current = Math.floor((Date.now() - startedAt) / 1000)
    res
      .type('application/vnd.apple.mpegurl')
      .send(
        [
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          '#EXT-X-TARGETDURATION:1',
          '#EXT-X-MEDIA-SEQUENCE:' + current,
          ...Array.from({ length: 3 }, (_, i) => '#EXTINF:1.000,\nfull' + ((i + current) % 4) + '.ts'),
          '',
        ].join('\n'),
      )
    if (liveStarted && current >= 1) liveStarted()
  })
  app.use(express.static(pub))
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port
}
function parse(input) {
  return parseMediaSpec(
    { input: base + '/clip.mp4', direct: true, delay: 0, retries: 0, ...input },
    { allowLocal: true },
  )
}
function capture(events) {
  const paths = (kind) => events.filter((e) => e.event === 'file' && e.kind === kind).map((e) => e.path)
  return {
    events,
    media: paths('media'),
    sidecars: paths('sidecar'),
    bundles: paths('bundle'),
    skips: events.filter((e) => e.event === 'skip').length,
  }
}
async function real(input, operation = 'download') {
  const events = []
  const options = parse(input)
  const result = await runMediaProcess({
    options,
    operation,
    archiveId,
    allowLocal: true,
    onEvent: (e) => events.push(e),
  })
  return operation === 'download' ? capture(events) : result
}
async function twitter(input) {
  const options = parse({ input: 'https://x.com/example/status/12345', ...input })
  const directory = join(root, options.folder)
  await mkdir(directory, { recursive: true })
  const args = {
    options,
    operation: 'download',
    allowLocal: true,
    root,
    directory,
    archive: join(temp, 'index', archiveKey(options)),
    node: process.execPath,
    ffmpeg: tools.ffmpegDir,
    fixture_url: base,
  }
  const file = fileURLToPath(new URL('../tests/media-fixture.py', import.meta.url))
  const proc = spawn(tools.python, ['-I', '-B', '-u', file], {
    env: childEnv(tools, temp),
    cwd: temp,
    detached: true,
  })
  let stdout = '',
    stderr = ''
  proc.stdout.setEncoding('utf8').on('data', (s) => (stdout += s))
  proc.stderr.setEncoding('utf8').on('data', (s) => (stderr += s))
  const stop = (signal) => {
    try {
      process.kill(-proc.pid, signal)
    } catch {}
  }
  const timer = setTimeout(() => stop('SIGKILL'), 30000)
  if (options.type === 'live')
    liveStarted = () => {
      liveStarted = null
      stop('SIGINT')
    }
  proc.stdin.end(JSON.stringify(args))
  const [code] = await once(proc, 'close')
  clearTimeout(timer)
  assert.equal(code, 0, stdout + '\n' + stderr)
  return capture(
    stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((s) => JSON.parse(s)),
  )
}
async function video() {
  const directInfo = await real({ input: base + '/long.mp4' }, 'probe')
  assert.ok(directInfo.duration > 15, JSON.stringify(directInfo))
  assert.equal(directInfo.formats[0].width, 480)
  assert.equal(directInfo.formats[0].vcodec, 'h264')
  const directFile = await real({ input: base + '/long.mp4', codec: 'h264', height: 480, fps: 60 })
  assert.equal(directFile.media.length, 1)
  const hls = { input: base + '/master.m3u8' }
  const probe = await real(hls, 'probe')
  const selected = probe.formats.find((f) => f.height === 270 && f.fps === 30 && f.vcodec?.startsWith('avc'))
  assert.ok(selected, JSON.stringify(probe))
  for (const config of [{ formatId: selected.format_id }, { height: 1080, fps: 60, codec: 'h264' }]) {
    const item = await real({ ...hls, ...config })
    assert.equal(item.media.length, 1, JSON.stringify(item))
    const info = await inspect(item.media[0])
    assert.ok(info.streams.some((s) => s.codec_type === 'video' && s.height === 270))
    assert.ok(info.streams.some((s) => s.codec_type === 'audio'))
  }
  const skipped = await real({ ...hls, formatId: selected.format_id })
  assert.equal(skipped.skips, 1, JSON.stringify(skipped))
  console.log('通过 HLS 分离流、精确选轨、编码筛选、音画合并与增量归档')
  const original = await real({})
  const bytes = await readFile(join(root, original.media[0]))
  const sameName = await real({ input: base + '/other/clip.mp4' })
  assert.equal(sameName.media.length, 1, JSON.stringify(sameName))
  assert.notEqual(sameName.media[0], original.media[0])
  assert.equal((await real({})).skips, 1)
  for (const type of ['mp3', 'm4a', 'flac', 'wav']) {
    const result = await real({ type: 'audio', audio: type })
    assert.equal(extname(result.media[0]), '.' + type)
    assert.deepEqual(
      (await inspect(result.media[0])).streams.map((s) => s.codec_type),
      ['audio'],
    )
  }
  assert.ok(bytes.equals(await readFile(join(root, original.media[0]))))
  const clip = await real({ clipFrom: '00:01', clipTo: '3', precise: true })
  assert.ok(Math.abs((await inspect(clip.media[0])).format.duration - 2) < 0.15)
  const webm = await real({ container: 'webm' })
  assert.equal(extname(webm.media[0]), '.webm')
  assert.ok((await inspect(webm.media[0])).streams.some((s) => ['vp8', 'vp9', 'av1'].includes(s.codec_name)))
  console.log('通过 4 种音频导出、原视频保护及精确裁剪')
}
async function gallery() {
  await assert.rejects(
    real({ input: base + '/sample.jpg', mode: 'gallery', filter: 'danger()' }, 'validate'),
    /不能运行代码/,
  )
  const options = {
    input: base + '/sample.jpg',
    mode: 'gallery',
    pack: 'cbz',
    txt: true,
    filter: 'extension in ("jpg","jpeg")',
  }
  const first = await real(options)
  assert.equal(first.media.length, 1, JSON.stringify(first))
  assert.equal(first.sidecars.length, 2)
  assert.equal(Object.keys(unzipSync(await readFile(join(root, first.bundles[0])))).length, 1)
  const again = await real(options)
  assert.equal(again.skips, 1)
  assert.equal(again.bundles.length, 0)
  const different = await real({ ...options, input: base + '/sample.jpg?id=2' })
  assert.equal(different.media.length, 1, JSON.stringify(different))
  assert.notEqual(different.media[0], first.media[0])
  const hls = await real({ mode: 'gallery', input: base + '/full.m3u8', videoEngine: 'ytdl' })
  assert.equal(hls.media.length, 1, JSON.stringify(hls))
  assert.ok((await inspect(hls.media[0])).streams.some((s) => s.codec_type === 'audio'))
  console.log('通过原图与文字归档、CBZ、过滤器限制与 HLS 转交')
}
async function posts() {
  const opt = { mode: 'gallery', folder: '社交', pack: 'zip', txt: true, textPosts: true }
  const folder = join(root, '社交/twitter/example/2026-12')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, '合集.zip'), '已有文件')
  const result = await twitter(opt)
  assert.equal(result.media.length, 3, JSON.stringify(result))
  assert.ok(
    result.media.every((p) => p.startsWith('社交/twitter/example/2026-12/12345_')),
    JSON.stringify(result),
  )
  assert.ok(requested.includes('/sample?format=jpg&name=orig'))
  assert.ok(requested.includes('/second.mp4'))
  assert.equal(result.sidecars.length, 4, JSON.stringify(result))
  const body = async (path) => readFile(join(root, path), 'utf8')
  assert.equal(
    JSON.parse(await body(result.sidecars.find((p) => p.endsWith('12345.json')))).favorite_count,
    17,
  )
  assert.match(await body(result.sidecars.find((p) => p.endsWith('12346.txt'))), /仅文字测试/)
  assert.equal(Object.keys(unzipSync(await readFile(join(root, result.bundles[0])))).length, 3)
  assert.equal(await readFile(join(folder, '合集.zip'), 'utf8'), '已有文件')
  assert.ok(result.events.some((e) => e.event === 'cursor' && e.value === 'test_cursor+12=='))
  const repeat = await twitter({ ...opt, stopAfter: 2 })
  assert.equal(repeat.skips, 2, JSON.stringify(repeat))
  const direct = await twitter({
    mode: 'gallery',
    folder: '原生视频',
    videoEngine: 'direct',
    kind: 'videos',
    after: '2026-12-20',
    before: '2026-12-22',
    filter: "author['name'] == 'example' and height >= 250",
  })
  assert.equal(direct.media.length, 2, JSON.stringify(direct))
  assert.ok(!requested.includes('/wrong.mp4'))
  const text = await twitter({ mode: 'gallery', folder: '文字', kind: 'text', retweets: true, quoted: true })
  assert.equal(text.media.length, 0)
  assert.equal(text.sidecars.length, 4)
  const textAgain = await twitter({
    mode: 'gallery',
    folder: '文字',
    kind: 'text',
    retweets: true,
    quoted: true,
    stopAfter: 2,
  })
  assert.equal(textAgain.skips, 2, JSON.stringify(textAgain))
  const pack = { mode: 'gallery', folder: '更新', pack: 'zip' }
  const part = await twitter({ ...pack, kind: 'images' })
  assert.equal(Object.keys(unzipSync(await readFile(join(root, part.bundles[0])))).length, 1)
  const whole = await twitter(pack)
  assert.deepEqual(whole.bundles, part.bundles)
  assert.equal(Object.keys(unzipSync(await readFile(join(root, whole.bundles[0])))).length, 3)
  console.log('通过模拟 X 混合帖、动图、多视频转交、原生最高码率、翻页、纯文字、转推与引用')
}
async function tracks() {
  const meta = await twitter({
    folder: '字幕',
    subs: 'srt',
    embedSubs: true,
    thumbnail: true,
    embedThumbnail: true,
    info: true,
    description: true,
  })
  const info = await inspect(meta.media[0])
  assert.equal(info.chapters.length, 2)
  assert.ok(info.streams.some((s) => s.disposition.attached_pic))
  assert.equal(info.streams.filter((s) => s.codec_type === 'subtitle').length, 2)
  for (const ext of ['en.srt', 'zh.srt', 'jpg', 'info.json', 'description'])
    assert.ok(
      meta.sidecars.some((s) => s.endsWith('.' + ext)),
      JSON.stringify(meta),
    )
  const ass = await twitter({ subs: 'ass', languages: 'zh', folder: 'ASS' })
  assert.ok(ass.sidecars.some((s) => s.endsWith('zh.ass')))
  const multi = await twitter({ input: 'https://x.com/multiple/status/12345', folder: '多条视频' })
  assert.equal(multi.media.length, 2, JSON.stringify(multi))
  const space = await twitter({
    input: 'https://x.com/i/spaces/A1234567890bc',
    type: 'audio',
    audio: 'mp3',
    folder: '语音空间',
  })
  assert.equal(extname(space.media[0]), '.mp3')
  const clean = await twitter({
    input: 'https://www.youtube.com/watch?v=test1234567',
    sponsors: ['sponsor'],
    folder: '去广告',
  })
  assert.ok(Math.abs((await inspect(clean.media[0])).format.duration - 2) < 0.2)
  console.log('通过模拟 Spaces 回放转 MP3 及 SponsorBlock 社区标记移除')
  console.log('通过双语字幕、ASS、封面、章节、内嵌元数据与单帖多视频')
}
async function live() {
  const recording = await twitter({
    type: 'live',
    input: 'https://x.com/i/broadcasts/A1234567890bc',
    folder: '录制',
  })
  assert.ok(startedAt)
  assert.equal(recording.media.length, 1, JSON.stringify(recording))
  const info = await inspect(recording.media[0])
  assert.ok(Number(info.format.duration) > 0)
  console.log('通过直播结束后封装与回读')
}
try {
  await fixtures()
  for (const suite of [video, gallery, posts, tracks, live]) {
    if (process.argv.length === 2 || process.argv.includes(suite.name)) await suite()
  }
} finally {
  if (server) {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
  await rm(temp, { recursive: true, force: true })
}
