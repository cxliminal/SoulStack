import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { one, tx } from '../server/db.mjs'
import { manageModule } from '../server/modules.mjs'
import { parseBatch, parseMediaSpec, archiveKey } from '../server/media/spec.mjs'
import { friendlyMediaError, inside } from '../server/media/process.mjs'
import { getModule, moduleByRoute, isValidCustomSlug } from '../shared/modules.mjs'
import { sourceUrl, sourceMode, MEDIA_ID } from '../shared/media-downloads.mjs'

const input = 'https://example.org/watch?v=secret-query'
const base = '/api/' + MEDIA_ID
const parse = (over) => parseMediaSpec({ input, ...over })
const idFields = { moduleId: MEDIA_ID }
const fakeTools = async () => ({ ready: true, versions: {}, directory: '/Downloads/SoulStack' })

test('扩展目录、X 分区和多行来源保持一致', () => {
  assert.equal(getModule(MEDIA_ID).status, 'available')
  assert.equal(moduleByRoute(MEDIA_ID).industry, 'content_ecommerce')
  assert.equal(isValidCustomSlug(MEDIA_ID), false)
  for (const name of ['media', 'timeline', 'with_replies', 'likes', 'highlights', 'photo', 'header_photo']) {
    assert.equal(sourceUrl(name, 'https://twitter.com/foo/likes'), 'https://x.com/foo/' + name)
    assert.equal(sourceUrl(name, '@foo'), 'https://x.com/foo/' + name)
  }
  assert.equal(sourceUrl('bookmarks', ''), 'https://x.com/i/bookmarks')
  assert.equal(
    new URL(sourceUrl('search', '电影 filter:videos & 好')).searchParams.get('q'),
    '电影 filter:videos & 好',
  )
  assert.equal(sourceMode('https://x.com/i/spaces/abcdefghijklm'), 'video')
  assert.equal(sourceMode('https://x.com/i/broadcasts/abcd'), 'video')
  assert.equal(sourceMode('https://x.com/u/status/123'), 'gallery')
  assert.equal(sourceMode('https://example.com/foo.jpeg'), 'gallery')
  assert.equal(sourceMode('https://www.youtube.com/watch?v=test'), 'video')
  assert.equal(parseBatch({ input: input + '\n' + input + '\n\nhttps://example.net/2' }).length, 2)
  assert.equal(
    parseBatch({ mode: 'gallery', source: 'bookmarks', input: '' })[0].url,
    'https://x.com/i/bookmarks',
  )
})

test('仅接受经过验证的参数、模板、时间段和相对路径', () => {
  for (const bad of [
    { input: 'file:///etc/hosts' },
    { input: 'javascript:alert(1)' },
    { input: '-o file' },
    { input: 'https://me:pw@example.com' },
    { input: 'http://localhost:4761/' },
    { input: 'http://0x7f000001/' },
    { input: 'http://172.16.1.1/db' },
    { proxy: 'file:///home' },
    { proxy: 'http://user:pass@localhost:8080' },
    { args: ['--exec', 'bad'] },
    { allowLocal: true },
    { browser: 'chrome:../../file' },
    { threads: 1000 },
    { rate: -5 },
    { delay: 900 },
    { languages: '(?:evil)', subs: 'srt' },
    { sponsors: ['other'] },
    { formatId: 'best+foo' },
    { folder: '/users' },
    { folder: '..' },
    { folder: 'foo/../bar' },
    { folder: '.ssh' },
    { template: '../{id}.{ext}' },
    { template: '{author[dir]}/{id}.{ext}' },
    { template: '{id}.{ext}.sh' },
    { template: '{ext}/{id}.{ext}' },
    { clipFrom: '-1' },
    { clipFrom: '2:61' },
    { clipFrom: '12', clipTo: '10' },
    { after: '2025-02-29' },
    { after: '2025-05-01', before: '2025-04-01' },
    { mode: 'gallery', kind: 'text', json: false, txt: false },
    { mode: 'gallery', source: 'media', input: 'https://x.com.evil.com/admin' },
  ])
    assert.throws(
      () => parse(bad),
      (e) => e.status === 400,
      JSON.stringify(bad),
    )
  assert.equal(parse({ type: 'live' }).archive, false)
  assert.equal(parse({ clipFrom: '00:01:00', clipTo: '3:00' }).clipFrom, '60')
  assert.equal(parse({ folder: '我的视频/第一期', proxy: 'socks5://127.0.0.1:7890' }).threads, 4)
  assert.equal(inside('/home/downloads', '/home/downloads/clip.mp4'), true)
  assert.equal(inside('/home/downloads', '/home/downloads-other/leak'), false)
  assert.equal(inside('/home/downloads', '/home/downloads/../../etc/file'), false)
  assert.doesNotMatch(friendlyMediaError('ERR https://x.com/file?token=abc Cookie: xyz'), /abc|xyz/)
  assert.throws(() => parseBatch({ input: Array(51).fill(input).join('\n') }))
  assert.throws(() => parseBatch({ input: input + '\n' + input, mode: 'gallery', cursor: 'test' }))
})

test('去重按保存方式区分，日期、登录态、限速变化不影响已有索引', () => {
  const key = (options) => archiveKey(parse(options))
  const baseline = key({})
  for (const fields of [
    { after: '2026-01-01' },
    { rate: 500, threads: 8 },
    { browser: 'safari' },
    { input: 'https://example.org/watch?v=new' },
  ]) {
    assert.equal(key(fields), baseline)
  }
  for (const fields of [
    { mode: 'gallery' },
    { template: '{id}.{ext}' },
    { folder: '其他' },
    { container: 'mkv' },
    { type: 'audio' },
    { clipFrom: '30' },
    { height: 720 },
    { sponsors: ['outro'] },
  ]) {
    assert.notEqual(key(fields), baseline)
  }
  assert.equal(
    key({ mode: 'gallery', kind: 'images' }),
    key({ mode: 'gallery', kind: 'all', filter: 'height>0' }),
  )
})

async function workspace(t, extra = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'soul-media-test-'))
  const oldKey = process.env.SOULSTACK_DBSTUDIO_KEY_FILE
  process.env.SOULSTACK_DBSTUDIO_KEY_FILE = join(temp, 'test.key')
  const { pool, close } = await fixture()
  const app = appFor(pool, { mediaOptions: { inspect: fakeTools, ...extra }, listModels: async () => [] })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  async function req(path, body, status = 200) {
    const resp = await fetch(
      url + path,
      body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
            body: JSON.stringify(body),
          }
        : {},
    )
    const data = await resp.json()
    assert.equal(resp.status, status, JSON.stringify(data))
    return data
  }
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await app.locals.closeAgents()
    await close()
    await rm(temp, { recursive: true, force: true })
    if (oldKey === undefined) delete process.env.SOULSTACK_DBSTUDIO_KEY_FILE
    else process.env.SOULSTACK_DBSTUDIO_KEY_FILE = oldKey
  })
  const change = (op, params = {}) => req('/api/modules', { op, ...idFields, ...params })
  const job = (id, op, fields = {}, status) => req(base + '/jobs/' + id, { op, ...fields }, status)
  const waitFor = async (id, status) => {
    for (let i = 0; i < 160; i++) {
      const detail = await job(id, 'details')
      if (detail.job.status === status) return detail
      await wait(20)
    }
    assert.fail('未进入状态 ' + status)
  }
  return { pool, req, change, job, waitFor, url }
}

test('安装前阻断所有操作，提交后来源加密，重复同步与移除历史独立于本机文件', async (t) => {
  const log = [],
    revealed = []
  const { pool, req, job, change, waitFor } = await workspace(t, {
    run: async ({ options, operation, onEvent }) => {
      log.push({ options, operation })
      if (operation === 'probe') return { formats: [{ format_id: '137' }], title: 'test' }
      onEvent({ event: 'progress', bytes: 5, total: 6, speed: 2 })
      onEvent({ event: 'file', path: '测试/样片.mp4', kind: 'media', size: 18 })
    },
    reveal: async (path) => {
      revealed.push(path)
      return { ok: true }
    },
  })
  for (const [route, body] of [
    ['state'],
    ['tools'],
    ['probe', { input }],
    ['jobs', { input }],
    ['reveal', {}],
    ['jobs/invalid', { op: 'sync' }],
  ]) {
    const res = await req(base + '/' + route, body, 404)
    assert.equal(res.code, 'MODULE_NOT_INSTALLED')
  }
  assert.equal(log.length, 0)
  await change('install')
  assert.equal((await req(base + '/tools')).ready, true)
  const probe = await req(base + '/probe', { input })
  assert.equal(probe.formats[0].format_id, '137')
  await req(base + '/jobs', { input, folder: '../bad' }, 400)
  const {
    ids: [id],
  } = await req(base + '/jobs', { input, browser: 'chrome' })
  const { job: done } = await waitFor(id, 'completed')
  assert.equal(done.stats.media, 1)
  assert.equal(done.stats.transfer, undefined)
  assert.equal((await job(id, 'reuse')).options.input, input)
  assert.ok(!JSON.stringify(await req(base + '/state')).includes('secret-query'))
  const stored = await one(pool, 'SELECT * FROM media_downloads WHERE id=$1', [id])
  assert.doesNotMatch(JSON.stringify(stored), /secret-query/)
  await job(id, 'reveal', { path: '../../outside' }, 400)
  await job(id, 'reveal', { path: '测试/样片.mp4' })
  assert.deepEqual(revealed, ['测试/样片.mp4'])
  const {
    ids: [next],
  } = await job(id, 'sync')
  await waitFor(next, 'completed')
  assert.equal(log.at(-1).options.browser, 'chrome')
  await job(next, 'forget')
  assert.equal((await req(base + '/state')).jobs.length, 1)
  await change('uninstall')
  await req(base + '/state', null, 404)
  await change('install')
  assert.equal((await req(base + '/state')).jobs.length, 1)
  await change('uninstall', { purgeData: true })
  assert.equal((await one(pool, 'SELECT COUNT(*)::int n FROM media_archive')).n, 0)
  assert.equal((await one(pool, 'SELECT COUNT(*)::int n FROM media_downloads')).n, 0)
})

test('排队取消、活动中断、加密游标续传与从头同步', async (t) => {
  const cursors = []
  let finish
  const started = new Promise((resolve) => {
    finish = resolve
  })
  const { req, pool, change, job, waitFor } = await workspace(t, {
    run: async ({ signal, onEvent, options }) => {
      cursors.push(options.cursor)
      if (cursors.length === 1) {
        onEvent({ event: 'cursor', value: '2_234/CURSOR++==' })
        finish()
        await once(signal, 'abort')
      } else onEvent({ event: 'skip' })
    },
  })
  await change('install')
  const {
    ids: [first, next],
  } = await req(base + '/jobs', { mode: 'gallery', input: input + '\nhttps://example.org/2' })
  await started
  await job(first, 'forget', {}, 409)
  await job(first, 'sync', {}, 409)
  await job(next, 'cancel')
  assert.equal((await job(next, 'details')).job.status, 'cancelled')
  await job(first, 'cancel')
  const interrupted = await waitFor(first, 'cancelled')
  assert.equal(interrupted.cursor, '2_234/CURSOR++==')
  const row = await one(pool, 'SELECT * FROM media_downloads WHERE id=$1', [first])
  assert.doesNotMatch(JSON.stringify(row), /CURSOR/)
  const {
    ids: [resume],
  } = await job(first, 'resume')
  assert.equal((await waitFor(resume, 'completed')).job.stats.skipped, 1)
  const {
    ids: [sync],
  } = await job(first, 'sync')
  await waitFor(sync, 'completed')
  assert.deepEqual(cursors, ['', '2_234/CURSOR++==', ''])
})

test('卸载仅在事务提交后停止下载，保留与清空严格分开', async (t) => {
  let started,
    stopped = 0
  const active = new Promise((resolve) => {
    started = resolve
  })
  const { req, pool, change, waitFor } = await workspace(t, {
    run: async ({ signal }) => {
      started()
      await once(signal, 'abort')
      stopped++
    },
  })
  await change('install')
  const before = await one(pool, 'SELECT revision FROM module_revisions WHERE "moduleId"=$1', [MEDIA_ID])
  const {
    ids: [id],
  } = await req(base + '/jobs', { input })
  await active
  await req('/api/modules', { op: 'uninstall', ...idFields, purgeData: true, revision: before.revision }, 409)
  await assert.rejects(
    tx(pool, async (db) => {
      await manageModule(null, { ...idFields, op: 'uninstall', purgeData: true }, { db })
      throw Error('rollback')
    }),
    /rollback/,
  )
  assert.equal(stopped, 0)
  assert.equal((await req(base + '/state')).running.id, id)
  await tx(pool, (db) => manageModule(null, { ...idFields, op: 'uninstall' }, { db }))
  assert.equal(stopped, 1)
  await change('install')
  await waitFor(id, 'interrupted')
  await change('uninstall', { purgeData: true })
  await change('install')
  assert.deepEqual((await req(base + '/state')).jobs, [])
})

test('错误不会卡住后续任务，后台运行时的结束录制会保存成片', async (t) => {
  const { req, job, change, waitFor } = await workspace(t, {
    run: async ({ signal, onEvent, options }) => {
      if (options.type === 'live') {
        await once(signal, 'abort')
        if (signal.reason === 'finish')
          onEvent({ event: 'file', kind: 'media', path: 'recording.mp4', size: 300 })
      } else if (options.input === input)
        throw Error('ERROR: HTTP Error 403 https://example.org/?key=private')
      else onEvent({ event: 'filtered' })
    },
  })
  await change('install')
  const {
    ids: [bad, good],
  } = await req(base + '/jobs', { input: input + '\nhttps://example.org/ok' })
  assert.match((await waitFor(bad, 'failed')).job.error, /拒绝访问/)
  assert.equal((await waitFor(good, 'completed')).job.stats.filtered, 1)
  const {
    ids: [live],
  } = await req(base + '/jobs', { input, type: 'live' })
  await waitFor(live, 'running')
  await job(live, 'finish')
  assert.equal((await waitFor(live, 'completed')).job.stats.media, 1)
})

test('缺少依赖时拒绝入队，媒体接口遵守工作区同源检查', async (t) => {
  const { req, change, url } = await workspace(t, { inspect: async () => ({ ready: false }) })
  const otherOrigin = await fetch(url + base + '/state', { headers: { Origin: 'https://example.org' } })
  assert.equal(otherOrigin.status, 403)
  const missingHeader = await fetch(url + base + '/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.equal(missingHeader.status, 403)
  await change('install')
  await req(base + '/jobs', { input }, 503)
  assert.equal((await req(base + '/state')).jobs.length, 0)
})

test('安装下载器需要本机操作，多次点击合并为一次独立环境安装', async (t) => {
  let calls = 0,
    done = false
  const inspect = async () => (done ? fakeTools() : { canSetup: true, ready: false, versions: {} })
  const setup = async () => {
    calls++
    await wait(50)
    done = true
    return fakeTools()
  }
  const { req, change } = await workspace(t, { inspect, setup })
  const post = () => req(base + '/tools', { op: 'install-downloaders' })
  await req(base + '/tools', { op: 'install-downloaders' }, 404)
  await change('install')
  await req(base + '/tools', { op: 'arbitrary-command' }, 400)
  const results = await Promise.all([post(), post(), post()])
  assert.ok(results.every((r) => r.ready))
  assert.ok((await post()).ready)
  assert.equal(calls, 1)
})

test('多个批次时展示全部活动项，只有历史记录分页', async (t) => {
  let first = true
  const { req, change, pool, waitFor } = await workspace(t, {
    run: async ({ signal }) => {
      if (first) {
        first = false
        await once(signal, 'abort')
      }
    },
  })
  await change('install')
  const batch = (start) =>
    req(base + '/jobs', {
      input: Array.from({ length: 28 }, (_, i) => 'https://example.org/' + (i + start)).join('\n'),
    })
  const a = await batch(1)
  const b = await batch(30)
  await waitFor(a.ids[0], 'running')
  const state = await req(base + '/state')
  assert.equal(state.queued, 55)
  assert.equal(state.running.id, a.ids[0])
  assert.deepEqual(
    state.jobs.map((j) => j.id),
    [...a.ids, ...b.ids],
  )
  assert.equal(state.next, null)
  await tx(pool, (db) => db.query("UPDATE media_downloads SET status='completed' WHERE status='queued'"))
  const top = await req(base + '/state')
  assert.equal(top.jobs.length, 51)
  assert.equal(top.jobs[1].id, b.ids.at(-1))
  const more = await req(base + '/state?before=' + top.next)
  assert.equal(more.jobs.length, 6)
  assert.equal(more.next, null)
  assert.equal(new Set([...top.jobs, ...more.jobs].map((j) => j.id)).size, 56)
  await req(base + '/state?before=-9', null, 400)
})
