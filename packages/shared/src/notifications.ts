import { z } from 'zod'

/**
 * A browser's push address, exactly as the Push API hands it over. The endpoint is the
 * identity: a browser that re-subscribes must update its row rather than add a second.
 */
export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(200) }),
})
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>

/** Null when the server has no VAPID keys, which disables push rather than breaking it. */
export const pushConfigResponseSchema = z.object({ publicKey: z.string().nullable() })

/**
 * What arrives on the lock screen. Small on purpose: a push is a nudge to open the app,
 * and the message body it names may well have been edited or deleted by the time anyone
 * reads it.
 */
export const pushPayloadSchema = z.object({
  title: z.string(),
  body: z.string(),
  channelSlug: z.string(),
  messageId: z.string().uuid(),
})
export type PushPayload = z.infer<typeof pushPayloadSchema>

/**
 * Why a message was worth notifying about. Mute suppresses `message` and nothing else —
 * a mention or a DM still gets through, which is the difference between "I am not
 * reading this room" and "do not contact me".
 */
export const notifyReasonSchema = z.enum(['mention', 'direct', 'message'])
export type NotifyReason = z.infer<typeof notifyReasonSchema>
