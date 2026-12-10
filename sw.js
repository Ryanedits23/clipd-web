// clipd web: works offline once opened. App files: network first, cache as fallback.
// Big files that never change between versions (models, wasm, fonts) are served from the cache first.
const CACHE = 'clipd-1.9.14-b1cc02fbac';
const STATIC = /\/(vendor|fonts|icons)\//;
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', 'index.html', 'styles.css', 'mobile.css', 'web.css']))); self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE && k.startsWith('clipd-')) {
    // keep the big model files from older versions: copy them over instead of downloading again
    const old = await caches.open(k), now = await caches.open(CACHE);
    for (const req of await old.keys()) if (STATIC.test(new URL(req.url).pathname)) await now.put(req, await old.match(req));
    await caches.delete(k);
  }
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname.endsWith('/version.json') || e.request.headers.has('range')) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    if (STATIC.test(u.pathname)) {
      const hit = await c.match(e.request);
      if (hit) return hit;
    }
    try {
      // always ask the server (it answers 304 when nothing changed), so a new version shows on the next open
      const r = await fetch(e.request.mode === 'navigate' ? new Request(u.href, { cache: 'no-cache', credentials: 'same-origin' }) : new Request(e.request, { cache: 'no-cache' }));
      if (r.ok && r.type === 'basic') c.put(e.request, r.clone());
      return r;
    } catch {
      return (await c.match(e.request)) || (e.request.mode === 'navigate' ? c.match('index.html') : Response.error());
    }
  })());
});
