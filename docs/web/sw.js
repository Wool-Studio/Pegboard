// Minimal service worker: cache the app shell so the landing page loads
// instantly and works offline (node data still requires the node to be up).
const CACHE = 'pegboard-v2';
const SHELL = [
  './',
  './index.html',
  './console.html',
  './style.css',
  './store.js',
  './keyboard.js',
  './api.js',
  './app.js',
  './qrcode.js',
  './manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      caches.keys().then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
      ),
      // Take control of open pages immediately so the new fetch strategy applies.
      self.clients.claim(),
    ])
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Never cache node API calls — they must stay live.
  if (url.pathname.startsWith('/api/')) return;
  // Network-first for the app shell: always try the network so updates land,
  // fall back to the cache when offline.
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.ok && event.request.method === 'GET') {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
