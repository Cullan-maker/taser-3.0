const CACHE_NAME = 'taser7-tactical-v20';

// Relativa resurser för full kompatibilitet med GitHub Pages undermappar
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './vr.html',
  './manifest.json',
  './sw.js',
  './service-worker.js',
  './ue_mannequin_retopology.glb',
  './js/app.js',
  './js/fsm.js',
  './js/audio.js',
  './js/ballistics.js',
  './js/scene.js',
  './js/xr.js',
  './js/pwa.js',
  './js/voice.js',
  './js/pose.js',
  './js/vr.js',
  './js/mobile-launcher.js',
  './js/tactile-input.js',
  './js/lifecycle.js',
  './js/taser7-model.js',
  './icons/icon-192x192.png',
  './icons/icon-512x512.png',
  './icons/icon-maskable-512x512.png',
  './icons/apple-touch-icon.png',
  './icons/icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      console.log('[TASER 7 SW] Cachar app-skal och taktiska resurser (v20)...');
      await Promise.allSettled(
        PRECACHE_ASSETS.map((asset) =>
          cache.add(asset).catch((err) => {
            console.warn(`[TASER 7 SW] Kunde inte förhandscacha ${asset}:`, err.message);
          })
        )
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => {
          console.log('[TASER 7 SW] Rensar gammal cache:', key);
          return caches.delete(key);
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Chrome PWA-krav: fetch-lyssnare som hanterar nätverksanrop
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const isCodeAsset = req.mode === 'navigate' ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.html');

  // 1. För HTML/JS/CSS: Network-first med offline-fallback så uppdateringar alltid slår igenom direkt
  if (isCodeAsset) {
    event.respondWith(
      fetch(req)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return networkResponse;
        })
        .catch(() => {
          return caches.match(req, { ignoreSearch: true })
            .then((cached) => cached || (req.mode === 'navigate'
              ? caches.match('./index.html').then((fallback) => fallback || caches.match('./'))
              : undefined));
        })
    );
    return;
  }

  // 2. För tunga binära filer (3D-modell, ikoner, audio): Cache-first med nätverksfallback
  event.respondWith(
    caches.match(req).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }

      return fetch(req)
        .then((networkResponse) => {
          if (!networkResponse || networkResponse.status !== 200) {
            return networkResponse;
          }
          const copy = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          return networkResponse;
        })
        .catch((err) => {
          console.warn('[TASER 7 SW] Nätverksfel vid hämtning av:', req.url, err);
        });
    })
  );
});
