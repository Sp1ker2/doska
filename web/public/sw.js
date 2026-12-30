// Lets the page open without a connection. Pages: network first, so updates
// come at once. Files with a hash in the name never change: cache first.
const CACHE = 'doska-1'
const HOME = new URL(self.registration.scope).pathname
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  const { request } = e
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith(`${HOME}docs`)) return
  const page = request.mode === 'navigate'
  const key = page ? HOME : request
  const load = async (cache) => {
    const response = await fetch(request)
    if (response.ok) await cache.put(key, response.clone())
    return response
  }
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      if (url.pathname.startsWith(`${HOME}assets/`)) return (await cache.match(key)) ?? load(cache)
      try {
        return await load(cache)
      } catch (error) {
        const saved = await cache.match(key)
        if (saved) return saved
        throw error
      }
    }),
  )
})
