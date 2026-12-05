/* SurgiPlan — service worker (gerado no build: __VERSION__)
 * 1. Funciona sem rede: guarda a aplicação em cache (os ficheiros com hash nunca mudam).
 * 2. Isolamento de origem: acrescenta COOP/COEP às respostas, o que permite à IA usar vários núcleos
 *    (SharedArrayBuffer) mesmo em alojamentos que não deixam configurar cabeçalhos (ex.: GitHub Pages).
 * Os exames do doente nunca passam por aqui: são lidos do disco diretamente pela página.
 */
const VERSION = '__VERSION__';
const CACHE = 'surgiplan-' + VERSION;
const PRECACHE = __PRECACHE__;

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => Promise.all(PRECACHE.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('surgiplan-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // PACS e outros servidores: diretamente
  const scope = new URL(self.registration.scope);
  if (!url.pathname.startsWith(scope.pathname)) return;
  const immutable = url.pathname.includes('/assets/');
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      if (immutable) {
        const hit = await cache.match(req);
        if (hit) return isolate(hit);
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone()).catch(() => {});
        return isolate(res);
      }
      // página e restantes: rede primeiro (atualizações), cache se não houver rede
      try {
        const res = await fetch(req);
        if (res.ok && !url.pathname.includes('/models/')) cache.put(req, res.clone()).catch(() => {});
        return isolate(res);
      } catch (err) {
        const hit = (await cache.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? await cache.match('./') || await cache.match('./index.html') : null);
        if (hit) return isolate(hit);
        throw err;
      }
    })(),
  );
});
