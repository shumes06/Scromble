import { and, asc, desc, eq, gt, lt, sql } from 'drizzle-orm'
import type { Message, MessageChanges, MessagePage, SendMessageRequest } from '@scromble/shared'
import type { Db, DbOrTx, Tx } from '../../db/client.js'
import { channels, messages, users } from '../../db/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import type { EventBus } from '../../lib/eventbus.js'
import { requireReadable } from '../channels/service.js'
import { canPost, type Viewer } from '../channels/policy.js'
import { messageCreated, messageDeleted, messageUpdated } from './events.js'

const columns = {
  id: messages.id,
  channelId: messages.channelId,
  authorId: messages.authorId,
  authorHandle: users.handle,
  authorDisplayName: users.displayName,
  body: messages.body,
  seq: messages.seq,
  rev: messages.rev,
  clientMsgId: messages.clientMsgId,
  createdAt: messages.createdAt,
  editedAt: messages.editedAt,
  deletedAt: messages.deletedAt,
}

const selectMessages = (db: DbOrTx) =>
  db.select(columns).from(messages).innerJoin(users, eq(users.id, messages.authorId))

/** Inferred from the query rather than restated, so the two cannot drift apart. */
type MessageSelection = Awaited<ReturnType<typeof selectMessages>>[number]

function toMessage(row: MessageSelection): Message {
  return {
    id: row.id,
    channelId: row.channelId,
    authorId: row.authorId,
    authorHandle: row.authorHandle,
    authorDisplayName: row.authorDisplayName,
    // The row keeps its body; a deleted message just stops serving one.
    body: row.deletedAt ? null : row.body,
    seq: row.seq,
    rev: row.rev,
    clientMsgId: row.clientMsgId,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
  }
}

/**
 * Takes a transaction handle deliberately. Reading a just-written row back through the
 * pool instead would use a different connection, which either cannot see the row yet or
 * — worse, for an update — quietly returns the version from before the write.
 */
async function loadMessage(db: DbOrTx, id: string): Promise<Message | undefined> {
  const rows = await selectMessages(db).where(eq(messages.id, id)).limit(1)
  return rows[0] ? toMessage(rows[0]) : undefined
}

/**
 * Draws the next number from the channel's counter, and — because this is an UPDATE on
 * the channel row — holds that row for the rest of the caller's transaction. Every
 * writer to a channel queues here, so the order numbers are handed out in is the order
 * they become visible in. A reader can therefore never see rev N+1 while N is still in
 * flight, which is the property the whole backfill design rests on. See db/schema.ts.
 */
async function nextRev(tx: Tx, channelId: string): Promise<number> {
  const [row] = await tx
    .update(channels)
    .set({ seqCounter: sql`${channels.seqCounter} + 1` })
    .where(eq(channels.id, channelId))
    .returning({ seq: channels.seqCounter })

  if (!row) throw notFound('No such channel')
  return row.seq
}

/** Thrown inside the send transaction so the counter bump rolls back with the insert. */
const DUPLICATE_SEND = Symbol('duplicate-send')

async function findByClientMsgId(
  db: Db,
  channelId: string,
  authorId: string,
  clientMsgId: string,
): Promise<Message | undefined> {
  const rows = await selectMessages(db)
    .where(
      and(
        eq(messages.channelId, channelId),
        eq(messages.authorId, authorId),
        eq(messages.clientMsgId, clientMsgId),
      ),
    )
    .limit(1)
  return rows[0] ? toMessage(rows[0]) : undefined
}

/**
 * Idempotent on `clientMsgId`. A client that sends optimistically, loses its socket and
 * retries gets the same message back rather than a second one — which is the difference
 * between "no duplicates after a reconnect" being a property and being a hope.
 *
 * The cheap lookup first is only an optimisation; the unique index is what makes it
 * true. When two attempts race, the loser rolls back — including its counter bump, so
 * the sequence stays dense — and then reads the winner's row.
 */
export async function sendMessage(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  ref: string,
  input: SendMessageRequest,
): Promise<Message> {
  const { row, facts } = await requireReadable(db, viewer, ref)
  if (!canPost(viewer, facts)) {
    throw new AppError(
      facts.archived ? 409 : 403,
      facts.archived ? 'channel_archived' : 'forbidden',
      facts.archived ? 'This channel is archived' : 'Join the channel before posting',
    )
  }

  const already = await findByClientMsgId(db, row.id, viewer.id, input.clientMsgId)
  if (already) return already

  let created: Message
  try {
    created = await db.transaction(async (tx) => {
      const seq = await nextRev(tx, row.id)
      const [inserted] = await tx
        .insert(messages)
        .values({
          channelId: row.id,
          authorId: viewer.id,
          body: input.body,
          seq,
          rev: seq,
          clientMsgId: input.clientMsgId,
        })
        .onConflictDoNothing({
          target: [messages.channelId, messages.authorId, messages.clientMsgId],
        })
        .returning({ id: messages.id })

      if (!inserted) throw DUPLICATE_SEND
      const message = await loadMessage(tx, inserted.id)
      if (!message) throw new Error('message insert returned no row')
      return message
    })
  } catch (err) {
    if (err !== DUPLICATE_SEND) throw err
    const winner = await findByClientMsgId(db, row.id, viewer.id, input.clientMsgId)
    if (!winner) throw new Error('duplicate send with no winning row')
    return winner
  }

  bus.publish(messageCreated(created))
  return created
}

async function requireOwnMessage(
  db: Db,
  viewer: Viewer,
  messageId: string,
): Promise<{ message: Message; archived: boolean }> {
  const message = await loadMessage(db, messageId)
  if (!message) throw notFound('No such message')

  // Reuses the channel gate, so a message in a channel you cannot read is a 404 too.
  const { facts } = await requireReadable(db, viewer, message.channelId)

  // Phase 8 adds admin takedown; for now the author is the only one who can touch it.
  if (message.authorId !== viewer.id) {
    throw new AppError(403, 'forbidden', 'You can only change your own messages')
  }
  return { message, archived: facts.archived }
}

export async function editMessage(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  messageId: string,
  body: string,
): Promise<Message> {
  const { message, archived } = await requireOwnMessage(db, viewer, messageId)
  if (message.deletedAt) throw new AppError(409, 'message_deleted', 'This message was deleted')
  if (archived) throw new AppError(409, 'channel_archived', 'This channel is archived')

  const updated = await db.transaction(async (tx) => {
    const rev = await nextRev(tx, message.channelId)
    await tx
      .update(messages)
      .set({ body, editedAt: new Date(), rev })
      .where(eq(messages.id, messageId))
    return loadMessage(tx, messageId)
  })
  if (!updated) throw new Error('message update returned no row')

  bus.publish(messageUpdated(updated))
  return updated
}

/** Soft delete only: the row and its body stay, and the wire stops carrying the text. */
export async function deleteMessage(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  messageId: string,
): Promise<Message> {
  const { message } = await requireOwnMessage(db, viewer, messageId)
  // Deleting twice is the same as deleting once, and must not burn a rev doing it.
  if (message.deletedAt) return message

  const deleted = await db.transaction(async (tx) => {
    const rev = await nextRev(tx, message.channelId)
    await tx.update(messages).set({ deletedAt: new Date(), rev }).where(eq(messages.id, messageId))
    return loadMessage(tx, messageId)
  })
  if (!deleted) throw new Error('message delete returned no row')

  bus.publish(messageDeleted(deleted))
  return deleted
}

/** Read before the page, never after — see the note on `latestRev` in packages/shared. */
async function currentRev(db: Db, channelId: string): Promise<number> {
  const [row] = await db
    .select({ seq: channels.seqCounter })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1)
  if (!row) throw notFound('No such channel')
  return row.seq
}

/**
 * Scrollback: the newest `limit` messages older than `before`, handed back oldest-first
 * so the client can prepend a page without reversing it.
 */
export async function listMessages(
  db: Db,
  viewer: Viewer,
  ref: string,
  opts: { before?: number; limit: number },
): Promise<MessagePage> {
  const { row } = await requireReadable(db, viewer, ref)
  const latestRev = await currentRev(db, row.id)

  const where =
    opts.before === undefined
      ? eq(messages.channelId, row.id)
      : and(eq(messages.channelId, row.id), lt(messages.seq, opts.before))

  // One extra row is how we know whether there is another page, without a count(*).
  const rows = await selectMessages(db)
    .where(where)
    .orderBy(desc(messages.seq))
    .limit(opts.limit + 1)

  const hasMore = rows.length > opts.limit
  const page = rows.slice(0, opts.limit).reverse().map(toMessage)

  return { messages: page, hasMore, latestRev }
}

/**
 * Backfill: everything that has happened in this channel above `since` — new messages,
 * edits and deletions alike, because all three re-stamp `rev`. This is the REST twin of
 * every message socket event, and the whole of what a reconnecting client has to do.
 *
 * The returned `latestRev` is deliberately conservative. It is the larger of the counter
 * read before the query and the last row actually returned, and never more: both are at
 * most the true current value, and everything at or below it has been handed over. A
 * client that resumes from it may be re-sent something it has (its upsert absorbs that);
 * a client that resumed from anything higher could skip a change and never learn it did.
 */
export async function listChanges(
  db: Db,
  viewer: Viewer,
  ref: string,
  opts: { since: number; limit: number },
): Promise<MessageChanges> {
  const { row } = await requireReadable(db, viewer, ref)
  const counterBefore = await currentRev(db, row.id)

  const rows = await selectMessages(db)
    .where(and(eq(messages.channelId, row.id), gt(messages.rev, opts.since)))
    .orderBy(asc(messages.rev))
    .limit(opts.limit + 1)

  const hasMore = rows.length > opts.limit
  const page = rows.slice(0, opts.limit).map(toMessage)
  const lastRev = page.at(-1)?.rev ?? 0

  return {
    messages: page,
    hasMore,
    latestRev: hasMore ? lastRev : Math.max(counterBefore, lastRev),
  }
}
