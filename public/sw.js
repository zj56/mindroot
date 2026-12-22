// Mindroot service worker: the web version starts without a network after the first visit.
// scripts/web-layout.mjs fills in BUILD and PRECACHE when it builds the website. In development
// the placeholders stay as they are, and src/io/pwa.ts does not register this file.
//
// - /assets/*     cache first. The file names hold a hash, so a kept copy is always the right one.
// - the app page  network first, then the kept copy. A new deploy shows on the next visit with a network.
// - other files   the kept copy at once, and a fresh copy in the background.
// - other sites   not touched (AI services, the collaboration relay, GitHub).

const BUILD = '__BUILD__'
const PRECACHE = /*__PRECACHE__*/ []
const BASE = /*__BASE__*/ '/'
const CACHE = `mindroot-${BUILD}`
const APP_PAGE = `${BASE}app/`

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('mindroot-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  // The relay and other services are on other origins. A path under /api/ (hosted sync, later) must always go to the network.
  if (url.pathname.startsWith('/api/')) return

  if (req.mode === 'navigate') {
    if (url.pathname === `${BASE}app` || url.pathname.startsWith(APP_PAGE)) event.respondWith(appPage(req))
    return
  }
  if (url.pathname.startsWith(`${BASE}assets/`)) event.respondWith(cacheFirst(req))
  else event.respondWith(staleWhileRevalidate(req))
})

async function appPage(req) {
  const cache = await caches.open(CACHE)
  try {
    const res = await fetch(req, { cache: 'no-cache', signal: AbortSignal.timeout(4000) })
    if (res.ok) cache.put(APP_PAGE, res.clone())
    return res
  } catch {
    return (await cache.match(APP_PAGE)) || Response.error()
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE)
  const hit = await cache.match(req)
  if (hit) return hit
  const res = await fetch(req)
  if (res.ok) cache.put(req, res.clone())
  return res
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(CACHE)
  const hit = await cache.match(req)
  const fresh = fetch(req).then((res) => {
    if (res.ok) cache.put(req, res.clone())
    return res
  })
  if (hit) {
    fresh.catch(() => {})
    return hit
  }
  return fresh
}
