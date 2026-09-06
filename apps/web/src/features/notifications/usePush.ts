import { useCallback, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import * as api from '../../lib/api.js'

/**
 * VAPID keys arrive base64url; the Push API wants raw bytes, backed by a plain
 * ArrayBuffer rather than whatever `from` decides to allocate.
 */
function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
  const binary = atob(padded.replace(/-/g, '+').replace(/_/g, '/'))

  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export type PushStatus = 'unsupported' | 'unconfigured' | 'off' | 'on' | 'denied'

/**
 * Web Push, which needs three things to line up: a service worker, permission, and a
 * subscription the server knows about.
 *
 * Every step can fail for reasons that are nobody's fault — a browser without the API, a
 * deployment with no VAPID keys, a person who said no — so each of those is a state rather
 * than an error. The app works without any of it; notifications are the part that stops.
 */
export function usePush() {
  const supported =
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window

  const config = useQuery({
    queryKey: ['push-config'],
    queryFn: api.fetchPushConfig,
    enabled: supported,
  })

  const [status, setStatus] = useState<PushStatus>('off')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!supported) return setStatus('unsupported')
    if (config.data && config.data.publicKey === null) return setStatus('unconfigured')
    if (Notification.permission === 'denied') return setStatus('denied')

    void navigator.serviceWorker
      .getRegistration()
      .then((registration) => registration?.pushManager.getSubscription())
      .then((subscription) => setStatus(subscription ? 'on' : 'off'))
      .catch(() => setStatus('off'))
  }, [supported, config.data])

  const enable = useCallback(async () => {
    setError(null)
    const publicKey = config.data?.publicKey
    if (!publicKey) return

    try {
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') {
        setStatus(permission === 'denied' ? 'denied' : 'off')
        return
      }

      const registration = await navigator.serviceWorker.register('/sw.js')
      // Only a subscription that carries the keys is any use; the server needs both to
      // encrypt for this browser.
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      })

      const json = subscription.toJSON()
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error('subscription is missing its keys')
      }

      await api.subscribeToPush({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      })
      setStatus('on')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not turn notifications on')
      setStatus('off')
    }
  }, [config.data])

  const disable = useCallback(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    const subscription = await registration?.pushManager.getSubscription()
    if (!subscription) return setStatus('off')

    // Told the server first: an endpoint it keeps pushing to after the browser has
    // dropped it is the one failure mode worth avoiding here.
    await api.unsubscribeFromPush(subscription.endpoint).catch(() => undefined)
    await subscription.unsubscribe()
    setStatus('off')
  }, [])

  return { status, error, enable, disable }
}
