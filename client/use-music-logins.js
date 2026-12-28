import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { api } from './common'

const storageKey = 'soulstack.music-source-sessions'
const providers = ['navidrome', 'qq', 'kugou']

// The tab only holds temporary media handles. The long-lived device cookie
// is HttpOnly, and the actual provider credential never leaves the server.
function storedSessions() {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) || '{}')
    return Object.fromEntries(
      providers.filter((k) => typeof value?.[k] === 'string').map((k) => [k, value[k]]),
    )
  } catch {
    return {}
  }
}

const idsOf = (items) =>
  Object.fromEntries(Object.entries(items).map(([name, item]) => [name, item.sessionId]))

export function useMusicLogins(onDrop) {
  const [connections, setConnections] = useState({})
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const current = useRef(null)
  const pending = useRef(null)
  const drop = useEffectEvent(onDrop)

  function apply(next) {
    for (const [provider, item] of Object.entries(current.current || {})) {
      if (item.sessionId !== next[provider]?.sessionId) drop(provider, item.sessionId)
    }
    current.current = next
    setConnections(next)
    setError('')
    setReady(true)
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(idsOf(next)))
      sessionStorage.removeItem('soulstack.music-source-session')
    } catch {}
  }

  async function restore() {
    if (pending.current) return pending.current.promise
    const controller = new AbortController()
    const sessions = current.current ? idsOf(current.current) : storedSessions()
    const promise = api(
      'music/source/restore',
      { sessions },
      {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(22000)]),
      },
    )
      .then(({ connections: next }) => {
        if (controller.signal.aborted) return
        apply(next)
        return next
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError('暂时无法恢复音源登录。')
          setReady(true)
        }
      })
      .finally(() => {
        if (pending.current?.controller === controller) pending.current = null
      })
    pending.current = { controller, promise }
    return promise
  }

  function cancelRestore() {
    pending.current?.controller.abort()
    pending.current = null
  }
  const refresh = useEffectEvent(restore)
  useEffect(() => {
    void refresh()
    const resume = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    const focus = () => {
      if (Object.values(current.current || {}).some((item) => item.rememberUntil)) resume()
    }
    const heartbeat = setInterval(focus, 10 * 60 * 1000)
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    return () => {
      cancelRestore()
      clearInterval(heartbeat)
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
    }
  }, [])

  function connect({ provider, sessionId, rememberUntil, validUntil }) {
    cancelRestore()
    const previous = current.current?.[provider]
    if (previous && !previous.rememberUntil && previous.sessionId !== sessionId)
      void api('music/source/disconnect', { sessionId: previous.sessionId }).catch(() => {})
    apply({ ...current.current, [provider]: { sessionId, rememberUntil, validUntil } })
  }

  async function disconnect(provider) {
    const sessionId = current.current?.[provider]?.sessionId
    if (!sessionId) return
    await api('music/source/disconnect', { sessionId, provider })
    if (current.current?.[provider]?.sessionId !== sessionId) return
    cancelRestore()
    const next = { ...current.current }
    delete next[provider]
    apply(next)
  }

  return { sessions: idsOf(connections), connections, ready, error, restore, connect, disconnect }
}
