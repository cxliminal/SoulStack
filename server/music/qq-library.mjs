import { createHash, randomUUID } from 'node:crypto'
import { check, tx } from '../db.mjs'
import { qqAlbumArt } from './qq.mjs'

async function savedPlaylists(pool, key) {
  const { rows } = await pool.query(
    'SELECT playlist_id AS id, title, kind, tracks FROM music_qq_playlists WHERE library_key=$1 ORDER BY updated_at DESC, playlist_id',
    [key],
  )
  return rows.map(({ tracks, ...list }) => ({
    ...list,
    songs: tracks.map((song) => ({ ...song, artworkUrl: qqAlbumArt(song.albumMid) })),
  }))
}

async function savePlaylist(pool, key, list, songs, active) {
  // Whitelist metadata. No session IDs, credentials, URLs, audio data or
  // whole provider responses ever enter the local library or its backup.
  const json = JSON.stringify(
    songs.map(({ id, title, artist, album, mediaId, albumMid }) => ({
      id,
      title,
      artist,
      album,
      mediaId,
      albumMid,
    })),
  )
  await tx(pool, async (db) => {
    active()
    const installed = await db.query(`SELECT 1 FROM installed_modules WHERE "moduleId"='music-player'`)
    check(installed.rowCount, 'Folia 已卸载，未保存歌单。', 409)
    await db.query(
      `INSERT INTO music_qq_playlists(library_key, playlist_id, title, kind, tracks)
       VALUES($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (library_key, playlist_id) DO UPDATE
       SET title=excluded.title, kind=excluded.kind, tracks=excluded.tracks, updated_at=now()`,
      [key, list.id, list.title, list.kind, json],
    )
    active()
  })
}

const incomplete = 'QQ 音乐未返回完整的歌单，未覆盖本机曲目，请稍后重试。'

// Finish reading before beginning a local write. Count raw rows for
// offsets, but keep only the first occurrence of each playable song mid.
export async function collectQQSongs(readPage) {
  const songs = new Map()
  let offset = 0,
    unavailable = 0,
    total = 0
  const pages = new Set()
  for (;;) {
    const page = await readPage(offset)
    const size = page.size
    check(
      Array.isArray(page.songs) && Number.isSafeInteger(size) && size >= page.songs.length,
      incomplete,
      502,
    )
    total = Math.max(total, page.total || 0)
    offset += size
    unavailable += size - page.songs.length
    for (const song of page.songs) if (!songs.has(song.id)) songs.set(song.id, song)
    const signature = page.songs.map((song) => song.id).join(',')
    check(!signature || !pages.has(signature), incomplete, 502)
    if (!page.more) {
      check(offset >= total && (!offset || songs.size), incomplete, 502)
      return { songs: [...songs.values()], unavailable }
    }
    check(size > 0 && offset < 50000, incomplete, 502)
    pages.add(signature)
  }
}

function summary(list, sessionId) {
  return {
    id: list.id,
    kind: list.kind,
    title: list.title,
    count: list.count,
    artworkUrl: list.artworkUrl ? '/api/music/source/playlist-cover/' + sessionId + '/' + list.id : '',
  }
}

export async function qqLibrary(pool, action, input, { session, active, call, presentTracks }) {
  const { sessionId, playlistId, offset = 0 } = input
  const { direct, account } = session
  const supported =
    session.type === 'qq' && Boolean(direct?.playlists && direct.playlistPage && direct.libraryId)
  if (!supported && (action === 'playlists' || action === 'library'))
    return { supported: false, playlists: [] }
  check(supported, '请用 QQ 音乐直接扫码后再读取歌单。', 400)

  const owner = async () => {
    if (!session.libraryKey) {
      const id = await call(() => direct.libraryId(account), '无法确认 QQ 音乐账号，请稍后重试。')
      check(id, '无法确认 QQ 音乐账号。', 502)
      session.libraryKey = createHash('sha256')
        .update('soulstack:music:qq:' + id)
        .digest('hex')
    }
    return session.libraryKey
  }
  const withTracks = (list, songs) => {
    const tracks = presentTracks(songs)
    return {
      ...summary(list, sessionId),
      artworkUrl: tracks.find((track) => track.artworkUrl)?.artworkUrl || '',
      count: tracks.length,
      tracks,
    }
  }

  if (action === 'library') {
    const rows = await savedPlaylists(pool, await owner())
    active()
    return { supported: true, playlists: rows.map((list) => withTracks(list, list.songs)) }
  }

  if (action === 'playlists') {
    check(Number.isSafeInteger(offset) && offset >= 0, '歌单位置无效。')
    if (offset) check(offset === session.nextPlaylistOffset, '歌单列表已更新，请刷新。', 409)
    const page = await call(() => direct.playlists(account, offset), 'QQ 音乐歌单加载失败，请稍后重试。')
    const index = offset ? session.playlists : new Map()
    const playlists = []
    for (const list of page.playlists) {
      if (index.has(list.id)) continue
      index.set(list.id, list)
      playlists.push(summary(list, sessionId))
    }
    session.playlists = index
    session.preview = null
    session.previewRequest = null
    session.nextPlaylistOffset =
      page.more && page.nextOffset > offset && playlists.length ? page.nextOffset : null
    return {
      supported: true,
      playlists,
      nextOffset: session.nextPlaylistOffset,
      incomplete: page.more && !session.nextPlaylistOffset,
    }
  }

  check(
    typeof playlistId === 'string' && /^(?:liked|(?:tid|dir)-[1-9]\d{0,18})$/.test(playlistId),
    '请选择歌单。',
  )
  if (action === 'playlist/remove') {
    if (session.previewRequest?.playlistId === playlistId) {
      session.previewRequest = null
      session.preview = null
    }
    const key = await owner()
    await tx(pool, async (db) => {
      active()
      await db.query('DELETE FROM music_qq_playlists WHERE library_key=$1 AND playlist_id=$2', [
        key,
        playlistId,
      ])
      active()
    })
    return { removed: true }
  }

  // Only accept a list returned for this account. The browser cannot
  // supply a directory number, a profile, a track array or a media URL.
  const list = session.playlists?.get(playlistId)
  check(list, '当前账号没有这张歌单，请刷新列表。', 404)
  const importing = action === 'playlist/import'
  const preparing = action === 'playlist' && input.prepare === true
  const preview = session.preview
  const ready = preview?.list === list && preview.expires > Date.now()
  if (importing && input.prepared !== undefined)
    check(ready && input.prepared === preview.id, '歌单预览已变化，请重新导入。', 409)
  // A previous read can finish late, even after the tab has stopped
  // listening. Only the most recent read may publish or commit its result.
  const request = { playlistId }
  session.previewRequest = request
  // Claim the token before the first await, even if a second tab submits it.
  session.preview = null
  const stillCurrent = () => {
    active()
    check(
      session.previewRequest === request && session.playlists?.get(playlistId) === list,
      '歌单预览已变化，请重新导入。',
      409,
    )
  }
  const key = importing || preparing ? await owner() : null
  const result =
    (importing || preparing) && ready
      ? preview.result
      : await collectQQSongs((start) => {
          stillCurrent()
          return call(
            () => direct.playlistPage(account, list, start),
            '无法读取这张 QQ 音乐歌单，请检查访问权限后重试。',
          )
        })
  stillCurrent()
  if (importing) {
    check(!list.count || result.songs.length, incomplete, 502)
    await savePlaylist(pool, key, list, result.songs, stillCurrent)
  } else {
    session.preview = { id: randomUUID(), list, result, expires: Date.now() + 60000 }
    if (preparing) return { prepared: session.preview.id }
  }
  return { playlist: withTracks(list, result.songs), unavailable: result.unavailable }
}
