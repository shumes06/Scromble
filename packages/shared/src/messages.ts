import { z } from 'zod'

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
  body: messageBodySchema,
  clientMsgId: clientMsgIdSchema,
})
export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>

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
