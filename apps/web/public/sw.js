// Guarda o app e os pedaços do mapa já vistos: na segunda vez abre rápido e funciona sem internet.
const CACHE = 'sinaleira-2'
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n.startsWith('sinaleira-') && n !== CACHE).map((n) => caches.delete(n)))).then(() => self.clients.claim())))
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url)
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.href.startsWith(self.registration.scope) || u.pathname.includes('/v1/')) return
  const save = (r) => {
    if (r.ok) {
      const copy = r.clone()
      caches.open(CACHE).then((c) => c.put(e.request, copy))
    }
    return r
  }
  // Nome com código muda quando o conteúdo muda: o que está guardado vale para sempre.
  const fixed = u.pathname.includes('/assets/') || u.searchParams.has('v')
  if (fixed) e.respondWith(caches.match(e.request).then((hit) => hit ?? fetch(e.request).then(save)))
  else e.respondWith(fetch(e.request).then(save).catch(() => caches.match(e.request)))
})
