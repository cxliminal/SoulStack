import assert from 'node:assert/strict'
import { createQQProvider } from '../server/music/qq.mjs'
import { closeMusicSessions } from '../server/music.mjs'

// Simulate the SDK boundary rather than the UI or SoulStack APIs. These
// fixtures never request a real account, media file or playback credential.
export function qqFixture() {
  const state = { id: '3471251123', calls: [], broken: false, revision: false, plays: [], mediaReads: 0 }
  const art = (id) => 'https://p.qpic.cn/mock/' + id + '?token=private-art'
  const titles = ['沿岸的灯', '落日来信', '晚风穿过车站', '雨后阶梯', '岛屿慢行', '枕边信笺', '海上月光']
  const song = (i) => ({
    mid: 'qqDemo' + i,
    title: titles[i] || '试播曲目 ' + (i + 1),
    singer: [{ name: ['晚潮', '安静电台', '远山'][i % 3] }],
    album: { name: '试播专辑', mid: 'mockAlbum' + i },
    file: i % 2 ? { mediaMid: 'media' + i } : { media_mid: 'media' + i },
    token: 'never-save-this',
  })
  const { libraryId, playlists, playlistPage, resolve } = createQQProvider(async (req, env) => {
    const { pathname: path, searchParams: params } = new URL(req.url)
    assert.equal(req.headers.get('x-qq-session'), 'qq-server-only')
    const offset = Number(params.get('offset'))
    state.calls.push([path, offset])
    if (path.startsWith('/getMusicPlay/')) {
      const mid = path.split('/').at(-1)
      const tier = params.get('preview') === '1' ? 'preview' : params.get('quality')
      assert.equal(params.get('mediaId'), mid.replace('qqDemo', 'media'))
      assert.equal(env.QQ_PLAYBACK_FALLBACK_ENABLED, '1')
      state.plays.push([mid, tier])
      const mode = state.playMode || '320'
      await state.holdPlay?.()
      if (mode === 'busy') return new Response(null, { status: 429 })
      const entry =
        tier === mode
          ? {
              url: 'https://stream.qqmusic.qq.com/mock/' + mid + '?mock-only=private',
              preview: tier === 'preview',
            }
          : { url: '', restriction: { hint: { key: 'playback.maybe-membership' } } }
      return Response.json({ data: { playUrl: { [mid]: entry } } })
    }
    if (path === '/login/status') return Response.json({ data: { profile: { str_musicid: state.id } } })
    if (path === '/user/playlist') {
      assert.equal(params.has('uid'), false)
      const remote = [
        { tid: 1, dirId: 201, dirName: '我喜欢', songNum: 105 },
        { tid: 2, dirId: 9, dirName: '黄昏的公路', songNum: 3, bigpicUrl: art(2), dirShow: 2 },
        { tid: 3, dirId: 3, dirName: '读书时的白噪音', songNum: 1, picUrl: art(3) },
        { tid: 4, dirId: 201, name: '沿海慢车', songnum: 3, picurl: art(4) },
        { tid: 5, dirId: 12, name: '深夜爵士电台', songnum: 3, picUrl: art(5) },
        { tid: 6, dirId: 8, name: '听雨，在一条安静的小巷里等清晨的第一束阳光', songnum: 3, logo: art(6) },
      ]
      return Response.json({ playlist: state.id === '3471251123' ? remote : [] })
    }
    if (path === '/user/liked-songs') {
      assert.equal(params.get('limit'), '100')
      const songs = Array.from({ length: Math.min(100, 105 - offset) }, (_, i) => song(offset + i))
      return Response.json({ songs, total: 105, more: offset === 0 })
    }
    if (path === '/user/playlist-detail') {
      if (params.get('tid') === '3') {
        await state.hold?.()
        return Response.json({ songs: [song(0)], total: 1 })
      }
      assert.equal(params.get('dirid'), '9')
      if (state.broken) return Response.json({ songs: [], total: 3, more: true })
      const songs = (state.revision ? [2, 1] : [0, 1, 2]).map(song)
      return Response.json({ songs, total: songs.length })
    }
    if (/^\/getSongListDetail\/[456]$/.test(path))
      return Response.json({
        response: { cdlist: [{ dissname: '收藏', songlist: [2, 3, 4].map(song), songnum: 3 }] },
      })
    throw new Error('Unexpected route ' + path)
  })
  return {
    state,
    provider: {
      libraryId,
      playlists,
      playlistPage,
      resolve,
      async refresh(account) {
        assert.equal(account, 'qq-server-only')
        return { account, expiresAt: Date.now() + 48 * 60 * 60 * 1000 }
      },
      async lyrics() {
        return { lyric: '[00:00]播放样本' }
      },
    },
  }
}

// Only the upstream CDN is synthetic. Playback passes through device auth,
// the actual provider adapter, range handling and the browser's media decoder.
export function qqMediaFixture(state, audio, gateway) {
  return async (input, options) => {
    const url = new URL(input)
    if (url.origin === gateway) return fetch(input, options)
    assert.equal(url.origin, 'https://stream.qqmusic.qq.com')
    assert.match(url.pathname, /^\/mock\/qqDemo\d+$/)
    assert.equal(url.searchParams.get('mock-only'), 'private')
    assert.doesNotMatch(JSON.stringify(options.headers), /cookie|session|authorization/i)
    state.mediaReads++
    const range = /^bytes=(\d+)-(\d*)$/.exec(options.headers.Range)
    const start = Number(range?.[1] || 0)
    const end = Math.min(Number(range?.[2] || audio.length - 1), audio.length - 1)
    return new Response(audio.subarray(start, end + 1), {
      status: range ? 206 : 200,
      headers: {
        'content-type': 'audio/wav',
        'accept-ranges': 'bytes',
        'content-length': String(end - start + 1),
        ...(range && { 'content-range': 'bytes ' + start + '-' + end + '/' + audio.length }),
      },
    })
  }
}

export async function setupQQFixtures(page) {
  const images = { 2: 'citydawn', 3: 'candlelibrary', 4: 'coral', 5: 'neonnoir', 6: 'rainwindow' }
  await page.route('**/api/music/source/playlist-cover/*/tid-*', (route) => {
    const image = images[route.request().url().split('-').at(-1)]
    return route.fulfill({ path: 'public/scenes/atlas/' + image + '.jpg', contentType: 'image/jpeg' })
  })
  await page.route('**/api/music/source/cover/*/qqDemo*', (route) =>
    route.fulfill({ path: 'public/scenes/atlas/citydawn.jpg', contentType: 'image/jpeg' }),
  )
}

async function checkQQPlayback({ page, state, shelf, button, screenshot }) {
  const play = (index) => shelf.locator('.mp-track-main').nth(index).click()
  const bar = page.locator('.mp-playerbar')
  const current = shelf.locator('.mp-track-row.is-current')
  const toast = page.locator('.mp-error')
  const advancing = () =>
    page.waitForFunction(() => {
      const audio = document.querySelector('.mp-shell audio')
      return !audio.paused && !audio.error && audio.currentTime > 0.15
    })
  const tiers = () => state.plays.splice(0).map(([, tier]) => tier)
  state.playMode = 'none'
  await play(1)
  await toast.filter({ hasText: '会员' }).waitFor()
  assert.doesNotMatch(await toast.innerText(), /扫码/)
  await button('播放', current).waitFor()
  await button('播放', bar).waitFor()
  assert.ok(await page.locator('.mp-shell audio').evaluate((el) => el.paused && !el.currentTime))
  assert.equal(state.mediaReads, 0)
  assert.deepEqual(tiers(), ['320', '128', 'preview'])
  assert.ok(
    await toast.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return (
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        rect.bottom <= innerHeight &&
        [...el.querySelectorAll('button')].every((button) => button.getBoundingClientRect().height >= 30)
      )
    }),
  )
  await screenshot('qq-unavailable')
  state.playMode = 'preview'
  await play(1)
  await advancing()
  await current.getByText('试听', { exact: true }).waitFor()
  await toast.waitFor({ state: 'detached' })
  assert.deepEqual(tiers(), ['320', '128', 'preview'])
  assert.ok(state.mediaReads > 0)
  await screenshot('qq-preview')
  await button('歌词舞台', page.locator('.mp-hero')).click()
  await page.locator('.mp-stage-track strong').filter({ hasText: '试听' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('dialog.mp-stage').waitFor({ state: 'detached' })
  state.playMode = '128'
  await play(0)
  await advancing()
  await button('暂停', current).waitFor()
  assert.equal(await current.getByText('试听', { exact: true }).count(), 0)
  assert.deepEqual(tiers(), ['320', '128'])
  state.playMode = 'busy'
  await play(2)
  await toast.filter({ hasText: '频繁' }).waitFor()
  assert.deepEqual(tiers(), ['320'])
  await button('播放', bar).waitFor()
  state.playMode = '320'
  await button('重试', toast).click()
  await advancing()
  await button('暂停', current).waitFor()
  assert.deepEqual(tiers(), ['320'])
  // With the provider unavailable, a completed track must still start and
  // seek from cache. Paired clients revalidate the Blob without audio bytes.
  const reads = state.mediaReads
  state.playMode = 'none'
  const repeated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/qqDemo0') && response.url().includes('/source/stream/'),
  )
  await play(0)
  const response = await repeated
  if (await page.evaluate(() => Boolean(window.__soulStackMobileFetch))) assert.equal(response.status(), 204)
  else assert.ok([200, 206].includes(response.status()))
  await advancing()
  await button('暂停', current).waitFor()
  assert.equal(await current.getByText('试听', { exact: true }).count(), 0)
  await page.locator('.mp-shell audio').evaluate((audio) => {
    audio.currentTime = 5
  })
  await page.waitForFunction(() => document.querySelector('.mp-shell audio').currentTime > 5.1)
  await page.locator('.mp-hero').getByText('来自缓存').waitFor()
  assert.equal(state.mediaReads, reads)
  assert.deepEqual(tiers(), [])
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  try {
    state.playMode = 'none'
    state.holdPlay = () => {
      started.resolve()
      return release.promise
    }
    // A preview is not a cached full song. Its new attempt is cancellable.
    await play(1)
    await Promise.race([started.promise, page.waitForTimeout(3000).then(() => assert.fail('未启动播放请求'))])
    await button('取消载入', bar).click()
    await button('播放', bar).waitFor()
    assert.ok(await page.locator('.mp-shell audio').evaluate((el) => el.paused && !el.getAttribute('src')))
    await play(1)
    await button('取消载入', bar).waitFor()
    state.holdPlay = null
    state.playMode = '320'
    await play(2)
    await advancing()
  } finally {
    state.holdPlay = null
    release.resolve()
  }
  await button('暂停', current).waitFor()
  assert.equal(await toast.count(), 0)
  await button('暂停', bar).click()
  await button('播放', bar).waitFor()
}

export async function checkQQPlaylists({ page, pool, dialog, button, tabs, start, screenshot, state }) {
  const shelf = page.locator('.mp-shelf')
  const click = (name) => button(name, shelf).click()
  const open = (name) => click('查看歌单 ' + name)
  const checkCount = async (n) => {
    const count = await pool.query('select count(*) from music_qq_playlists')
    assert.equal(Number(count.rows[0].count), n)
  }
  const login = async () => {
    await start.click()
    await button('重新扫码', dialog).click()
    await dialog.getByText('已扫码，等待确认').waitFor()
    await dialog.waitFor({ state: 'detached' })
    await shelf.getByText('QQ 音乐已连接').waitFor()
  }
  await button('查看歌单 我喜欢 自建 · 105 首', shelf).waitFor()
  await button('导入歌单 黄昏的公路', shelf).waitFor()
  assert.equal(await shelf.locator('.mp-shelf-row').count(), 6)
  assert.ok(!state.calls.some(([p]) => p.includes('playlist-detail') || p.includes('liked-songs')))
  const initial = page.viewportSize()
  const align = () => page.locator('.mp-library-card').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  const fit = async () => {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    const overflow = await shelf.evaluate((el) =>
      [...el.querySelectorAll('button, .mp-shelf-row, input')]
        .filter((e) => {
          const r = e.getBoundingClientRect()
          return r.width && (r.left < -1 || r.right > innerWidth + 1)
        })
        .map((e) => e.textContent.trim().slice(0, 30)),
    )
    assert.deepEqual(overflow, [])
    const clipped = await tabs
      .locator('button')
      .evaluateAll((buttons) =>
        buttons
          .filter(
            (button) =>
              button.scrollWidth > button.clientWidth + 1 ||
              button.getBoundingClientRect().right > innerWidth + 1,
          )
          .map((button) => button.innerText),
      )
    assert.deepEqual(clipped, [])
  }
  for (const [width, height] of [
    [1366, 900],
    [390, 844],
    [320, 640],
  ]) {
    await page.setViewportSize({ width, height })
    await align()
    await fit()
    await screenshot('qq-lists-' + width)
  }
  await page.setViewportSize(initial)
  await align()
  // Stop at the real read/write boundary, independent of the browser's
  // request timing. Release the pending response even on a failed assertion.
  async function stopDuring(name, intercept) {
    const started = Promise.withResolvers()
    const resume = Promise.withResolvers()
    await intercept(() => {
      started.resolve()
      return resume.promise
    })
    let timer
    try {
      await click('导入歌单 ' + name)
      timer = setTimeout(() => started.reject(new Error('未收到歌单请求 ' + name)), 9000)
      await started.promise
      await click('停止')
    } finally {
      clearTimeout(timer)
      resume.resolve()
    }
  }
  try {
    await stopDuring('读书时的白噪音', (hold) => {
      state.hold = hold
    })
    await shelf.getByText('已停止，已完成 0 张歌单').waitFor()
    await checkCount(0)
  } finally {
    state.hold = null
  }
  await click('筛选歌单名称')
  await shelf.getByLabel('搜索歌单名称').fill('慢车')
  assert.equal(await shelf.locator('.mp-shelf-row').count(), 1)
  await click('筛选歌单名称')
  await click('收藏 3')
  assert.equal(await shelf.locator('.mp-shelf-row').count(), 3)
  await click('全部 6')
  await open('黄昏的公路 自建 · 3 首')
  await shelf.getByText('落日来信', { exact: true }).waitFor()
  assert.equal(await shelf.locator('.mp-track-row').count(), 3)
  await align()
  await fit()
  await screenshot('qq-detail')
  await checkQQPlayback({ page, state, shelf, button, screenshot })
  const previewCount = state.calls.filter(([path]) => path === '/user/playlist-detail').length
  await click('导入歌单')
  await shelf.getByText('已导入「黄昏的公路」').waitFor()
  await checkCount(1)
  assert.equal(state.calls.filter(([path]) => path === '/user/playlist-detail').length, previewCount)
  await click('返回歌单')
  await click('批量导入')
  await click('选择歌单 我喜欢 自建 · 105 首')
  await click('选择歌单 沿海慢车 收藏 · 3 首')
  await fit()
  await screenshot('qq-batch')
  await click('导入 2 张')
  await shelf.getByText('已完成 2 / 2 张歌单').waitFor()
  await checkCount(3)
  assert.deepEqual(
    state.calls.filter(([p]) => p === '/user/liked-songs').map(([, n]) => n),
    [0, 100],
  )
  assert.equal(state.calls.filter(([p]) => p === '/getSongListDetail/4').length, 1)
  const stored = await pool.query('select * from music_qq_playlists')
  assert.doesNotMatch(
    JSON.stringify(stored.rows),
    /qq-server-only|private-art|never-save-this|http|sessionId|3471251123/,
  )
  assert.equal(stored.rows.find((list) => list.kind === 'liked').tracks.length, 105)
  const total = (await tabs.locator('button').first().innerText()).trim()
  await click('查看已导入的歌单 沿海慢车')
  await shelf.getByText('岛屿慢行', { exact: true }).waitFor()
  await click('返回歌单')
  assert.equal(state.calls.filter(([p]) => p === '/getSongListDetail/4').length, 1)
  await click('已导入 3')
  await open('沿海慢车 收藏 · 3 首')
  await click('播放全部')
  await page.locator('.mp-hero h2').filter({ hasText: '晚风穿过车站' }).waitFor()
  await page.waitForFunction(() => document.querySelector('.mp-shell audio').currentTime > 0.1)
  assert.deepEqual(await page.locator('.mp-queue-row span').allTextContents(), [
    '晚风穿过车站',
    '雨后阶梯',
    '岛屿慢行',
  ])
  await click('加入队列')
  assert.equal(await page.locator('.mp-queue-row').count(), 3)
  await button('暂停', page.locator('.mp-hero')).click()
  await click('返回歌单')
  await open('黄昏的公路 自建 · 3 首')
  state.broken = true
  await click('更新歌单')
  await shelf.getByText(/未覆盖本机曲目/).waitFor()
  assert.equal(await shelf.locator('.mp-track-row').count(), 3)
  state.broken = false
  state.revision = true
  await click('更新歌单')
  await shelf.getByText('已更新「黄昏的公路」').waitFor()
  assert.equal(await shelf.locator('.mp-track-row').count(), 2)
  await checkCount(3)
  assert.equal((await tabs.locator('button').first().innerText()).trim(), total)
  await click('返回歌单')
  await align()
  await fit()
  await screenshot('qq-saved')
  const cookie = (await page.context().cookies()).find((item) => item.name === 'soul_folia_qq')
  assert.ok(
    cookie?.httpOnly && cookie.sameSite === 'Strict' && cookie.expires > Date.now() / 1000 + 29 * 86400,
  )
  assert.equal(await page.evaluate(() => document.cookie.includes('soul_folia_qq')), false)
  const oldSession = await page.evaluate(() => {
    const key = 'soulstack.music-source-sessions'
    const old = JSON.parse(sessionStorage.getItem(key))
    sessionStorage.removeItem(key)
    return old.qq
  })
  closeMusicSessions()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await button('歌单 3', tabs).waitFor()
  const nextSession = await page.evaluate(
    () => JSON.parse(sessionStorage.getItem('soulstack.music-source-sessions')).qq,
  )
  assert.ok(oldSession && nextSession && oldSession !== nextSession)
  await start.click()
  await dialog.getByText(/这台设备最长保持登录至/).waitFor()
  await dialog.getByText(/当前授权至/).waitFor()
  await screenshot('qq-restored')
  await button('关闭音源设置', dialog).click()
  await button('歌单 3', tabs).click()
  await open('黄昏的公路 自建 · 2 首')
  await shelf.getByText('晚风穿过车站', { exact: true }).waitFor()
  assert.deepEqual(await shelf.locator('.mp-track-main strong').allTextContents(), [
    '晚风穿过车站',
    '落日来信',
  ])
  await click('播放全部')
  await page.waitForFunction(() => document.querySelector('.mp-shell audio').currentTime > 0.1)
  await button('暂停', page.locator('.mp-hero')).click()
  state.id = '8432175112'
  await login()
  await button('查看歌单 我喜欢 自建', shelf).waitFor()
  assert.equal(await shelf.locator('.mp-shelf-row').count(), 1)
  assert.equal(await tabs.getByText('歌单 3').count(), 0)
  assert.equal(await page.locator('.mp-queue-row').getByText('晚风穿过车站').count(), 0)
  state.id = '3471251123'
  await login()
  await button('歌单 3', tabs).click()
  await open('我喜欢 自建 · 105 首')
  await shelf.getByLabel('搜索歌单内曲目').fill('试播曲目 105')
  await shelf.getByText('试播曲目 105', { exact: true }).waitFor()
  await click('移除本机歌单')
  await click('确认移除')
  await button('歌单 2', tabs).waitFor()
  await checkCount(2)
  await start.click()
  await button('查看我的歌单', dialog).click()
  await button('导入歌单 我喜欢', shelf).waitFor()
  assert.equal(await shelf.locator('.mp-shelf-row').count(), 6)
  await stopDuring('我喜欢', async (hold) => {
    // Delay only delivery to the UI. Let the actual browser (including the
    // paired hostname, cookie and pairing header) send this request once.
    await page.exposeFunction('holdSavedPlaylist', hold)
    await page.evaluate(() => {
      const send = window.fetch
      window.fetch = async (...args) => {
        const response = await send(...args)
        if (new URL(response.url).pathname === '/api/music/source/playlist/import') {
          window.fetch = send
          await window.holdSavedPlaylist()
        }
        return response
      }
    })
  })
  await shelf.getByText('已停止，已完成 1 张歌单').waitFor()
  await button('歌单 3', tabs).waitFor()
  await checkCount(3)
}
