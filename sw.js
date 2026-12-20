// Offline cache for the app shell only. It never touches your data (that is in IndexedDB).
// App files are served network-first (bypassing the browser HTTP cache), so a normal reload always gets
// the latest deploy. The cache is only the offline fallback. VERSION no longer needs bumping per deploy.

const VERSION = 'lf-v14';

const SHELL = [
  './', './index.html', './manifest.webmanifest', './css/styles.css',
  './js/app.js', './js/analysis.js', './js/categories.js', './js/charts.js', './js/csv.js',
  './js/holdings-import.js', './js/housing.js', './js/import.js', './js/plan.js', './js/plan-view.js', './js/projection.js', './js/recurring.js', './js/retirement.js', './js/health.js', './js/social-security.js', './js/pages.js', './js/store.js', './js/timeline.js', './js/timeline-view.js', './js/transfers.js', './js/util.js', './js/wf.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];

// If the network does not answer quickly, fall back to the cached copy instead of hanging.
const NETWORK_TIMEOUT_MS = 4000;

function fresh(request) {
  // cache: 'no-cache' revalidates with the server, skipping GitHub Pages' 10 minute max-age.
  const net = fetch(request, { cache: 'no-cache' });
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT_MS));
  return Promise.race([net, timeout]);
}

async function networkFirst(request) {
  const cache = await caches.open(VERSION);
  try {
    const res = await fresh(request);
    if (res && res.ok) cache.put(request, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('install', (e) => {
  // Precache with revalidation so the offline copy is never an old HTTP-cached file.
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(networkFirst(e.request));
});
