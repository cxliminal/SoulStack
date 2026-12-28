import { createRequire } from 'node:module'

// Require only the operations we use. KuGouMusicApi's default entry point
// starts a separate Express server and shares login state across requests.
const require = createRequire(import.meta.url)
let deviceId

async function kugouRequest(operation, params, cookie) {
  const { createRequest } = require('kugoumusicapi/util/request')
  const invoke = require('kugoumusicapi/module/' + operation + '.js')
  const { body } = await invoke({ ...params, cookie }, createRequest)
  return body
}

function cleanName(value) {
  return String(value || '')
    .replace(/<\/?em>/gi, '')
    .trim()
}

function coverUrl(song) {
  const value = song.Image || song.img || song.trans_param?.union_cover || ''
  const path = String(value).replace('{size}', '480')
  if (/^\d{8,}\.(jpeg|jpg|png|webp)$/i.test(path))
    return 'https://c1.kgimg.com/stdmusic/480/' + path.slice(0, 8) + '/' + path
  const url = path.replace(/^(?:http:)?\/\//i, 'https://')
  return /^https:\/\/[\w.-]+\.kgimg\.com\//i.test(url) ? url : ''
}

export function createKugouProvider(call = kugouRequest) {
  return {
    baseUrl: 'https://www.kugou.com',
    name: '酷狗音乐',
    async start(signal) {
      const { getGuid, calculateMid } = require('kugoumusicapi/util/util')
      deviceId ??= String(calculateMid(getGuid()))
      const device = { KUGOU_API_MID: deviceId }
      const key = (await call('login_qr_key', {}, device)).data?.qrcode
      signal.throwIfAborted()
      if (!key) throw new Error('Invalid QR key')
      const qrCode = (await call('login_qr_create', { key, qrimg: true }, device)).data?.base64
      return {
        qrCode,
        async poll() {
          const { data } = await call('login_qr_check', { key }, device)
          switch (Number(data?.status)) {
            case 0:
              return { status: 'expired' }
            case 1:
              return { status: 'pending' }
            case 2:
            case 3:
              return { status: 'scanned' }
            case 4: {
              const userid = data.userid || data.user_id
              if (!data.token || !userid) throw new Error('Missing session')
              const account = { ...device, token: data.token, userid }
              if (data.dfid) account.dfid = data.dfid
              return { status: 'success', account }
            }
            default:
              throw new Error('Unknown QR status')
          }
        },
      }
    },
    async search(account, keywords) {
      const { data } = await call('search', { keywords, type: 'song', page: 1, pagesize: 30 }, account)
      const rows = data?.lists || data?.info || data?.list
      return rows
        .map((song) => ({
          id: song.FileHash || song.hash || song.Hash,
          title: cleanName(song.SongName || song.songname || song.FileName),
          artist: cleanName(song.SingerName || song.singername),
          album: cleanName(song.AlbumName || song.album_name),
          albumId: song.AlbumID || song.album_id,
          audioId: song.album_audio_id || song.MixSongID,
          duration: Number(song.Duration || song.duration || 0) * 1000,
          artworkUrl: coverUrl(song),
        }))
        .filter((song) => song.id)
    },
    async resolve(account, song) {
      const result = await call(
        'song_url',
        {
          hash: song.id,
          album_id: song.albumId,
          album_audio_id: song.audioId,
          quality: 128,
        },
        account,
      )
      const url = result.url || result.data?.url
      return Array.isArray(url) ? url[0] : url
    },
    async lyrics(account, song, _fetch, signal) {
      const { candidates } = await call(
        'search_lyric',
        {
          hash: song.id,
          album_audio_id: song.audioId,
          duration: song.duration,
        },
        account,
      )
      const candidate = candidates?.[0]
      if (!candidate?.id || !candidate.accesskey) return ''
      const read = async (fmt) => {
        signal?.throwIfAborted()
        const result = await call(
          'lyric',
          { id: candidate.id, accesskey: candidate.accesskey, fmt, decode: true },
          account,
        )
        return result?.decodeContent || ''
      }
      // The provider's KRC response carries the per-syllable clock. Some
      // catalogue entries are available only as line-synced LRC.
      const timed = await read('krc').catch((error) => {
        if (error?.status === 401 || signal?.aborted) throw error
        return ''
      })
      if (/^\[\d+,\d+\]<\d+,\d+(?:,\d+)?>/m.test(timed)) return timed
      return read('lrc')
    },
  }
}
