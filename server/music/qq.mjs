import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import WebSocket from 'ws'

// The package root starts a Koa listener. These two public entry points run
// entirely inside the existing SoulStack process, without opening another port.
const require = createRequire(import.meta.url)
const settings = {
  // Let the SDK try QQ's web player with the same authenticated account
  // when the first client cannot get a full track.
  QQ_PLAYBACK_FALLBACK_ENABLED: '1',
  QQ_UNVERIFIED_WRITES_ENABLED: '0',
}

// One listener per login. A poll must replay the complete event list because
// the serverless handler recreates its state from the sealed key on each call.
function createRelay() {
  const { createMqttListenOver } = require('@yakult-green-tea/qq-music-api/mqtt')
  const sockets = new Set()
  const events = []
  let listener,
    image,
    stopped = false,
    failed = false
  const listen = createMqttListenOver(
    (url, protocol, handlers) =>
      new Promise((resolve, reject) => {
        if (stopped) return reject(new Error('Cancelled'))
        const socket = new WebSocket(url, protocol, { handshakeTimeout: 10000, maxPayload: 512 * 1024 })
        sockets.add(socket)
        socket.once('open', () =>
          resolve({
            send: (bytes) => socket.send(bytes),
            close: () => socket.terminate(),
          }),
        )
        socket.on('message', (bytes) => handlers.message(bytes))
        socket.on('error', (error) => {
          reject(error)
          handlers.error(error)
        })
        socket.once('close', () => {
          sockets.delete(socket)
          reject(new Error('Disconnected'))
          handlers.close()
        })
      }),
  )
  return {
    async open(id, qr, ttl) {
      if (stopped) throw new Error('Cancelled')
      image = qr
      listener ??= listen(
        id,
        (event) => {
          if (!stopped && event.type !== 'waiting') events.push(event)
        },
        Math.min(ttl, 180000),
      )
      listener.done.catch(() => {
        failed = true
      })
      await listener.ready
    },
    async image() {
      return image
    },
    async poll() {
      return events.slice()
    },
    get disconnected() {
      return failed || stopped
    },
    async close() {
      stopped = true
      for (const socket of sockets) socket.terminate()
      events.length = 0
      image = null
    },
  }
}

function qqRequest(request, env, options) {
  return require('@yakult-green-tea/qq-music-api/serverless').handleRequest(request, env, options)
}

function text(value) {
  return typeof value === 'string' ? value.replaceAll('\0', '').trim().slice(0, 160) : ''
}

function positiveId(value) {
  const id = String(value ?? '')
  return /^[1-9]\d{0,18}$/.test(id) ? id : ''
}

function count(value) {
  const number = Number(value)
  return value != null && value !== '' && Number.isSafeInteger(number) && number >= 0 ? number : null
}

function mid(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : ''
}

function restrictionOf(entry) {
  switch (entry?.restriction?.hint?.key) {
    case 'playback.maybe-region-restricted':
      return 'region'
    case 'playback.maybe-membership':
      return 'membership'
    case 'playback.maybe-taken-down':
      return 'removed'
    default:
      return 'unavailable'
  }
}

function playSource(entry) {
  // Some responses combine several absolute URLs. Do not append a second
  // URL to the first one's signature or pick a different song's entry.
  const url = typeof entry?.url === 'string' && entry.url.split(/,\s*(?=https?:\/\/)/i, 1)[0].trim()
  if (!url || !/^https?:\/\//i.test(url)) return null
  return { url, preview: entry.preview === true || entry.source?.kind === 'preview' }
}

export function qqAlbumArt(album) {
  return mid(album) ? 'https://y.qq.com/music/photo_new/T002R500x500M000' + album + '.jpg' : ''
}

function songFromQQ(item) {
  const row = item?.track_info ?? item?.songInfo ?? item?.musicData ?? item
  const id = mid(row?.mid) || mid(row?.songmid) || mid(row?.songMid)
  if (!id) return null
  const albumMid = mid(row.album?.mid || row.albummid || row.albumMid)
  const singer = row.singer || row.singername || row.artist
  return {
    id,
    title: text(row.title || row.name || row.songname),
    artist: text(
      Array.isArray(singer)
        ? singer
            .map((s) => text(s?.name || s))
            .filter(Boolean)
            .join(' / ')
        : singer,
    ),
    album: text(row.album?.name || row.albumname || row.albumName || row.album),
    albumMid,
    artworkUrl: qqAlbumArt(albumMid),
    mediaId: mid(
      row.file?.media_mid || row.file?.mediaMid || row.mediaMid || row.media_mid || row.strMediaMid,
    ),
  }
}

function playlistCover(value) {
  try {
    const url = new URL(value.startsWith('//') ? 'https:' + value : value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return ''
    url.protocol = 'https:'
    return url.href
  } catch {
    return ''
  }
}

// Both upstream shapes can have a dirId. A saved list's directory (even
// 201) belongs to its author, and must never be read as our own.
function playlistFromQQ(row) {
  if (!row || typeof row !== 'object') return null
  const owned = row.dirName != null || row.owned === true
  const dirId = positiveId(row.dirId ?? row.dirid)
  const tid = positiveId(row.tid) || positiveId(row.dissid) || positiveId(row.id)
  const kind = owned ? (dirId === '201' ? 'liked' : 'created') : 'collected'
  if (!tid && !(owned && dirId)) return null
  const title = text(row.dirName || row.dirname || row.dissname || row.name || row.title)
  return {
    id: kind === 'liked' ? 'liked' : tid ? 'tid-' + tid : 'dir-' + dirId,
    kind,
    tid,
    dirId,
    title: kind === 'liked' ? '我喜欢' : title || '未命名歌单',
    count: count(row.songNum ?? row.songnum ?? row.trackCount),
    artworkUrl: playlistCover(
      row.bigpicUrl || row.picUrl || row.picurl || row.coverUrl || row.logo || row.albumPicUrl,
    ),
  }
}

export function createQQProvider(handle = qqRequest) {
  // A login keeps its own SDK key across process restarts. Only the token
  // goes into the SDK request header. The key stays inside the Mac service.
  const ephemeralKey = randomBytes(32).toString('hex')
  async function call(path, params, account, qqRelay, method = 'GET') {
    const url = new URL(path, 'https://folia.invalid')
    url.search = new URLSearchParams(params)
    const token = typeof account === 'string' ? account : account?.token
    const env = { ...settings, QQ_SESSION_SECRET: account?.sdkKey || ephemeralKey }
    const request = new Request(url, { method, headers: token ? { 'X-QQ-Session': token } : {} })
    const response = await handle(request, env, { qqRelay })
    if (!response.ok) throw Object.assign(new Error('QQ Music'), { status: response.status })
    return response.json()
  }

  return {
    baseUrl: 'https://y.qq.com',
    name: 'QQ 音乐',
    async start(signal) {
      const relay = createRelay()
      const login = { sdkKey: randomBytes(32).toString('hex') }
      const close = () => relay.close()
      signal.addEventListener('abort', close, { once: true })
      try {
        const key = (await call('/login/qr/key', { channel: 'qqmusic' }, login, relay)).data?.unikey
        signal.throwIfAborted()
        if (!key) throw new Error('Invalid QR key')
        const qrCode = (await call('/login/qr/create', { key }, login, relay)).data?.qrimg
        return {
          qrCode,
          close,
          async poll() {
            // The SDK tolerates one failed poll, but in its stateless mode
            // that counter starts over on each call. A lost socket is final.
            if (relay.disconnected) return { status: 'failed' }
            const result = await call('/login/qr/check', { key }, login, relay)
            switch (Number(result.code)) {
              case 801:
                return { status: 'pending' }
              case 802:
                return { status: 'scanned' }
              case 803: {
                const account = /(?:^|;\s*)qqmusic_session=([^;\s]+)/.exec(result.cookie || '')?.[1]
                if (!account) throw new Error('Missing session')
                return { status: 'success', account: { ...login, token: account } }
              }
              case 800:
                if (result.failureHint?.key === 'login.device-limit') return { status: 'device-limit' }
                return { status: result.failureReason ? 'failed' : 'expired' }
              default:
                throw new Error('Unknown QR status')
            }
          },
        }
      } catch (error) {
        close()
        throw error
      } finally {
        signal.removeEventListener('abort', close)
      }
    },
    // The SDK also returns the real expiry on a no-op. It contacts QQ
    // for renewal only during the last six hours of a renewable grant.
    async refresh(account) {
      const { data } = await call('/login/refresh', {}, account, undefined, 'POST')
      if (!data?.token || typeof data.token !== 'string' || !Number.isSafeInteger(data.expiresAt))
        throw new Error('Invalid QQ refresh')
      return { account: { ...account, token: data.token }, expiresAt: data.expiresAt }
    },
    async search(account, keyword) {
      const { items } = await call('/search', { keyword, type: 'song', page: 1, limit: 30 }, account)
      return items.map(songFromQQ).filter(Boolean)
    },
    async libraryId(account) {
      const profile = (await call('/login/status', {}, account)).data?.profile
      if (!profile) throw Object.assign(new Error('QQ login expired'), { status: 401 })
      // WeChat logins use str_musicid. Never partition by nickname or by
      // the short-lived session token.
      const id = positiveId(profile.str_musicid) || positiveId(profile.musicid)
      if (!id) throw new Error('QQ account unavailable')
      return id
    },
    async playlists(account, offset = 0) {
      const data = await call('/user/playlist', offset ? { favoriteOffset: offset } : {}, account)
      if (!Array.isArray(data.playlist)) throw new Error('Invalid QQ playlists')
      const lists = new Map()
      for (const row of data.playlist) {
        const item = playlistFromQQ(row)
        if (item && !lists.has(item.id)) lists.set(item.id, item)
      }
      const playlists = [...lists.values()]
      if (!offset) {
        // This is also a separate QQ collection when the directory list
        // doesn't include the system folder.
        const liked = lists.get('liked') || playlistFromQQ({ dirName: '我喜欢', dirId: 201 })
        return {
          playlists: [liked, ...playlists.filter((item) => item !== liked)],
          more: data.more === true,
          nextOffset: count(data.nextFavoriteOffset),
        }
      }
      return { playlists, more: data.more === true, nextOffset: count(data.nextFavoriteOffset) }
    },
    async playlistPage(account, list, offset) {
      let songs, total, more
      if (list.kind === 'collected') {
        const { response } = await call('/getSongListDetail/' + list.tid, {}, account)
        const detail = response?.cdlist?.[0]
        // The SDK's public detail route returns the full list in one call.
        // Never send the creator's directory number to our own account.
        if (!detail?.dissname || !Array.isArray(detail.songlist)) throw new Error('QQ collection unavailable')
        songs = detail.songlist
        total = count(detail.total_song_num ?? detail.songnum)
        more = false
      } else {
        const params = { offset, limit: 100 }
        const data =
          list.kind === 'liked'
            ? await call('/user/liked-songs', params, account)
            : await call('/user/playlist-detail', { ...params, tid: list.tid, dirid: list.dirId }, account)
        if (!Array.isArray(data.songs)) throw new Error('Invalid QQ playlist')
        songs = data.songs
        total = count(data.total)
        more = data.more === true || (total !== null && offset + songs.length < total)
      }
      // Advance by the original row count. Unavailable songs without a
      // mid must not shift the next page or appear as playable entries.
      return { songs: songs.map(songFromQQ).filter(Boolean), size: songs.length, total, more }
    },
    async resolve(account, song, signal) {
      const path = '/getMusicPlay/' + encodeURIComponent(song.id)
      const lookup = async (params) => {
        signal?.throwIfAborted()
        if (song.mediaId) params.mediaId = song.mediaId
        const result = await call(path, params, account)
        signal?.throwIfAborted()
        return result.data?.playUrl?.[song.id]
      }
      // A temporary high-quality outage needn't prevent standard playback.
      // Don't keep probing after an auth failure, refusal, rate limit or timeout.
      let high
      try {
        high = playSource(await lookup({ quality: '320' }))
      } catch (error) {
        if (signal?.aborted || ![500, 502, 503].includes(error?.status)) throw error
      }
      if (high) return high
      const standard = await lookup({ quality: '128' })
      const full = playSource(standard)
      if (full) return full
      // Only ask for a preview after an explicit empty link. Preserve the
      // standard tier's restriction, not a reason for a missing clip.
      if (standard?.url === '') {
        const clip = playSource(await lookup({ preview: '1' }))
        if (clip) return clip
      }
      return { url: '', reason: restrictionOf(standard) }
    },
    async lyrics(_account, song, fetchImpl, signal) {
      const params = new URLSearchParams({ format: 'json', nobase64: '1', songmid: song.id })
      const response = await fetchImpl(
        'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?' + params,
        {
          headers: { Referer: 'https://y.qq.com/' },
          redirect: 'error',
          signal,
        },
      )
      if (!response.ok) return ''
      // Preserve plaintext word timings when present. The shared parser
      // selects timed lyrics first and emits only text and translation.
      const { lyric, trans, qrc, enhancedLrc } = await response.json()
      return { lyric, trans, qrc, enhancedLrc }
    },
  }
}
