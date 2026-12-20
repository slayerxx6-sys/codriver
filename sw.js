/* Codriver service worker: app shell offline, everything live data straight from the network */
const CACHE = 'codriver-v36';
const SHELL = ['./', 'index.html', 'app.js', 'core.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/apple-touch-icon.png', 'theme-nav.css', 'icons/arrow.png', 'rec.js', 'chibi.js', 'chibi/idle.webp', 'chibi/right.webp', 'chibi/straight.webp', 'chibi/uturn.webp', 'chibi/corner.webp', 'chibi/brake.webp', 'chibi/sharp.webp', 'chibi/speeding.webp', 'chibi/arrived.webp', 'chibi/thinking.webp', 'chibi/resting.webp', 'chibi/serious.webp'];
const LIBS = ['https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js', 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).then(() => c.addAll(LIBS).catch(() => {}))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const shell = url.origin === location.origin || url.hostname === 'unpkg.com';
  if (!shell) return; // maps, routing, weather, AI: always live
  // network first so updates land straight away, cache as fallback for tunnels and dead spots
  e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
});
