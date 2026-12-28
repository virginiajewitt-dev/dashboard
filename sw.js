/* sw.js — service worker for Virginia's Dashboard.
   Its only job is to show push notifications and open the dashboard when one is tapped.
   No caching, no keys, no personal data. Everything it shows is sent, encrypted,
   by the Cloudflare helper at the moment it arrives. */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; }
  catch (e) { d = { body: event.data ? event.data.text() : '' }; }
  const title = String(d.title || 'Dashboard');
  const tag = String(d.tag || 'dashboard');
  event.waitUntil(self.registration.showNotification(title, {
    body: String(d.body || ''),
    tag,
    renotify: true,
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    data: { url: String(d.url || '#home') }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const hash = (event.notification.data && event.notification.data.url) || '#home';
  const base = new URL('./', self.registration.scope).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of wins) {
      if (c.url.startsWith(base)) {
        try { await c.focus(); } catch (e) {}
        try { c.postMessage({ goTo: hash }); } catch (e) {}
        return;
      }
    }
    await self.clients.openWindow(base + hash);
  })());
});

/* If the browser rotates this device's subscription, the dashboard re-registers
   the new one the next time it is opened. */
self.addEventListener('pushsubscriptionchange', () => {});
