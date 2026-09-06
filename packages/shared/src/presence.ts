import { z } from 'zod'

/**
 * Presence lives in memory behind the API's `PresenceStore` (roadmap §2): at fifty
 * members one process holds every socket, so who is online is a property of that
 * process rather than something to keep in a database and expire with a job.
 */
export const presenceStateSchema = z.enum(['online', 'away'])
export type PresenceState = z.infer<typeof presenceStateSchema>

export const presenceEntrySchema = z.object({
  userId: z.string().uuid(),
  state: presenceStateSchema,
})
export type PresenceEntry = z.infer<typeof presenceEntrySchema>

/** Absence means offline; there is no row for someone who is not connected. */
export const presenceListResponseSchema = z.object({
  present: z.array(presenceEntrySchema),
})
export type PresenceListResponse = z.infer<typeof presenceListResponseSchema>

export const typingEntrySchema = z.object({
  channelId: z.string().uuid(),
  userIds: z.array(z.string().uuid()),
})
export type TypingEntry = z.infer<typeof typingEntrySchema>

/**
 * How long a heartbeat is good for, and how often the client sends one.
 *
 * A closed tab is noticed at once — the socket closes and the gateway drops it. The TTL
 * is the backstop for the case that has no close: a connection that died without saying
 * so. It has to outlast the interval comfortably or an ordinary late heartbeat would
 * make someone flicker offline.
 */
export const PRESENCE_TTL_MS = 45_000
export const PRESENCE_HEARTBEAT_MS = 15_000

/** Typing is a statement about the last few seconds and expires on its own. */
export const TYPING_TTL_MS = 6_000
/** Re-sent while someone keeps typing, and rate-limited to this on the client. */
export const TYPING_PING_MS = 3_000

export const statusEmojiSchema = z.string().trim().max(16)
export const statusTextSchema = z.string().trim().max(100)

export const updateStatusRequestSchema = z.object({
  statusText: statusTextSchema.nullable(),
  statusEmoji: statusEmojiSchema.nullable(),
})
export type UpdateStatusRequest = z.infer<typeof updateStatusRequestSchema>

/** Everyone the viewer might need to name: the directory presence and mentions read from. */
export const directoryUserSchema = z.object({
  id: z.string().uuid(),
  handle: z.string(),
  displayName: z.string(),
  statusText: z.string().nullable(),
  statusEmoji: z.string().nullable(),
  deactivated: z.boolean(),
})
export type DirectoryUser = z.infer<typeof directoryUserSchema>

export const directoryResponseSchema = z.object({ users: z.array(directoryUserSchema) })
