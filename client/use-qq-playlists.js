import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { api } from './common'

function initialState(sessionId) {
  return {
    sessionId,
    supported: null,
    started: false,
    loading: false,
    restoring: Boolean(sessionId),
    lists: [],
    saved: [],
    notice: '',
    failure: '',
    libraryError: '',
    progress: null,
  }
}

function attachSession(list, sessionId) {
  return {
    ...list,
    tracks: list.tracks.map((track, i) => ({
      ...track,
      provider: 'qq',
      position: i + 1,
      sessionId,
      coverHue: (i * 43 + 216) % 360,
    })),
  }
}

// Keep imports alive while switching tabs or searching, but abort all work
// for the old connection when the player closes or the account changes.
export function useQQPlaylists(sessionId, visible, onExpired) {
  const [data, setData] = useState(() => initialState(sessionId))
  const requests = useRef(new Set())
  const batch = useRef(null)
  if (data.sessionId !== sessionId) setData(initialState(sessionId))

  function patch(next) {
    setData((old) => {
      if (old.sessionId !== sessionId) return old
      return { ...old, ...(typeof next === 'function' ? next(old) : next) }
    })
  }

  async function request(action, payload = {}, signal) {
    const controller = new AbortController()
    const abort = () => controller.abort()
    requests.current.add(controller)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      signal?.throwIfAborted()
      const result = await api(
        'music/source/' + action,
        { ...payload, sessionId },
        { signal: controller.signal },
      )
      controller.signal.throwIfAborted()
      return result
    } catch (error) {
      controller.signal.throwIfAborted()
      if (error.status === 401) onExpired('qq', sessionId)
      throw error
    } finally {
      requests.current.delete(controller)
      signal?.removeEventListener('abort', abort)
    }
  }

  async function restore() {
    patch({ restoring: true, libraryError: '' })
    try {
      const { playlists, supported } = await request('library')
      patch({ restoring: false, supported, saved: playlists.map((list) => attachSession(list, sessionId)) })
    } catch (error) {
      if (error.name !== 'AbortError') patch({ restoring: false, libraryError: error.message })
    }
  }

  async function load(offset = 0) {
    patch({ loading: true, started: true, notice: '', failure: '' })
    try {
      const result = await request('playlists', { offset })
      patch((old) => ({
        supported: result.supported,
        lists: offset ? [...old.lists, ...result.playlists] : result.playlists,
        incomplete: result.incomplete,
        nextOffset: result.nextOffset,
        loading: false,
      }))
    } catch (error) {
      if (error.name !== 'AbortError') patch({ loading: false, failure: error.message })
    }
  }

  const restoreSession = useEffectEvent(restore)
  const open = useEffectEvent(load)
  useEffect(() => {
    if (!sessionId) return
    void restoreSession()
    const current = requests.current
    return () => {
      batch.current?.abort()
      batch.current = null
      for (const req of current) req.abort()
      current.clear()
    }
  }, [sessionId])
  useEffect(() => {
    if (sessionId && visible && !data.started && data.supported !== false) void open()
  }, [sessionId, visible, data.started, data.supported])

  async function preview(id, signal) {
    const { playlist, unavailable } = await request('playlist', { playlistId: id }, signal)
    return { ...attachSession(playlist, sessionId), unavailable }
  }

  async function importLists(lists) {
    if (batch.current || !lists.length) return
    const controller = new AbortController()
    batch.current = controller
    const failed = []
    let finished = 0,
      unavailable = 0,
      message = ''
    patch({ notice: '', failure: '' })
    for (const list of lists) {
      if (controller.signal.aborted) break
      patch({ progress: { title: list.title, position: finished + failed.length + 1, total: lists.length } })
      try {
        // Complete the slow remote read before asking for a local write. A
        // stopped browser request may still run on the server for a moment.
        const { prepared } = await request(
          'playlist',
          { playlistId: list.id, prepare: true },
          controller.signal,
        )
        controller.signal.throwIfAborted()
        if (!prepared) throw new Error('歌单预览不可用，请刷新播放器后重试。')
        // Stop cancels reads and future imports. Count an in-flight local
        // commit from its actual result, unless the session itself closes.
        const result = await request('playlist/import', { playlistId: list.id, prepared })
        const saved = attachSession(result.playlist, sessionId)
        patch((old) => ({
          saved: [saved, ...old.saved.filter((item) => item.id !== saved.id)],
          lists: old.lists.map((item) => (item.id === saved.id ? { ...item, count: saved.count } : item)),
        }))
        finished++
        unavailable += result.unavailable
      } catch (error) {
        if (error.name === 'AbortError' || error.status === 401) break
        failed.push(list.title)
        message = error.message
      }
    }
    if (batch.current !== controller) return
    batch.current = null
    const updating = data.saved.some((item) => item.id === lists[0].id)
    let notice = controller.signal.aborted
      ? '已停止，已完成 ' + finished + ' 张歌单'
      : lists.length > 1
        ? '已完成 ' + finished + ' / ' + lists.length + ' 张歌单'
        : finished
          ? (updating ? '已更新「' : '已导入「') + lists[0].title + '」'
          : ''
    if (unavailable) notice += '，跳过 ' + unavailable + ' 首不可用曲目'
    patch({
      progress: null,
      notice,
      failure:
        failed.length > 1
          ? failed.length + ' 张未导入，包含「' + failed[0] + '」。' + message
          : failed.length
            ? '「' + failed[0] + '」' + message
            : '',
    })
  }

  async function remove(list) {
    try {
      await request('playlist/remove', { playlistId: list.id })
      patch((old) => ({
        saved: old.saved.filter((item) => item.id !== list.id),
        notice: '已移除本机歌单「' + list.title + '」，QQ 音乐中仍保留。',
        failure: '',
      }))
      return true
    } catch (error) {
      if (error.name !== 'AbortError') patch({ failure: error.message })
      return false
    }
  }

  return {
    ...data,
    load,
    restore,
    importLists,
    preview,
    remove,
    stop: () => batch.current?.abort(),
    clear: () => patch({ notice: '', failure: '' }),
  }
}
