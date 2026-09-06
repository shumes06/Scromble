import { and, eq, inArray } from 'drizzle-orm'
import type { Message, PushPayload, PushSubscriptionInput } from '@scromble/shared'
import type { Db } from '../../db/client.js'
import { channels, pushSubscriptions } from '../../db/schema.js'
import type { EventBus } from '../../lib/eventbus.js'
import type { PresenceStore } from '../../lib/presence.js'
import type { PushSender } from '../../lib/push.js'
import { notifiableMembers } from '../channels/service.js'
import { unreadChanged } from '../channels/events.js'
import { mentionsFor } from '../mentions/service.js'
import { decideNotifications, shouldPush, type Notification } from './decide.js'

export type NotifyDeps = {
  db: Db
  bus: EventBus
  presence: PresenceStore
  push: PushSender
  log: { warn: (o: object, m: string) => void }
}

// --- Subscriptions -----------------------------------------------------------

/**
 * The endpoint is the identity. A browser that re-subscribes — after a permission
 * change, a reinstall, a key rotation — must update its row rather than accumulate
 * dead ones, and the unique index is what makes that true rather than hoped for.
 */
export async function saveSubscription(
  db: Db,
  userId: string,
  input: PushSubscriptionInput,
): Promise<void> {
  await db
    .insert(pushSubscriptions)
    .values({
      userId,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        lastSeenAt: new Date(),
      },
    })
}

export async function deleteSubscription(db: Db, userId: string, endpoint: string): Promise<void> {
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
}

// --- Dispatch ----------------------------------------------------------------

/**
 * Runs after the send, never during it, for the same reason unfurling does: a message must
 * not wait on a push service in another country. The caller runs it through
 * `app.background` so it is still tracked — failures cost a notification, not a message.
 */
export async function notifyForMessage(deps: NotifyDeps, message: Message): Promise<void> {
  const { db, bus, presence, push } = deps

  const [channel] = await db
    .select({ kind: channels.kind, slug: channels.slug, name: channels.name })
    .from(channels)
    .where(eq(channels.id, message.channelId))
    .limit(1)
  if (!channel) return

  const [recipients, mentions] = await Promise.all([
    notifiableMembers(db, message.channelId),
    mentionsFor(db, message.id),
  ])

  const notifications = decideNotifications({
    authorId: message.authorId,
    channelKind: channel.kind,
    mentions,
    recipients,
    onlineUserIds: new Set(presence.present().map((p) => p.userId)),
  })

  // Badges first. They are derived from last_read_message_id, so this only says "look
  // again" — and it goes out whether or not a push does, because a muted channel still
  // badges a mention.
  for (const notification of notifications) {
    bus.publish(unreadChanged(notification.userId, message.channelId))
  }

  if (!push.publicKey) return

  const pushable = notifications.filter((n) =>
    shouldPush(n, presence.stateOf(n.userId) === 'online'),
  )
  if (pushable.length === 0) return

  await Promise.all(
    pushable.map((notification) =>
      pushTo(deps, notification, payloadFor(channel, message, notification)),
    ),
  )
}

function payloadFor(
  channel: { kind: string; slug: string; name: string },
  message: Message,
  notification: Notification,
): PushPayload {
  const where = notification.reason === 'direct' ? message.authorDisplayName : `#${channel.name}`
  const prefix = notification.reason === 'mention' ? 'mentioned you in ' : ''

  return {
    title: `${prefix}${where}`.trim(),
    // Short on purpose: by the time anyone reads this the message may have been edited
    // or deleted, and the payload is a nudge to open the app rather than a copy of it.
    body: (message.body ?? 'sent an attachment').slice(0, 140),
    channelSlug: channel.slug,
    messageId: message.id,
  }
}

async function pushTo(
  deps: NotifyDeps,
  notification: Notification,
  payload: PushPayload,
): Promise<void> {
  const targets = await deps.db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, notification.userId))

  const gone: string[] = []
  await Promise.all(
    targets.map(async (target) => {
      const result = await deps.push.send(
        { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
        payload,
      )
      if (result.ok) return
      // A gone endpoint is not a failure to retry — the browser has thrown it away, and
      // keeping it means pushing into the void forever.
      if (result.gone) gone.push(target.endpoint)
      else deps.log.warn({ err: result.error, userId: notification.userId }, 'push failed')
    }),
  )

  if (gone.length > 0) {
    await deps.db.delete(pushSubscriptions).where(inArray(pushSubscriptions.endpoint, gone))
  }
}
