import type {
  ChannelChangedEvent,
  MembershipChangedEvent,
  MessageEvent,
  PresenceChangedEvent,
  SocketEventName,
  TypingChangedEvent,
  UnreadChangedEvent,
} from '@scromble/shared'
import type { SOCKET_EVENTS } from '@scromble/shared'

/**
 * Who an event is for, named in the app's own terms rather than Socket.IO's. Services
 * publish against this; only the gateway in lib/socket.ts knows these become rooms.
 *
 * `workspace` is every signed-in socket. Public channels are readable by everyone, so
 * their existence is workspace news; their *contents* still go to the channel audience,
 * because a client not looking at a channel has no use for its traffic.
 */
export type EventAudience =
  | { room: 'workspace' }
  | { room: 'channel'; channelId: string }
  | { room: 'user'; userId: string }

export type BusEvent =
  | {
      audience: EventAudience
      name: Extract<SocketEventName, `message.${string}`>
      payload: MessageEvent
    }
  | {
      audience: EventAudience
      name: typeof SOCKET_EVENTS.channelChanged
      payload: ChannelChangedEvent
    }
  | {
      audience: EventAudience
      name: typeof SOCKET_EVENTS.membershipChanged
      payload: MembershipChangedEvent
    }
  | {
      audience: EventAudience
      name: typeof SOCKET_EVENTS.presenceChanged
      payload: PresenceChangedEvent
    }
  | {
      audience: EventAudience
      name: typeof SOCKET_EVENTS.typingChanged
      payload: TypingChangedEvent
    }
  | {
      audience: EventAudience
      name: typeof SOCKET_EVENTS.unreadChanged
      payload: UnreadChangedEvent
    }

export type BusHandler = (event: BusEvent) => void

/**
 * Fan-out lives behind this so Redis can be dropped in later without touching a call
 * site — and, more immediately, so services stay testable without a socket server.
 * At ~50 members one process holds every socket, so the in-process implementation is
 * not a placeholder for the real one; it *is* the real one (roadmap §2).
 */
export interface EventBus {
  publish(event: BusEvent): void
  subscribe(handler: BusHandler): () => void
}

export function roomName(audience: EventAudience): string {
  switch (audience.room) {
    case 'workspace':
      return 'workspace'
    case 'channel':
      return `channel:${audience.channelId}`
    case 'user':
      return `user:${audience.userId}`
  }
}

export class InProcessEventBus implements EventBus {
  private readonly handlers = new Set<BusHandler>()

  /** A subscriber that throws must not take down the request that published. */
  constructor(private readonly onError: (err: unknown) => void = () => {}) {}

  publish(event: BusEvent): void {
    for (const handler of this.handlers) {
      try {
        handler(event)
      } catch (err) {
        this.onError(err)
      }
    }
  }

  subscribe(handler: BusHandler): () => void {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }
}
