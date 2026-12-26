const SNAPSHOT_KEY = 'soulstack.mobile.snapshot.v1'
const SNAPSHOT_LIMIT = 4_500_000
const TOKEN_KEY = 'soulstack.mobile.token'
export const LEGACY_LAYOUT_KEY = 'soulstack.home.widgets.v3'
let cachedLayoutRevision = null

export function clearPairedSnapshot() {
  cachedLayoutRevision = null
  try {
    localStorage.removeItem(SNAPSHOT_KEY)
    localStorage.removeItem(LEGACY_LAYOUT_KEY)
  } catch {
    // A WebView may have disabled persistent storage.
  }
}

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
    records: (data.records || []).filter((record) => ['task', 'project', 'note'].includes(record.kind)),
  }
}

export function loadWorkspaceSnapshot() {
  if (typeof localStorage === 'undefined') return null
  try {
    const saved = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || 'null')
    if (!saved || !saved.data || typeof saved.savedAt !== 'number') return null
    cachedLayoutRevision = saved.data.homeLayout?.revision ?? null
    return { ...saved.data, __mobileSnapshotAt: saved.savedAt }
  } catch {
    return null
  }
}

export function cacheWorkspaceSnapshot(data) {
  if (!data || typeof localStorage === 'undefined') return
  try {
    // A server reset can arrive before the lazy board mounts. Invalidate the
    // old layout here while preserving local-only layouts on first migration.
    if (data.homeLayout) {
      if (cachedLayoutRevision && !data.homeLayout.widgets?.length) localStorage.removeItem(LEGACY_LAYOUT_KEY)
      cachedLayoutRevision = data.homeLayout.revision ?? null
    }
    const savedAt = Date.now()
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ savedAt, data: compactSnapshot(data) }))
  } catch {
    // Safari can reject a large snapshot. The live session remains usable and
    // a later refresh can try again.
  }
}

export function registerMobileApp() {
  if (typeof window === 'undefined') return
  const root = document.documentElement
  if (matchMedia('(max-width: 860px), (pointer: coarse)').matches) root.dataset.mobileApp = 'true'
  const syncNetwork = () => root.toggleAttribute('data-network-offline', !navigator.onLine)
  syncNetwork()
  window.addEventListener('online', syncNetwork, { passive: true })
  window.addEventListener('offline', syncNetwork, { passive: true })

  const entry = new URL(location.href)
  const queryToken = entry.searchParams.get('mobileToken')
  let token = queryToken
  try {
    const saved = localStorage.getItem(TOKEN_KEY)
    if (queryToken && saved !== queryToken) {
      // A new pairing must not display the previous user's cached workspace.
      clearPairedSnapshot()
      localStorage.setItem(TOKEN_KEY, queryToken)
    }
    token ||= saved
  } catch {}
  if (entry.searchParams.has('mobileToken')) {
    entry.searchParams.delete('mobileToken')
    history.replaceState(history.state, '', entry.pathname + entry.search + entry.hash)
  }
  if (token && !window.__soulStackMobileFetch) {
    const originalFetch = window.fetch.bind(window)
    window.fetch = (input, init = {}) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.origin !== location.origin || !url.pathname.startsWith('/api/'))
        return originalFetch(input, init)
      const headers = new Headers(input instanceof Request ? input.headers : undefined)
      new Headers(init.headers || {}).forEach((value, key) => headers.set(key, value))
      headers.set('X-SoulStack-Mobile', token)
      if (input instanceof Request)
        return originalFetch(new Request(input, { ...init, headers, redirect: 'error' }))
      return originalFetch(input, { ...init, headers, redirect: 'error' })
    }
    window.__soulStackMobileFetch = true
  }

  if (
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {})
  }
}
