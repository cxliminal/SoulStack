// The production build prepends the exact static dependency graph for Today.
const PREFIX = 'soulstack-shell-'
const build = self.SOULSTACK_BUILD || { revision: 'dev', assets: [], shell: [] }
const VERSION = PREFIX + build.revision
const { shell } = build
const hashed = /^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css|woff2)$/

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION)
    // A failed install keeps the previous complete version active.
    await cache.addAll([
      ...shell.map((path) => new Request(path, { cache: 'reload' })),
      ...build.assets.map((path) => new Request(path, { cache: 'force-cache' })),
    ])
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter((key) => key.startsWith(PREFIX) && key !== VERSION).map((key) => caches.delete(key)))
    await self.clients.claim()
  })())
})

// Retry a transient static-file failure before the browser records a failed
// import in its module map. Never replay API calls, navigations or writes.
async function fetchAsset(request, path) {
  if (!hashed.test(path) || path.endsWith('.woff2')) return fetch(request)
  try {
    const response = await fetch(request)
    if (response.status < 500) return response
  } catch (error) {
    if (request.signal.aborted || navigator.onLine === false) throw error
  }
  await new Promise((resolve) => setTimeout(resolve, 250))
  return fetch(request, { cache: 'reload' })
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET' || request.headers.has('Range')) return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // Never store a navigation URL containing a pairing token. The cached
  // document only changes alongside its complete, versioned asset set.
  if (request.mode === 'navigate') {
    if (url.pathname !== '/' && url.pathname !== '/index.html') return
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(VERSION)
      return (await cache.match('/index.html')) || Response.error()
    }))
    return
  }
  // No API, MCP, arbitrary media, user uploads, query variants or partial data.
  if (url.search || (!hashed.test(url.pathname) && !shell.includes(url.pathname))) return

  const result = (async () => {
    const cache = await caches.open(VERSION).catch(() => null)
    const cached = await cache?.match(request).catch(() => null)
    if (cached) return { response: cached }
    const response = await fetchAsset(request, url.pathname)
    if (!cache || response.status !== 200 || response.type !== 'basic' || response.redirected) return { response }
    const saved = cache.put(request, response.clone()).catch(() => {})
    return { response, saved }
  })()
  event.respondWith(result.then(({ response }) => response))
  event.waitUntil(result.then(({ saved }) => saved, () => {}))
})
