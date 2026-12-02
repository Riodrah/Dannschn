// Offline-Unterstützung: Netzwerk zuerst, sonst aus dem Cache.
const CACHE = 'dannschn-v19';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'icon-maskable-512.png', 'apple-touch-icon.png', 'favicon-32.png'];
// Pixelschriften und Mehrspieler-Bibliothek gleich mit speichern (klappt nur online – Fehler werden ignoriert)
const EXTRA = [
  'https://fonts.googleapis.com/css2?family=Press+Start+2P&family=VT323&display=swap',
  'https://cdn.jsdelivr.net/npm/trystero@0.22.0/src/nostr.js/+esm',
  'https://cdn.jsdelivr.net/npm/@noble/secp256k1@3.0.0/+esm'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES).then(() =>
    Promise.all(EXTRA.map(u => fetch(u).then(r => r.ok && c.put(u, r)).catch(() => {})))
  )));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
