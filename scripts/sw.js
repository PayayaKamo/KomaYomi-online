/* The production build supplies an exact allowlist relative to this GitHub Pages project. */
const { revision, integrity } = self.KOMA_SHELL;
const scope = self.registration.scope;
const prefix = 'komayomi-online-shell:' + scope + ':';
const cacheName = prefix + revision;
const files = new Map(Object.entries(integrity).map(([path, hash]) => [new URL(path, scope).href, hash]));
const entry = new URL('index.html', scope).href;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    // One atomic batch. A partial deployment, redirect or HTML fallback must not displace a working build.
    const requests = Array.from(files, ([url, hash]) => new Request(url, {
      cache: 'reload', mode: 'same-origin', redirect: 'error', credentials: 'omit', integrity: hash,
    }));
    try {
      await cache.addAll(requests);
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const route = url.origin + url.pathname;
  const key = request.mode === 'navigate' && (route === scope || route === entry) ? entry : url.href;
  if (!files.has(key)) return;

  // Serve HTML and its chunks from the same release, even while a new one waits.
  // Never add runtime responses, project data, downloads or external URLs to Cache Storage.
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(key, { ignoreVary: true })) || fetch(request);
  })());
});
