/**
 * The service worker exists for one reason: a browser will only deliver a push to one.
 *
 * It deliberately does nothing else — no caching, no offline shell. Those are Phase 9's
 * PWA work, and a stale cache is the fastest way to make a chat app look broken.
 */

self.addEventListener('push', (event) => {
  if (!event.data) return

  let payload
  try {
    payload = event.data.json()
  } catch {
    return
  }

  const title = payload.title || 'Scromble'
  event.waitUntil(
    self.registration.showNotification(title, {
      body: payload.body || '',
      // Collapses repeats from the same conversation rather than stacking a screenful.
      tag: `channel:${payload.channelSlug}`,
      renotify: true,
      data: { channelSlug: payload.channelSlug, messageId: payload.messageId },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const slug = event.notification.data && event.notification.data.channelSlug
  const target = slug ? `/c/${slug}` : '/'

  // Focus a tab that is already open rather than opening a second one.
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.includes(target) && 'focus' in client) return client.focus()
      }
      const existing = clients[0]
      if (existing) {
        return existing.navigate(target).then(() => existing.focus())
      }
      return self.clients.openWindow(target)
    }),
  )
})
