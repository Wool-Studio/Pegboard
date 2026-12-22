// Minimal service worker: cache the app shell so the landing page loads
// instantly and works offline (node data still requires the node to be up).
const SHELL = [
  './',
  './index.html',
  './console.html',
  './style.css',
  './store.js',
  './api.js',
  './app.js',
  './qrcode.js',
  './manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open('pegboard-v1').then((cache) => cache.addAll(SHELL)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== 'pegboard-v1').map((k) => caches.delete(k)))
    )
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Never cache node API calls — they must stay live.
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(
    caches.match(event.request).then((hit) => hit || fetch(event.request).catch(() => hit))
  );
});
