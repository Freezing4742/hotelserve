// HotelServe SW — network-first, чтобы обновления всегда были свежими (прототип в активной разработке).
// Исключение — фото отеля из Supabase Storage (бакет hotel-photos): имя файла = хэш содержимого, файл не меняется →
// cache-first в отдельном кэше (не чистится при смене версии CACHE).
const CACHE = 'hotelserve-v4';
const PHOTO_CACHE = 'hotel-photos-v1';
const PHOTO_RE = /\/storage\/v1\/object\/public\/hotel-photos\//;
self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE && k !== PHOTO_CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  if (PHOTO_RE.test(e.request.url)) {
    e.respondWith((async () => {
      const c = await caches.open(PHOTO_CACHE);
      const hit = await c.match(e.request);
      if (hit) return hit;
      const fresh = await fetch(e.request);
      if (fresh && (fresh.ok || fresh.type === 'opaque')) c.put(e.request, fresh.clone());
      return fresh;
    })());
    return;
  }
  e.respondWith((async () => {
    try {
      const fresh = await fetch(e.request, { cache: 'no-store' });
      const c = await caches.open(CACHE);
      c.put(e.request, fresh.clone());
      return fresh;
    } catch (err) {
      const cached = await caches.match(e.request);
      if (cached) return cached;
      throw err;
    }
  })());
});
