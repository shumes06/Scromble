import { z } from 'zod'
import { messageSchema } from './messages.js'
import { presenceStateSchema, typingEntrySchema } from './presence.js'

/**
 * The socket is an accelerator, never the only path to data — every event below has a
 * REST route that answers the same question on a cold load.
 *
 * Message events carry the row, because latency is the entire point of them and the
 * payload is the same for every recipient. Channel events carry only an id: a channel
 * as the client sees it includes `joined` and `role`, which differ per recipient, and
 * personalising a broadcast is a great deal more machinery than re-reading a list of
 * channels for fifty people.
 */
export const SOCKET_EVENTS = {
  /** REST twin: GET /api/channels/:id/messages and /changes */
  messageCreated: 'message.created',
  messageUpdated: 'message.updated',
  messageDeleted: 'message.deleted',
  /** REST twin: GET /api/channels */
  channelChanged: 'channel.changed',
  /** REST twin: GET /api/channels — sent to the affected user only. */
  membershipChanged: 'channel.membership',

  /** REST twin: GET /api/presence */
  presenceChanged: 'presence.changed',
  /** REST twin: GET /api/presence — the typing half of the same answer. */
  typingChanged: 'typing.changed',
  /**
   * Sent to one person when something happened that their badges should reflect. Carries
   * no counts: those are derived per viewer from last_read_message_id, so the event says
   * "your channel list is stale" and GET /api/channels answers it.
   */
  unreadChanged: 'unread.changed',
} as const

/** The only thing a client sends: it is telling the server about itself. */
export const CLIENT_EVENTS = {
  /** REST twin: POST /api/presence/heartbeat */
  heartbeat: 'presence.heartbeat',
  /** REST twin: POST /api/channels/:ref/typing */
  typing: 'typing',
} as const

export type SocketEventName = (typeof SOCKET_EVENTS)[keyof typeof SOCKET_EVENTS]

export const messageEventSchema = z.object({ message: messageSchema })
export type MessageEvent = z.infer<typeof messageEventSchema>

export const channelChangedEventSchema = z.object({ channelId: z.string().uuid() })
export type ChannelChangedEvent = z.infer<typeof channelChangedEventSchema>

export const membershipChangedEventSchema = z.object({
  channelId: z.string().uuid(),
  joined: z.boolean(),
})
export type MembershipChangedEvent = z.infer<typeof membershipChangedEventSchema>

export const presenceChangedEventSchema = z.object({
  userId: z.string().uuid(),
  /** Null means offline — there is no presence entry for someone not connected. */
  state: presenceStateSchema.nullable(),
})
export type PresenceChangedEvent = z.infer<typeof presenceChangedEventSchema>

export const typingChangedEventSchema = typingEntrySchema
export type TypingChangedEvent = z.infer<typeof typingChangedEventSchema>

export const unreadChangedEventSchema = z.object({ channelId: z.string().uuid() })
export type UnreadChangedEvent = z.infer<typeof unreadChangedEventSchema>

export const heartbeatEventSchema = z.object({ state: presenceStateSchema })
export const typingEventSchema = z.object({ channelId: z.string().uuid() })

/**
 * Cloudflare closes a WebSocket that carries no traffic (~100s), so the connection has
 * to talk to itself. Engine.IO's ping/pong is that traffic: real frames on the socket,
 * which is what the tunnel counts, unlike a TCP keepalive it never sees.
 *
 * The roadmap asks for ~30s. 25 leaves room for a slow round trip before the 20s
 * response deadline without either number approaching the tunnel's window.
 */
export const HEARTBEAT_INTERVAL_MS = 25_000
export const HEARTBEAT_TIMEOUT_MS = 20_000
