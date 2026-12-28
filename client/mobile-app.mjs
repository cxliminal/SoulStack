const SNAPSHOT_KEY = 'soulstack.mobile.snapshot.v1'
const SNAPSHOT_LIMIT = 4_500_000
const TOKEN_KEY = 'soulstack.mobile.token'
export const RECENT_SEARCHES_KEY = 'soulstack_recent_searches_v1'
export const LEGACY_LAYOUT_KEY = 'soulstack.home.widgets.v3'
let cachedLayoutRevision = null
let pageToken = null

// A response can arrive after a different tab has replaced the pairing,
// even before this tab receives its storage event. Keep the token out of snapshots.
export function workspaceStorage() {
  try {
    return localStorage.getItem(TOKEN_KEY) === pageToken ? localStorage : null
  } catch {
    return null
  }
}

// Presentation only. The server enforces permissions on every request.
const localPages = new Set([
  'chat', 'voice', 'meetings', 'modules', 'ext', 'memory', 'automations', 'history',
  'trash', 'tools', 'models', 'workspaces', 'notifications', 'db', 'mcp', 'receipt',
  'github-stars', 'media-downloads', 'video-encoder',
])

export function availableOnPairedDevice(route) {
  return !localPages.has(route.split('/')[0])
}

// Keep the Mac's customized items intact. In the default dock the phone
// gets Notes in place of the unavailable chat, without duplicating a pin.
export function pairedDockItems(items) {
  const hasNotes = items.some((item) => item.key === 'notes')
  return items.flatMap((item) => {
    if (item.key === 'chat' && !hasNotes) return [{ key: 'notes' }]
    return availableOnPairedDevice(item.key) ? [item] : []
  })
}

export function clearPairedSnapshot(storage = workspaceStorage()) {
  cachedLayoutRevision = null
  if (!storage) return
  try {
    storage.removeItem(SNAPSHOT_KEY)
    storage.removeItem(LEGACY_LAYOUT_KEY)
    storage.removeItem(RECENT_SEARCHES_KEY)
  } catch {
    // A WebView may have disabled persistent storage.
  }
}

function compactSnapshot(data) {
  return {
    ...data,
    __compactSnapshot: true,
    threads: [],
    threadSidebar: { archived: [] },
    memoryConflicts: [],
    observations: { pending: [] },
    automations: { rules: [], unreadCount: 0 },
    notifications: { settings: data.notifications?.settings, channels: [], routes: [], deliveries: [] },
    learningReview: { config: data.learningReview?.config, recentLogs: [], olderLogs: [] },
    workspaceDirs: [],
    meetings: [],
    conversations: [],
    proposals: [],
    receipts: [],
    customExtensions: [],
    modules: [],
    records: (data.records || []).filter(
      (record) => !record.deletedAt && !record.hidden && ['task', 'project', 'note'].includes(record.kind),
    ),
  }
}

export function loadWorkspaceSnapshot() {
  try {
    const saved = JSON.parse(workspaceStorage()?.getItem(SNAPSHOT_KEY) || 'null')
    if (!Number.isFinite(saved?.savedAt) || typeof saved.data?.today !== 'string') return null
    if (!['records', 'proposals', 'conversations', 'threads'].every((key) => Array.isArray(saved.data[key])))
      return null
    cachedLayoutRevision = saved.data.homeLayout?.revision ?? null
    return { ...saved.data, __mobileSnapshotAt: saved.savedAt }
  } catch {
    return null
  }
}

export function cacheWorkspaceSnapshot(data) {
  if (!data || data.__mobileSnapshotAt || !workspaceStorage()) return false
  try {
    // A server reset can arrive before the lazy board mounts. Invalidate the
    // old layout here while preserving local-only layouts on first migration.
    if (data.homeLayout) {
      if (cachedLayoutRevision && !data.homeLayout.widgets?.length) workspaceStorage()?.removeItem(LEGACY_LAYOUT_KEY)
      cachedLayoutRevision = data.homeLayout.revision ?? null
    }
    const savedAt = Date.now()
    // Serialize normal workspaces once. Actual quotas vary by browser and
    // can be much lower than the size limit when other preferences are saved.
    for (const compact of [false, true]) {
      const encoded = JSON.stringify({ savedAt, data: compact ? compactSnapshot(data) : data })
      if (encoded.length > SNAPSHOT_LIMIT) continue
      try {
        const storage = workspaceStorage()
        if (!storage) return false
        storage.setItem(SNAPSHOT_KEY, encoded)
        return true
      } catch {
        // Retry with just the workspace essentials.
      }
    }
    // Don't show superseded (possibly deleted) records after an offline restart.
    workspaceStorage()?.removeItem(SNAPSHOT_KEY)
  } catch {
    // A WebView may disable storage altogether.
  }
  return false
}

export function retryDelay(failures) {
  return failures > 0 ? Math.min(60_000, 5000 * 2 ** (failures - 1)) : 0
}

export function registerMobileApp(onPairingChange) {
  if (typeof window === 'undefined') return
  const root = document.documentElement
  if (matchMedia('(max-width: 860px), (pointer: coarse)').matches) root.dataset.mobileApp = 'true'
  const syncNetwork = () => root.toggleAttribute('data-network-offline', !navigator.onLine)
  syncNetwork()
  window.addEventListener('online', syncNetwork, { passive: true })
  window.addEventListener('offline', syncNetwork, { passive: true })

  const entry = new URL(location.href)
  const queryToken = entry.searchParams.get('mobileToken')
  pageToken = queryToken || null
  try {
    const saved = localStorage.getItem(TOKEN_KEY)
    if (queryToken && saved !== queryToken) {
      // A new pairing must not display the previous user's cached workspace.
      clearPairedSnapshot(localStorage)
      localStorage.setItem(TOKEN_KEY, queryToken)
    }
    pageToken ||= saved
    const checkPairing = () => {
      if (workspaceStorage()) return
      window.removeEventListener('storage', changed)
      window.removeEventListener('pageshow', checkPairing)
      onPairingChange?.()
    }
    const changed = (event) => {
      if (event.key === TOKEN_KEY || event.key === null) checkPairing()
    }
    window.addEventListener('storage', changed)
    window.addEventListener('pageshow', checkPairing)
  } catch {}
  if (entry.searchParams.has('mobileToken')) {
    entry.searchParams.delete('mobileToken')
    history.replaceState(history.state, '', entry.pathname + entry.search + entry.hash)
  }
  const token = pageToken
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
    !import.meta.env?.DEV &&
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {})
  }
}
