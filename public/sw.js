self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data?.json() || {}; } catch { /* Use the generic fallback message. */ }
  const title = typeof payload.title === 'string' ? payload.title.slice(0, 80) : 'CareRecall reminder';
  const body = typeof payload.body === 'string' ? payload.body.slice(0, 140) : 'Open CareRecall to review your saved instructions.';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: '/care-recall-mark.svg',
    badge: '/care-recall-mark.svg',
    tag: typeof payload.tag === 'string' ? payload.tag.slice(0, 100) : 'carerecall-reminder',
    renotify: false,
    data: { url: '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) return client.focus();
    }
    return self.clients.openWindow('/');
  })());
});
