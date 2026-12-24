/* HotelServe — service worker фоновых push-уведомлений (FCM, compat).
   Проект hotelprod-e895b. Ключи берём из общего firebase-config.js (публичные). */
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js');
importScripts('firebase-config.js'); // задаёт firebaseConfig

firebase.initializeApp(firebaseConfig);
const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const n = (payload && payload.notification) || {};
  self.registration.showNotification(n.title || 'HotelService', {
    body: n.body || '',
    icon: 'icon.svg',
    data: (payload && payload.data) || {}
  });
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    clients.matchAll({ type: 'window' }).then((ws) => (ws.length ? ws[0].focus() : clients.openWindow('.')))
  );
});
