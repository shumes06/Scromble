import { Server, type Socket } from 'socket.io'
import type { FastifyInstance } from 'fastify'
import {
  CLIENT_EVENTS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_MS,
  SOCKET_EVENTS,
  heartbeatEventSchema,
  typingEventSchema,
} from '@scromble/shared'
import type { Db } from '../../db/client.js'
import { roomName, type EventBus } from '../../lib/eventbus.js'
import type { PresenceStore } from '../../lib/presence.js'
import { presenceChanged, typingChanged } from '../presence/events.js'
import { SESSION_COOKIE, loadSession } from '../../lib/session.js'
import { liveSessionIds } from '../auth/service.js'
import { channelAudience, readableChannelIds } from '../channels/service.js'

/** How often every live socket's session is re-checked against the database. */
const SESSION_SWEEP_MS = 60_000

/**
 * How often presence and typing are expired.
 *
 * Frequent enough that the TTL is the thing that decides when somebody goes offline
 * rather than the sweep interval, which would otherwise add up to its own length to
 * every answer.
 */
const PRESENCE_SWEEP_MS = 5_000

type SocketData = { userId: string; sessionId: string }

/** Small enough not to be worth a dependency, and this is the only caller. */
function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=')
    if (eq < 1) continue
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim())
  }
  return out
}

const channelRoom = (channelId: string): string => roomName({ room: 'channel', channelId })
const userRoom = (userId: string): string => roomName({ room: 'user', userId })

export type Gateway = {
  io: Server
  /** Runs the session re-check immediately. The interval below is the usual caller. */
  sweepSessions: () => Promise<void>
  /** Runs the presence refresh and expiry immediately, for the same reason. */
  sweepPresence: () => Promise<void>
  close: () => Promise<void>
}

/**
 * The one place that knows the EventBus becomes Socket.IO rooms. Services publish
 * domain events and never import this file, which is what lets them be tested without
 * a socket server — and what would let a Redis-backed bus replace the in-process one
 * without a service changing.
 */
export function attachGateway(
  app: FastifyInstance,
  deps: { db: Db; bus: EventBus; presence: PresenceStore; allowedOrigin: string },
): Gateway {
  const { db, bus, presence, allowedOrigin } = deps

  const io = new Server(app.server, {
    // Cloudflare drops a WebSocket that carries no traffic. Engine.IO's ping/pong is
    // the traffic — real frames the tunnel counts, unlike a TCP keepalive it cannot see.
    pingInterval: HEARTBEAT_INTERVAL_MS,
    pingTimeout: HEARTBEAT_TIMEOUT_MS,
    serveClient: false,
    // No CORS block on purpose: the client is same-origin behind nginx and the tunnel,
    // and the origin check below is stricter than anything CORS would do for us.
  })

  /**
   * Same session cookie as every REST route, so there is one notion of who you are.
   *
   * The Origin check is not decoration. From Phase 7 `pages.example.com` serves
   * member-authored HTML and is *same-site* with `chat.example.com`, so SameSite=Lax
   * stops separating them — and a WebSocket handshake is not a CORS request, so nothing
   * else would refuse it either. This is the check that does.
   */
  io.use((socket, next) => {
    const origin = socket.handshake.headers.origin
    // Absent on non-browser clients; browsers always send one.
    if (origin && origin !== allowedOrigin) return next(new Error('forbidden_origin'))

    const token = parseCookies(socket.handshake.headers.cookie)[SESSION_COOKIE]
    if (!token) return next(new Error('unauthenticated'))

    loadSession(db, token)
      .then((session) => {
        if (!session) return next(new Error('unauthenticated'))
        // Mirrors requireAuth: a flagged account can do nothing but fix its password.
        if (session.user.mustChangePassword) return next(new Error('password_change_required'))

        const data = socket.data as SocketData
        data.userId = session.user.id
        data.sessionId = session.id
        next()
      })
      .catch(() => next(new Error('unauthenticated')))
  })

  io.on('connection', (socket) => {
    const { userId } = socket.data as SocketData
    void joinInitialRooms(socket, userId)

    // A connection is itself a statement of presence — nobody has to ask.
    const wasPresent = presence.stateOf(userId) !== null
    presence.heartbeat(userId, socket.id, 'online')
    if (!wasPresent) bus.publish(presenceChanged(userId, 'online'))

    /**
     * The client says whether it is watching or merely connected. `away` is a real
     * distinction here rather than decoration: `@here` resolves against who is online at
     * the moment a message is sent, so a backgrounded tab should not be counted.
     */
    socket.on(CLIENT_EVENTS.heartbeat, (payload: unknown) => {
      const parsed = heartbeatEventSchema.safeParse(payload)
      if (!parsed.success) return
      const before = presence.stateOf(userId)
      presence.heartbeat(userId, socket.id, parsed.data.state)
      const after = presence.stateOf(userId)
      if (before !== after) bus.publish(presenceChanged(userId, after))
    })

    socket.on(CLIENT_EVENTS.typing, (payload: unknown) => {
      const parsed = typingEventSchema.safeParse(payload)
      if (!parsed.success) return
      // Only for a channel this socket is actually in, or a client could announce itself
      // typing into rooms it cannot read.
      if (!socket.rooms.has(channelRoom(parsed.data.channelId))) return

      presence.markTyping(parsed.data.channelId, userId)
      bus.publish(
        typingChanged(parsed.data.channelId, presence.typingIn(parsed.data.channelId)),
      )
    })

    /**
     * A closed tab is noticed here, at once, rather than waiting out the TTL — which is
     * what the acceptance criterion asks for. The TTL is the backstop for a connection
     * that dies without a close.
     */
    socket.on('disconnect', () => {
      presence.dropSocket(socket.id)
      if (presence.stateOf(userId) === null) bus.publish(presenceChanged(userId, null))
    })
  })

  async function joinInitialRooms(socket: Socket, userId: string): Promise<void> {
    try {
      const ids = await readableChannelIds(db, userId)
      socket.join([userRoom(userId), 'workspace', ...ids.map(channelRoom)])
    } catch (err) {
      app.log.error({ err, userId }, 'failed to join channel rooms')
      socket.disconnect(true)
    }
  }

  /**
   * Recomputes one channel's room after its membership or existence changed. Sockets
   * that should not be there leave, sockets that should be there join, and nobody is
   * momentarily dropped from a room they are entitled to — a message emitted during
   * such a gap would only reach that client on its next gap-triggered backfill.
   */
  async function syncChannelRoom(channelId: string): Promise<void> {
    const audience = await channelAudience(db, channelId)
    if (!audience) return

    const room = channelRoom(channelId)
    if (audience.kind === 'public') {
      io.in('workspace').socketsJoin(room)
      return
    }

    const members = new Set(audience.memberIds)
    for (const socket of await io.in(room).fetchSockets()) {
      if (!members.has((socket.data as SocketData).userId)) socket.leave(room)
    }
    for (const userId of members) io.in(userRoom(userId)).socketsJoin(room)
  }

  const unsubscribe = bus.subscribe((event) => {
    io.to(roomName(event.audience)).emit(event.name, event.payload)

    // Being added to or removed from a private channel changes which rooms that
    // person's sockets belong in. Their own user room is the handle on all of them.
    if (event.name === SOCKET_EVENTS.membershipChanged && event.audience.room === 'user') {
      const room = channelRoom(event.payload.channelId)
      const target = io.in(userRoom(event.audience.userId))
      if (event.payload.joined) target.socketsJoin(room)
      else target.socketsLeave(room)
      return
    }

    if (event.name === SOCKET_EVENTS.channelChanged) {
      syncChannelRoom(event.payload.channelId).catch((err: unknown) => {
        app.log.error({ err, channelId: event.payload.channelId }, 'failed to sync channel room')
      })
    }
  })

  /**
   * Expires what has gone quiet. Presence is refreshed from the socket server rather than
   * trusted to the client alone: engine.io already knows which connections are alive, so
   * a client that stops sending heartbeats but holds the socket open stays online — which
   * is the truth — while one whose connection has died does not.
   */
  const presenceSweep = setInterval(() => {
    void refreshPresence()
  }, PRESENCE_SWEEP_MS)
  presenceSweep.unref()

  async function refreshPresence(): Promise<void> {
    try {
      for (const socket of await io.fetchSockets()) {
        const { userId } = socket.data as SocketData
        // Only lifts the timestamp; the state the client last reported is left alone.
        presence.heartbeat(userId, socket.id, presence.stateOf(userId) ?? 'online')
      }

      const { offline, typingChanged: staleChannels } = presence.sweep()
      for (const userId of offline) bus.publish(presenceChanged(userId, null))
      for (const channelId of staleChannels) {
        bus.publish(typingChanged(channelId, presence.typingIn(channelId)))
      }
    } catch (err) {
      app.log.error({ err }, 'presence sweep failed')
    }
  }

  /**
   * A socket authenticated once, at connect. Sessions are revoked while sockets are
   * open — an admin reset, a deactivation, a sign-out elsewhere — and Phase 2 promises
   * those take effect immediately. Polling is the small version of that promise: one
   * indexed query a minute for fifty people.
   */
  const sweep = setInterval(() => {
    void revokeDeadSockets()
  }, SESSION_SWEEP_MS)
  sweep.unref()

  async function revokeDeadSockets(): Promise<void> {
    try {
      const sockets = await io.fetchSockets()
      if (sockets.length === 0) return

      const live = await liveSessionIds(
        db,
        sockets.map((s) => (s.data as SocketData).sessionId),
      )
      for (const socket of sockets) {
        if (!live.has((socket.data as SocketData).sessionId)) socket.disconnect(true)
      }
    } catch (err) {
      app.log.error({ err }, 'session sweep failed')
    }
  }

  return {
    io,
    sweepSessions: revokeDeadSockets,
    sweepPresence: refreshPresence,
    /**
     * Deliberately not `io.close()`: that closes the underlying HTTP server, which
     * Fastify owns and is about to close itself — and the two waiting on each other
     * hangs the shutdown. Dropping the clients and stopping the engine is this
     * gateway's whole share of the work.
     */
    close: async () => {
      unsubscribe()
      clearInterval(sweep)
      clearInterval(presenceSweep)
      io.disconnectSockets(true)
      io.engine.close()
    },
  }
}
