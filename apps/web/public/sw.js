/* Orion service worker: opens the app offline and serves hashed files from the cache. */
const CACHE = 'orion-v2';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.add('/')).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => clients.claim()));
});

self.addEventListener('fetch', e => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;

  if (request.mode === 'navigate') {
    // The network always wins: a cached page would point at files a new release has removed.
    e.respondWith(fetch(request).catch(() => caches.match('/')));
    return;
  }
  // Only build output has the content hash in its name, so only that is safe to keep.
  if (!url.pathname.startsWith('/assets/')) return;
  e.respondWith(caches.match(request).then(hit => hit || fetch(request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(request, copy)); }
    return res;
  })));
});
