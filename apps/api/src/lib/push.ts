import webpush from 'web-push'
import type { PushPayload } from '@scromble/shared'

export type PushTarget = {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/** Told apart because a gone endpoint is deleted and a failed one is only logged. */
export type PushResult = { ok: true } | { ok: false; gone: boolean; error: unknown }

/**
 * Sending is behind an interface for one reason: whether a notification *should* go out
 * is the interesting logic, and it is decided by mute, mentions and presence — none of
 * which needs a real push service to test. A recording implementation lets those rules
 * be asserted precisely; this one does the actual encryption.
 */
export interface PushSender {
  readonly publicKey: string | null
  send(target: PushTarget, payload: PushPayload): Promise<PushResult>
}

/** Push is simply off without keys, rather than a startup failure or a silent throw. */
export class DisabledPushSender implements PushSender {
  readonly publicKey = null
  async send(): Promise<PushResult> {
    return { ok: false, gone: false, error: new Error('push is not configured') }
  }
}

export class WebPushSender implements PushSender {
  constructor(
    readonly publicKey: string,
    privateKey: string,
    subject: string,
  ) {
    webpush.setVapidDetails(subject, publicKey, privateKey)
  }

  async send(target: PushTarget, payload: PushPayload): Promise<PushResult> {
    try {
      await webpush.sendNotification(
        { endpoint: target.endpoint, keys: target.keys },
        JSON.stringify(payload),
        { TTL: 60 * 60 },
      )
      return { ok: true }
    } catch (err) {
      // 404 and 410 mean the browser has thrown this subscription away; anything else
      // may well work next time and must not cost someone their subscription.
      const status = (err as { statusCode?: number }).statusCode
      return { ok: false, gone: status === 404 || status === 410, error: err }
    }
  }
}

export function createPushSender(env: {
  VAPID_PUBLIC_KEY?: string
  VAPID_PRIVATE_KEY?: string
  VAPID_SUBJECT: string
}): PushSender {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return new DisabledPushSender()
  return new WebPushSender(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY, env.VAPID_SUBJECT)
}
