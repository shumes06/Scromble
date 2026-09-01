import { and, eq, isNull, sql } from 'drizzle-orm'
import type { Message } from '@scromble/shared'
import type { Db } from '../../db/client.js'
import { customEmoji, reactions } from '../../db/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import type { EventBus } from '../../lib/eventbus.js'
import { canPost, type Viewer } from '../channels/policy.js'
import { requireReadable } from '../channels/service.js'
import { loadMessage, touchMessage } from '../messages/service.js'

/** A `:name:` reaction has to name an emoji that exists, or it renders as raw text. */
async function assertEmojiExists(db: Db, emoji: string): Promise<void> {
  const custom = /^:([a-z0-9_-]+):$/.exec(emoji)
  if (!custom?.[1]) return

  const [row] = await db
    .select({ id: customEmoji.id })
    .from(customEmoji)
    .where(and(sql`lower(${customEmoji.name}) = ${custom[1]}`, isNull(customEmoji.deletedAt)))
    .limit(1)

  if (!row) throw notFound('No such emoji')
}

/**
 * One call, both directions: reacting again with the same emoji takes it back. A
 * separate remove route would let a double-tap land as two adds and leave the client
 * arguing with itself about which way the toggle now points.
 *
 * The write is to the reactions table; the message row is only re-stamped, which is what
 * puts this on the same delivery path as everything else (see touchMessage).
 */
export async function toggleReaction(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  messageId: string,
  emoji: string,
): Promise<Message> {
  const message = await loadMessage(db, messageId)
  if (!message) throw notFound('No such message')
  if (message.deletedAt) throw new AppError(409, 'message_deleted', 'That message was deleted')

  const { facts } = await requireReadable(db, viewer, message.channelId)
  // Reacting is talking: reading a public channel you have not joined does not entitle
  // you to leave a mark on it, and an archive is read-only for everyone.
  if (!canPost(viewer, facts)) {
    throw new AppError(
      facts.archived ? 409 : 403,
      facts.archived ? 'channel_archived' : 'forbidden',
      facts.archived ? 'This channel is archived' : 'Join the channel before reacting',
    )
  }

  await assertEmojiExists(db, emoji)

  const removed = await db
    .delete(reactions)
    .where(
      and(
        eq(reactions.messageId, messageId),
        eq(reactions.userId, viewer.id),
        eq(reactions.emoji, emoji),
      ),
    )
    .returning({ emoji: reactions.emoji })

  if (removed.length === 0) {
    // onConflictDoNothing so two taps racing each other land as one reaction, not an
    // error — the primary key is what makes "reacted once" true.
    await db
      .insert(reactions)
      .values({ messageId, userId: viewer.id, emoji })
      .onConflictDoNothing()
  }

  return touchMessage(db, bus, messageId)
}

/** Every reaction on a message, which the message payload already carries. */
export async function reactorsFor(db: Db, viewer: Viewer, messageId: string) {
  const message = await loadMessage(db, messageId)
  if (!message) throw notFound('No such message')
  await requireReadable(db, viewer, message.channelId)
  return message.reactions
}
