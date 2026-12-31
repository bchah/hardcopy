// Keeps a full copy of the app on the device. Always answers from that copy, so it never needs the network.
// A new version downloads in the background and takes over once every Hardcopy window is closed.
const CACHE = 'hardcopy-__VERSION__';
// Older copies answered test/ with the main app. When that page is open, take over at once and load the real one.
const inTest = (url) => new URL(url).pathname.startsWith(new URL('test/', self.registration.scope).pathname);
const testPages = async () => (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => inTest(c.url));
const FILES = ['./', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', (e) => e.waitUntil(
  caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(async () => { if ((await testPages()).length) await self.skipWaiting(); }),
));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('hardcopy-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
  for (const c of await testPages()) c.navigate(c.url).catch(() => {});
})()));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  if (inTest(e.request.url)) return; // the format test is not kept offline
  const key = e.request.mode === 'navigate' ? './' : e.request;
  e.respondWith(caches.open(CACHE).then((c) => c.match(key, { ignoreSearch: true })).then((r) => r || fetch(e.request)));
});
