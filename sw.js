// === MODIFICADO: Incrementamos versión para forzar actualización en móviles ===
const CACHE_NAME = 'metrologia-v7';
// ============================================================================

const assets = [
  './',
  './index.html',
  './app.js',
  './mapa.js',
  './datos.js',
  'https://izbjauurioyavlpmbgzy.supabase.co/storage/v1/object/public/assets/layo240725.png',
  // === NUEVO: Librería del escáner QR para que funcione 100% offline ===
  'https://unpkg.com/html5-qrcode'
  // =====================================================================
];

// Instalar el Service Worker y cachear archivos
self.addEventListener('install', event => {
  // === NUEVO: Activa el nuevo SW inmediatamente sin esperar a cerrar pestañas ===
  self.skipWaiting();
  // =============================================================================
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(assets);
    })
  );
});

// === NUEVO: Eliminar cachés anteriores (ej. metrologia-v6) al activarse ===
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => {
      return Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
      );
    })
  );
});
// ==========================================================================

// Estrategia: Primero buscar en Cache, si no, ir a la Red
self.addEventListener('fetch', event => {
  event.respondWith(
    caches.match(event.request).then(response => {
      return response || fetch(event.request);
    })
  );
});