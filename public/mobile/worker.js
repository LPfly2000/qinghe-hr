// Offline recovery only. Never intercept API requests, private records, user uploads
// or form submissions. Nothing from an authenticated page is put in Cache Storage.
const cacheName = 'qinghe-mobile-offline-1'
const fallback = '/mobile/offline.html'
self.addEventListener('install', (e) =>
  e.waitUntil(
    (async () => {
      const c = await caches.open(cacheName)
      await c.add(new Request(fallback, { credentials: 'omit', cache: 'reload' }))
      await self.skipWaiting()
    })(),
  ),
)
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith('qinghe-mobile-offline-') && key !== cacheName) await caches.delete(key)
      await self.clients.claim()
    })(),
  ),
)
self.addEventListener('fetch', (e) => {
  const req = e.request,
    url = new URL(req.url)
  if (
    req.mode !== 'navigate' ||
    req.method !== 'GET' ||
    url.origin !== self.location.origin ||
    !['/mobile/', '/mobile/index.html'].includes(url.pathname)
  )
    return
  e.respondWith(fetch(req).catch(async () => (await caches.open(cacheName)).match(fallback)))
})
