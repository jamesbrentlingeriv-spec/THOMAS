// Service Worker for Sage's Sodor Railway Adventure PWA
// Pre-caches app shell, 3D Thomas GLB, Whistle MP3, all 14 Voice MP3s & caches Three.js CDN modules for full offline play!

const CACHE_NAME = 'sodor-railway-pwa-v1';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/main.js',
  './js/world.js',
  './js/train.js',
  './js/sage.js',
  './js/audio.js',
  './thomas.glb',
  './whistle.mp3',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './voices/best_driver.mp3',
  './voices/board_welcome.mp3',
  './voices/exit_bye.mp3',
  './voices/hello_how_are_you.mp3',
  './voices/how_are_you_doing.mp3',
  './voices/lets_go_sage.mp3',
  './voices/peep_peep_hi.mp3',
  './voices/race_down_line.mp3',
  './voices/really_useful.mp3',
  './voices/splendid_day.mp3',
  './voices/stop_bridge.mp3',
  './voices/stop_depot.mp3',
  './voices/stop_docks.mp3',
  './voices/stop_station.mp3',
  // Core Three.js CDN modules so 3D rendering works 100% offline too
  'https://cdn.jsdelivr.net/npm/three@0.164.1/build/three.module.js',
  'https://cdn.jsdelivr.net/npm/three@0.164.1/examples/jsm/loaders/GLTFLoader.js',
  'https://cdn.jsdelivr.net/npm/three@0.164.1/examples/jsm/controls/PointerLockControls.js',
  'https://cdn.jsdelivr.net/npm/three@0.164.1/examples/jsm/utils/BufferGeometryUtils.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // Cache each asset resiliently so a single optional URL never aborts installation
      await Promise.allSettled(
        PRECACHE_ASSETS.map((url) =>
          cache.add(url).catch((err) => console.warn('[SW] Precache skipped:', url, err))
        )
      );
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isSameOrigin = url.origin === self.location.origin;
  const isThreeCDN = url.hostname === 'cdn.jsdelivr.net';

  if (!isSameOrigin && !isThreeCDN) return;

  // Navigation / HTML: Network-first with instant offline cache fallback
  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(
      fetch(request)
        .then((networkRes) => {
          const copy = networkRes.clone();
          caches.open(CACHE_NAME).then((c) => c.put('./index.html', copy));
          return networkRes;
        })
        .catch(() => caches.match('./index.html') || caches.match('./'))
    );
    return;
  }

  // Static assets (.glb, .mp3, .js, .css, .png, Three.js CDN): Cache-first + background refresh (Stale-While-Revalidate)
  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((c) => c.put(request, copy));
          }
          return networkRes;
        })
        .catch(() => cached);

      return cached || fetchPromise;
    })
  );
});
