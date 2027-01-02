// ALWAYS CHANGE THIS VERSION WHEN YOU UPDATE YOUR HTML OR JS (e.g., mg-store-v2, v3, v4, v5)
const CACHE_NAME = 'mg-store-v6';

const FILES_TO_CACHE = [
  '/MG_LOGO_WITH_NAME-removebg-preview.png',
  '/manifest.json'
];

self.addEventListener('install', (e) => {
  self.skipWaiting(); // Installs updates immediately
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      // Cache each asset individually so a single 404 can never abort SW installation
      return Promise.allSettled(
        FILES_TO_CACHE.map((url) =>
          cache.add(url).catch(() => {})
        )
      );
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
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  try {
    if (new URL(e.request.url).origin !== self.location.origin) return;
  } catch (_) {
    return;
  }
  e.respondWith(
    caches.match(e.request).then((response) => {
      return response || fetch(e.request);
    })
  );
});

// Universal Cloud Web Push handler — wakes minimized/closed PC & Mobile apps for ALL MG Transformer ERP tools
self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch (_) {
      payload = { title: 'MG Transformer ERP', body: event.data.text() };
    }
  }

  const title = payload.title || 'MG Transformer ERP';
  const body = payload.body || 'You have a new ERP update.';
  const targetUrl = payload.url || '/smart_quotation_pro_test.html';
  const notifData = Object.assign(
    {
      url: targetUrl,
      appName: payload.appName || 'MG Transformer ERP',
      eventType: payload.eventType || 'erp_alert'
    },
    payload.data && typeof payload.data === 'object' ? payload.data : {}
  );

  const options = {
    body,
    icon: payload.icon || '/MG_LOGO_WITH_NAME-removebg-preview.png',
    badge: payload.badge || '/MG_LOGO_WITH_NAME-removebg-preview.png',
    tag: payload.tag || ('mg-erp-' + Date.now()),
    renotify: true,
    requireInteraction: true,
    silent: false,
    vibrate: [220, 100, 220, 100, 320],
    timestamp: Date.now(),
    data: notifData
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = data.url || '/smart_quotation_pro_test.html';
  const targetPath = targetUrl.split('?')[0].split('#')[0];

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url && targetPath && client.url.includes(targetPath)) {
          client.focus();
          client.postMessage({
            type: 'MG_NOTIF_CLICK',
            quoteId: data.quoteId || '',
            notifType: data.notifType || data.eventType || '',
            notifId: data.notifId || '',
            data
          });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
