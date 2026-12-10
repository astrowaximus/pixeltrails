// No offline cache on purpose: every same-origin request goes to the network and is revalidated
// (cache: 'no-cache'), so a home screen install always runs the latest push. The service worker
// exists so Chrome installs the app as a full-screen web app.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (ev) => ev.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  ev.respondWith(fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }));
});
