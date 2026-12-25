const SNAPSHOT_KEY = 'soulstack.mobile.snapshot.v1'
const SNAPSHOT_LIMIT = 4_500_000

function compactSnapshot(data) {
  const full = JSON.stringify(data)
  if (full.length <= SNAPSHOT_LIMIT) return data
  return {
    ...data,
    workspaceDirs: [],
    meetings: [],
    conversations: [],
    proposals: [],
    receipts: [],
    customExtensions: [],
    modules: [],
    records: (data.records || []).filter((record) =>
      ['task', 'project', 'note'].includes(record.kind),
    ),
  }
}

export function loadWorkspaceSnapshot() {
  if (typeof localStorage === 'undefined') return null
  try {
    const saved = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || 'null')
    if (!saved || !saved.data || typeof saved.savedAt !== 'number') return null
    return { ...saved.data, __mobileSnapshotAt: saved.savedAt }
  } catch {
    return null
  }
}

export function cacheWorkspaceSnapshot(data) {
  if (!data || typeof localStorage === 'undefined') return
  try {
    const savedAt = Date.now()
    localStorage.setItem(
      SNAPSHOT_KEY,
      JSON.stringify({ savedAt, data: compactSnapshot(data) }),
    )
  } catch {
    // Safari can reject a large snapshot. The live session remains usable and
    // a later refresh can try again.
  }
}

export function registerMobileApp() {
  if (typeof window === 'undefined') return
  const root = document.documentElement
  if (matchMedia('(max-width: 860px), (pointer: coarse)').matches)
    root.dataset.mobileApp = 'true'
  const syncNetwork = () => root.toggleAttribute('data-network-offline', !navigator.onLine)
  syncNetwork()
  window.addEventListener('online', syncNetwork, { passive: true })
  window.addEventListener('offline', syncNetwork, { passive: true })

  const params = new URLSearchParams(location.search)
  const queryToken = params.get('mobileToken')
  let token = queryToken
  try {
    token ||= localStorage.getItem('soulstack.mobile.token')
    if (queryToken) {
      localStorage.setItem('soulstack.mobile.token', queryToken)
      history.replaceState(history.state, '', location.pathname + location.hash)
    }
  } catch {}
  if (token && !window.__soulStackMobileFetch) {
    const originalFetch = window.fetch.bind(window)
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href)
      if (url.origin !== location.origin || !url.pathname.startsWith('/api/'))
        return originalFetch(input, init)
      const headers = new Headers(input instanceof Request ? input.headers : undefined)
      new Headers(init.headers || {}).forEach((value, key) => headers.set(key, value))
      headers.set('X-SoulStack-Mobile', token)
      if (input instanceof Request)
        return originalFetch(new Request(input, { ...init, headers }))
      return originalFetch(input, { ...init, headers })
    }
    window.__soulStackMobileFetch = true
  }

  if (
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' ||
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1')
  ) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {})
  }
}
