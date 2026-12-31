const BUILD = 'a8fc5a3da3063e44';
const SHELL = {"index.html":"64311dabfd47abb6","manifest.webmanifest":"e70c3a778a755a70","assets/ui/apple-touch-icon.png":"0ca8c573264371f5","assets/ui/icon-192.png":"22b783f7e3d2d961","assets/ui/icon-512.png":"9996d73d12df0e3a","assets/ui/sumi-brush.woff2":"59cdcb3fe0d0aa0f","assets/ui/sumi-text.woff2":"73d7c481bac4ef68","assets/ui/ui_brush_cursor.png":"dac53374ee9b38e1","assets/ui/ui_scroll_emblem.png":"406e7d218a16ba4d"}; // path: hash of the file
const AUDIO_VERSION = '2.0.0';
const SHELL_CACHE = `sumigiri-shell-${BUILD}`;
const AUDIO_CACHE = 'sumigiri-audio';
const BUILT = Object.keys(SHELL).length > 0;

const urlOf = (path) => new URL(path, self.registration.scope).href;
const isAudio = (url) => url.pathname.includes('/assets/audio/');

async function fetchChecked(path, hash) {
  const res = await fetch(`${urlOf(path)}?h=${hash}`, { cache: 'reload' });
  if (!res.ok) throw new Error(path);
  const body = await res.arrayBuffer();
  const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', body))].map((b) => b.toString(16).padStart(2, '0')).join('');
  // Right after a release the host can still send an old file. Fail here and the next check tries again.
  if (!sum.startsWith(hash)) throw new Error(`${path} is not from this release`);
  return new Response(body, { headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/octet-stream' } });
}

self.addEventListener('install', (event) => {
  if (!BUILT) { self.skipWaiting(); return; }
  event.waitUntil((async () => {
    const files = await Promise.all(Object.entries(SHELL).map(async ([path, hash]) => [urlOf(path), await fetchChecked(path, hash)]));
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(files.map(([url, res]) => cache.put(url, res)));
    await self.skipWaiting();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'build') event.ports[0]?.postMessage(BUILD);
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Other games share this origin: only touch our own caches
    const ours = (await caches.keys()).filter((k) => k.startsWith('sumigiri-'));
    if (!BUILT) {
      await Promise.all(ours.map((k) => caches.delete(k)));
      await self.registration.unregister();
      return;
    }
    // v0.44 and older kept sounds in 'sumigiri-v1': move them so nobody downloads the music twice
    try {
      const current = (req) => isAudio(new URL(req.url)) && new URL(req.url).searchParams.get('v') === AUDIO_VERSION;
      const audio = await caches.open(AUDIO_CACHE);
      for (const req of await audio.keys()) if (!current(req)) await audio.delete(req);
      if (ours.includes('sumigiri-v1')) {
        const old = await caches.open('sumigiri-v1');
        for (const req of await old.keys()) {
          if (current(req)) await audio.put(req, await old.match(req));
          await old.delete(req); // one at a time, so a nearly full phone does not hold two copies
        }
      }
    } catch (e) {} // sounds can download again, the steps below must run
    await Promise.all(ours.filter((k) => k !== SHELL_CACHE && k !== AUDIO_CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (!BUILT || req.method !== 'GET' || url.origin !== self.location.origin) return;

  if (isAudio(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(AUDIO_CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.status === 200) event.waitUntil(cache.put(req, res.clone()).catch(() => {}));
      return res;
    })());
    return;
  }

  const scope = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scope)) return;
  const path = url.pathname.slice(scope.length) || 'index.html';
  if (!SHELL[path]) return;
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const hit = await cache.match(urlOf(path));
    if (hit) return hit;
    // The phone cleared our files: put them back, or look for a newer release if this one is no longer online
    try {
      const res = await fetchChecked(path, SHELL[path]);
      event.waitUntil(cache.put(urlOf(path), res.clone()).catch(() => {}));
      return res;
    } catch (e) {
      event.waitUntil(self.registration.update().catch(() => {}));
      return fetch(req);
    }
  })());
});
