// ALWAYS CHANGE THIS VERSION WHEN YOU UPDATE YOUR HTML OR JS (e.g., mg-store-v2, v3)
const CACHE_NAME = 'mg-store-v3'; 

const FILES_TO_CACHE = [
  '/MG_ROUTINE_TEST_SMART_APP.html',
  '/MG_LOGO_WITH_NAME-removebg-preview.png',
  '/manifest.json'
];

self.addEventListener('install', (e) => {
  self.skipWaiting(); // Installs updates immediately
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(FILES_TO_CACHE);
    })
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keyList) => {
      return Promise.all(keyList.map((key) => {
        if (key !== CACHE_NAME) {
          return caches.delete(key); // Clears out old versions
        }
      }));
    })
  );
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (e) => {
  e.respondWith(
    caches.match(e.request).then((response) => {
      return response || fetch(e.request);
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = data.url || '/smart_quotation_pro_test.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url && client.url.includes('smart_quotation_pro')) {
          client.focus();
          if (data.quoteId) {
            client.postMessage({ type: 'MG_NOTIF_CLICK', quoteId: data.quoteId, notifType: data.notifType || '', notifId: data.notifId || '' });
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
