import { z } from 'zod'
import { attachmentSchema, MAX_ATTACHMENTS_PER_MESSAGE } from './attachments.js'
import { reactionSchema } from './reactions.js'
import { unfurlSchema } from './unfurls.js'

/**
 * Two ordering numbers, both drawn from one per-channel counter (see the API's
 * `channels.seq_counter`).
 *
 * `seq` is the message's position in the channel. Allocated once, at insert, and never
 * touched again — so it is a stable sort key and a stable scrollback cursor.
 *
 * `rev` is the message's last-changed position. Allocated at insert and re-allocated on
 * every edit and delete. A client that knows the highest `rev` it has seen can ask for
 * everything above it and get back new messages, edits and deletions in one answer.
 * That single query is the whole of reconnect-and-backfill.
 *
 * Both are dense: the counter is a column bumped inside the writing transaction, not a
 * sequence, so a rolled-back write leaves no hole. Density is what lets a client detect
 * a gap exactly (`rev === cursor + 1`) rather than guessing from timing.
 */
export const messageSchema = z.object({
  id: z.string().uuid(),
  channelId: z.string().uuid(),
  authorId: z.string().uuid(),
  authorHandle: z.string(),
  authorDisplayName: z.string(),
  /** Null once deleted. The row survives; the text stops being served. */
  body: z.string().nullable(),
  seq: z.number().int().positive(),
  rev: z.number().int().positive(),
  /** Echoed back so an optimistic client can retire its pending copy. */
  clientMsgId: z.string(),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),

  /**
   * Phase 4 hangs everything off the same row, which is what keeps it free.
   *
   * A reaction, a reply, an attachment and an unfurl all change how this message looks,
   * and all of them re-stamp `rev` — so `WHERE rev > cursor` already carries them and
   * reconnect-and-backfill needed no second mechanism. There is exactly one way for a
   * client to learn that anything about a message changed.
   */

  /** Set on a thread reply, naming the top-level message it answers. */
  parentId: z.string().uuid().nullable(),
  /** Whether a reply was also echoed into the channel ("also send to channel"). */
  alsoSendToChannel: z.boolean(),
  /** Replies to *this* message. Counted from the rows, never stored. */
  replyCount: z.number().int().nonnegative(),

  reactions: z.array(reactionSchema),
  attachments: z.array(attachmentSchema),
  /** The preview for the first link, once the fetcher has been round. */
  unfurl: unfurlSchema.nullable(),
})
export type Message = z.infer<typeof messageSchema>

export const messageBodySchema = z.string().trim().min(1).max(4000)

/**
 * The idempotency key. The client mints it before the first attempt and reuses it on
 * every retry, so a send that is retried after a dropped socket cannot produce a second
 * message.
 */
export const clientMsgIdSchema = z.string().trim().min(8).max(64)

export const sendMessageRequestSchema = z.object({
  // Empty is allowed only when something is attached: a bare image is a real message.
  body: z.string().trim().max(4000),
  clientMsgId: clientMsgIdSchema,
  /** Uploaded first, claimed here. The sender must be the uploader. */
  attachmentIds: z.array(z.string().uuid()).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
  /** Makes this a thread reply. One level only — you cannot reply to a reply. */
  parentId: z.string().uuid().optional(),
  /** Slack's "also send to channel". Meaningless without a parent, and refused there. */
  alsoSendToChannel: z.boolean().optional(),
})
export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>

/** A message has to say something or carry something. */
export const hasContent = (input: { body: string; attachmentIds?: string[] }): boolean =>
  input.body.trim().length > 0 || (input.attachmentIds?.length ?? 0) > 0

/** The replies to one message, oldest first. The REST twin of the thread socket events. */
export const threadResponseSchema = z.object({
  parent: messageSchema,
  replies: z.array(messageSchema),
})
export type ThreadResponse = z.infer<typeof threadResponseSchema>

export const editMessageRequestSchema = z.object({ body: messageBodySchema })
export type EditMessageRequest = z.infer<typeof editMessageRequestSchema>

export const messageResponseSchema = z.object({ message: messageSchema })
export type MessageResponse = z.infer<typeof messageResponseSchema>

/**
 * Scrollback. `messages` ascend by `seq`; `hasMore` says whether older ones exist above
 * the page. `latestRev` is the backfill cursor to start from, and is read *before* the
 * page so it can only ever lag reality — a client that starts there may be handed
 * something it already has, which its upsert-by-id absorbs. Reading it after the page
 * could skip a change that landed in between, which nothing absorbs.
 */
export const messagePageSchema = z.object({
  messages: z.array(messageSchema),
  hasMore: z.boolean(),
  latestRev: z.number().int().nonnegative(),
})
export type MessagePage = z.infer<typeof messagePageSchema>

/** The REST twin of every message socket event: everything changed above a `rev`. */
export const messageChangesSchema = z.object({
  messages: z.array(messageSchema),
  hasMore: z.boolean(),
  latestRev: z.number().int().nonnegative(),
})
export type MessageChanges = z.infer<typeof messageChangesSchema>

export const MESSAGE_PAGE_SIZE = 50
export const MESSAGE_PAGE_MAX = 200
