// Offline app shell, cache-first. A new version installs in the background and waits until
// the page asks it to take over (the "Update now" button).
const VERSION = 'v1.3.0';
const CACHE = `card-vault-${VERSION}`;
const SHELL = [
  '/', '/index.html', '/app.css', '/manifest.webmanifest',
  '/js/app.js', '/js/crypto.js', '/js/store.js', '/js/model.js', '/js/giftparse.js', '/js/ics.js', '/js/barcode.js', '/js/vendor/qrcode.js',
  '/icons/icon.svg', '/icons/icon-180.png', '/icons/icon-192.png', '/icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('message', (e) => { if (e.data?.type === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(caches.match('/index.html').then((r) => r || fetch(e.request)));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request)));
});
