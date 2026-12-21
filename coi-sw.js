/**
 * Cross-origin isolation for the Host page on static hosting (GitHub Pages can't set headers).
 * This service worker adds COOP/COEP headers to the site's own responses, which lets the browser
 * use several CPU threads for the Kokoro announcer voice (SharedArrayBuffer). It caches nothing.
 * Cross-origin requests are left alone; COEP "credentialless" lets them load without CORP headers.
 * Registered only by host/index.html, and only in Chromium and Firefox (Safari lacks credentialless).
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  if (new URL(req.url).origin !== self.location.origin) return; // only our own files need the headers
  e.respondWith(fetch(req).then((res) => {
    if (res.status === 0 || res.type === 'opaque') return res;
    const headers = new Headers(res.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }).catch(() => fetch(req)));
});
