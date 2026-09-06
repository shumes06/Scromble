import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import type {
  Attachment,
  Message,
  MessageChanges,
  MessagePage,
  Reaction,
  SendMessageRequest,
  ThreadResponse,
} from '@scromble/shared'
import { hasContent } from '@scromble/shared'
import type { Db, DbOrTx, Tx } from '../../db/client.js'
import { attachments, channels, messages, users } from '../../db/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import type { EventBus } from '../../lib/eventbus.js'
import { signedAttachmentPath } from '../../lib/file-urls.js'
import { requireReadable } from '../channels/service.js'
import { replaceMentions, resolveMentions, storeMentions } from '../mentions/service.js'
import { canPost, type Viewer } from '../channels/policy.js'
import { messageCreated, messageDeleted, messageUpdated } from './events.js'

/**
 * Everything Phase 4 hangs off a message is read in the same query as the message.
 *
 * Three correlated subqueries instead of three round trips or a join that multiplies
 * rows: for fifty people and a fifty-message page this is nothing, and it keeps the
 * message payload a single indivisible thing. Assembling it from separate queries would
 * make a half-updated message visible between them.
 */

type ReactorJson = { emoji: string; userId: string; handle: string; displayName: string }
type AttachmentJson = Omit<Attachment, 'url'>
type UnfurlJson = Message['unfurl']

const reactionsJson = sql<ReactorJson[]>`(
  select coalesce(json_agg(json_build_object(
    'emoji', r.emoji, 'userId', u.id, 'handle', u.handle, 'displayName', u.display_name
  ) order by r.created_at), '[]'::json)
  from reactions r join users u on u.id = r.user_id
  where r.message_id = ${messages.id}
)`

const attachmentsJson = sql<AttachmentJson[]>`(
  select coalesce(json_agg(json_build_object(
    'id', a.id, 'filename', a.filename, 'mime', a.mime,
    'size', a.size, 'width', a.width, 'height', a.height
  ) order by a.created_at), '[]'::json)
  from attachments a where a.message_id = ${messages.id}
)`

/** Counted, never stored. A counter column would drift from the rows it counts. */
const replyCount = sql<number>`(
  select count(*)::int from messages replies
  where replies.parent_id = ${messages.id} and replies.deleted_at is null
)`

const unfurlJson = sql<UnfurlJson>`(
  select json_build_object(
    'url', un.url, 'title', un.title, 'description', un.description,
    'imageUrl', un.image_url, 'siteName', un.site_name
  )
  from message_unfurls un
  where un.message_id = ${messages.id} and un.fetched_at is not null
)`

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
  parentId: messages.parentId,
  alsoSendToChannel: messages.alsoSendToChannel,
  createdAt: messages.createdAt,
  editedAt: messages.editedAt,
  deletedAt: messages.deletedAt,
  reactions: reactionsJson,
  attachments: attachmentsJson,
  replyCount,
  unfurl: unfurlJson,
}

const selectMessages = (db: DbOrTx) =>
  db.select(columns).from(messages).innerJoin(users, eq(users.id, messages.authorId))

/** Inferred from the query rather than restated, so the two cannot drift apart. */
type MessageSelection = Awaited<ReturnType<typeof selectMessages>>[number]

/** Flat reactor rows become one entry per emoji, in the order the emoji first appeared. */
function groupReactions(rows: ReactorJson[]): Reaction[] {
  const byEmoji = new Map<string, Reaction>()
  for (const row of rows) {
    const existing = byEmoji.get(row.emoji)
    const reactor = { userId: row.userId, handle: row.handle, displayName: row.displayName }
    if (existing) {
      existing.count++
      existing.reactors.push(reactor)
    } else {
      byEmoji.set(row.emoji, { emoji: row.emoji, count: 1, reactors: [reactor] })
    }
  }
  return [...byEmoji.values()]
}

function toMessage(row: MessageSelection): Message {
  const deleted = row.deletedAt !== null
  return {
    id: row.id,
    channelId: row.channelId,
    authorId: row.authorId,
    authorHandle: row.authorHandle,
    authorDisplayName: row.authorDisplayName,
    // The row keeps its body; a deleted message just stops serving one.
    body: deleted ? null : row.body,
    seq: row.seq,
    rev: row.rev,
    clientMsgId: row.clientMsgId,
    parentId: row.parentId,
    alsoSendToChannel: row.alsoSendToChannel,
    replyCount: row.replyCount,
    // A deleted message takes its attachments, reactions and preview with it.
    reactions: deleted ? [] : groupReactions(row.reactions),
    attachments: deleted
      ? []
      : row.attachments.map((a) => ({ ...a, url: signedAttachmentPath(a.id) })),
    unfurl: deleted ? null : (row.unfurl ?? null),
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

export { loadMessage }

/**
 * Draws the next number from the channel's counter, and — because this is an UPDATE on
 * the channel row — holds that row for the rest of the caller's transaction. Every
 * writer to a channel queues here, so the order numbers are handed out in is the order
 * they become visible in. See db/schema.ts.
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

/**
 * Re-stamps a message so every client learns it changed, and publishes the update.
 *
 * This is the single primitive the whole of Phase 4 is built on. Reactions, unfurls and
 * reply counts do not touch the message row's own columns at all — they change what the
 * row *renders as* — so all any of them has to do is say "this changed", and Phase 3's
 * backfill carries it from there.
 */
export async function touchMessage(db: Db, bus: EventBus, messageId: string): Promise<Message> {
  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ channelId: messages.channelId })
      .from(messages)
      .where(eq(messages.id, messageId))
      .limit(1)
    if (!existing) throw notFound('No such message')

    const rev = await nextRev(tx, existing.channelId)
    await tx.update(messages).set({ rev }).where(eq(messages.id, messageId))
    return loadMessage(tx, messageId)
  })
  if (!updated) throw notFound('No such message')

  bus.publish(messageUpdated(updated))
  return updated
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
 * Threads are one level deep, as they are in Slack. A reply's parent must be a top-level
 * message in the same channel; replying to a reply is refused rather than quietly
 * re-parented, because a tree would make "the replies to this message" a recursive
 * question and every reply count a traversal.
 */
async function requireThreadParent(db: Db, channelId: string, parentId: string) {
  const [parent] = await db
    .select({
      id: messages.id,
      channelId: messages.channelId,
      parentId: messages.parentId,
      deletedAt: messages.deletedAt,
    })
    .from(messages)
    .where(eq(messages.id, parentId))
    .limit(1)

  if (!parent || parent.channelId !== channelId) throw notFound('No such message')
  if (parent.deletedAt) throw new AppError(409, 'message_deleted', 'That message was deleted')
  if (parent.parentId) {
    throw new AppError(409, 'not_a_thread_parent', 'Reply to the message that started the thread')
  }
  return parent
}

/** Only your own unclaimed uploads: an attachment id is not a capability over the file. */
async function claimableAttachments(
  db: Db,
  viewer: Viewer,
  ids: string[],
): Promise<string[]> {
  if (ids.length === 0) return []

  const rows = await db
    .select({ id: attachments.id })
    .from(attachments)
    .where(
      and(
        inArray(attachments.id, ids),
        eq(attachments.uploadedBy, viewer.id),
        isNull(attachments.messageId),
      ),
    )

  if (rows.length !== ids.length) {
    throw new AppError(400, 'invalid_attachment', 'Those attachments are not available to send')
  }
  return rows.map((r) => r.id)
}

/**
 * Idempotent on `clientMsgId`. A client that sends optimistically, loses its socket and
 * retries gets the same message back rather than a second one.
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
  if (!hasContent(input)) {
    throw new AppError(400, 'invalid_request', 'A message needs text or an attachment')
  }
  if (input.alsoSendToChannel && !input.parentId) {
    throw new AppError(400, 'invalid_request', 'Only a thread reply can also go to the channel')
  }

  const already = await findByClientMsgId(db, row.id, viewer.id, input.clientMsgId)
  if (already) return already

  if (input.parentId) await requireThreadParent(db, row.id, input.parentId)
  const attachmentIds = await claimableAttachments(db, viewer, input.attachmentIds ?? [])

  // Resolved before the transaction because it needs a lookup, stored inside it because a
  // message and who it notified are one fact: a mention count that appeared a moment
  // after the message would badge people for something they had already been shown.
  const mentioned = await resolveMentions(db, row.id, input.body)

  let created: Message
  let parentId: string | null = null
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
          parentId: input.parentId ?? null,
          alsoSendToChannel: input.alsoSendToChannel ?? false,
        })
        .onConflictDoNothing({
          target: [messages.channelId, messages.authorId, messages.clientMsgId],
        })
        .returning({ id: messages.id })

      if (!inserted) throw DUPLICATE_SEND

      if (attachmentIds.length > 0) {
        await tx
          .update(attachments)
          .set({ messageId: inserted.id })
          .where(and(inArray(attachments.id, attachmentIds), isNull(attachments.messageId)))
      }

      await storeMentions(tx, inserted.id, mentioned)

      // The parent's reply count just changed, so it has to be re-sent too. Its new
      // number comes from the same counter under the same lock, so the reply and the
      // updated parent stay in order for anyone following along.
      if (input.parentId) {
        const parentRev = await nextRev(tx, row.id)
        await tx.update(messages).set({ rev: parentRev }).where(eq(messages.id, input.parentId))
        parentId = input.parentId
      }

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
  if (parentId) {
    const parent = await loadMessage(db, parentId)
    if (parent) bus.publish(messageUpdated(parent))
  }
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

  // An edit that adds a name has to notify that person, and one that removes a name must
  // stop counting against them — so the mentions are recomputed rather than left behind.
  const mentioned = await resolveMentions(db, message.channelId, body)

  const updated = await db.transaction(async (tx) => {
    const rev = await nextRev(tx, message.channelId)
    await tx
      .update(messages)
      .set({ body, editedAt: new Date(), rev })
      .where(eq(messages.id, messageId))
    await replaceMentions(tx, messageId, mentioned)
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

    // A deleted reply changes its parent's count, so the parent is re-sent as well.
    if (message.parentId) {
      const parentRev = await nextRev(tx, message.channelId)
      await tx.update(messages).set({ rev: parentRev }).where(eq(messages.id, message.parentId))
    }
    return loadMessage(tx, messageId)
  })
  if (!deleted) throw new Error('message delete returned no row')

  bus.publish(messageDeleted(deleted))
  if (message.parentId) {
    const parent = await loadMessage(db, message.parentId)
    if (parent) bus.publish(messageUpdated(parent))
  }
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
 * The channel itself: top-level messages, plus the thread replies whose authors asked
 * for the echo. A reply that was not echoed still has a `seq` and still travels in the
 * backfill — it simply belongs to its thread rather than to the channel.
 */
const inChannelView = or(isNull(messages.parentId), eq(messages.alsoSendToChannel, true))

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
      ? and(eq(messages.channelId, row.id), inChannelView)
      : and(eq(messages.channelId, row.id), inChannelView, lt(messages.seq, opts.before))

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
 * edits, deletions, and now reactions, replies and unfurls too, because every one of
 * those re-stamps `rev`. This is the REST twin of every message socket event.
 *
 * Unlike the channel view this includes thread replies unconditionally: a client needs
 * them for any thread it has open, and it is the client that decides where each message
 * belongs on screen.
 *
 * The returned `latestRev` is deliberately conservative — the larger of the counter read
 * before the query and the last row actually returned, and never more. A client that
 * resumes from it may be re-sent something it has (its upsert absorbs that); a client
 * that resumed from anything higher could skip a change and never learn it did.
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

/** One thread, oldest first. The REST twin of the events a client sees while it is open. */
export async function listThread(
  db: Db,
  viewer: Viewer,
  parentId: string,
): Promise<ThreadResponse> {
  const parent = await loadMessage(db, parentId)
  if (!parent) throw notFound('No such message')
  await requireReadable(db, viewer, parent.channelId)
  if (parent.parentId) throw notFound('No such message')

  const rows = await selectMessages(db)
    .where(eq(messages.parentId, parentId))
    .orderBy(asc(messages.seq))

  return { parent, replies: rows.map(toMessage) }
}
