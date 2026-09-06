import { PRESENCE_TTL_MS, TYPING_TTL_MS, type PresenceState } from '@scromble/shared'

/**
 * Who is online, and who is typing where.
 *
 * In memory, behind this interface, for the reason the roadmap gives in §2: one process
 * holds every socket for fifty people, so this is genuinely where the answer lives — not
 * a cache of something durable. It is an interface so Redis could take over if that ever
 * stopped being true, and so the sweeps below can be tested without waiting for clocks.
 *
 * Nothing here is persisted on purpose. Presence that outlived the process would be a
 * lie the moment it restarted, and there is no correct value to write down for "online"
 * when the thing that knew has gone away.
 */
export interface PresenceStore {
  /** One socket said it is still there. Several sockets may share a user. */
  heartbeat(userId: string, socketId: string, state: PresenceState, now?: number): void
  /** That socket has gone. The user is offline once their last one has. */
  dropSocket(socketId: string, now?: number): void
  stateOf(userId: string): PresenceState | null
  present(): Array<{ userId: string; state: PresenceState }>

  markTyping(channelId: string, userId: string, now?: number): void
  /** Called when someone posts: they have stopped typing by definition. */
  clearTyping(channelId: string, userId: string): void
  typingIn(channelId: string, now?: number): string[]

  /**
   * Expires what has gone quiet, and reports it so the gateway can tell people. Called
   * on a timer; `now` is a parameter so a test does not have to wait for one.
   */
  sweep(now?: number): { offline: string[]; typingChanged: string[] }
}

type Connection = { userId: string; state: PresenceState; seenAt: number }

export class InMemoryPresenceStore implements PresenceStore {
  /** Keyed by socket, because presence is a property of connections, not of people. */
  private readonly connections = new Map<string, Connection>()
  private readonly typing = new Map<string, Map<string, number>>()

  heartbeat(userId: string, socketId: string, state: PresenceState, now = Date.now()): void {
    this.connections.set(socketId, { userId, state, seenAt: now })
  }

  dropSocket(socketId: string): void {
    this.connections.delete(socketId)
  }

  /**
   * Online if any of this person's connections says so. Someone with a phone in their
   * pocket and a laptop in front of them is online, not away — the most present of their
   * connections is the honest answer.
   */
  stateOf(userId: string): PresenceState | null {
    let best: PresenceState | null = null
    for (const connection of this.connections.values()) {
      if (connection.userId !== userId) continue
      if (connection.state === 'online') return 'online'
      best = 'away'
    }
    return best
  }

  present(): Array<{ userId: string; state: PresenceState }> {
    const states = new Map<string, PresenceState>()
    for (const connection of this.connections.values()) {
      if (connection.state === 'online' || !states.has(connection.userId)) {
        states.set(connection.userId, connection.state)
      }
    }
    return [...states].map(([userId, state]) => ({ userId, state }))
  }

  markTyping(channelId: string, userId: string, now = Date.now()): void {
    const channel = this.typing.get(channelId) ?? new Map<string, number>()
    channel.set(userId, now)
    this.typing.set(channelId, channel)
  }

  clearTyping(channelId: string, userId: string): void {
    this.typing.get(channelId)?.delete(userId)
  }

  typingIn(channelId: string, now = Date.now()): string[] {
    const channel = this.typing.get(channelId)
    if (!channel) return []
    return [...channel]
      .filter(([, at]) => now - at < TYPING_TTL_MS)
      .map(([userId]) => userId)
  }

  sweep(now = Date.now()): { offline: string[]; typingChanged: string[] } {
    const before = new Set(this.present().map((p) => p.userId))

    for (const [socketId, connection] of this.connections) {
      if (now - connection.seenAt > PRESENCE_TTL_MS) this.connections.delete(socketId)
    }

    const after = new Set(this.present().map((p) => p.userId))
    const offline = [...before].filter((userId) => !after.has(userId))

    const typingChanged: string[] = []
    for (const [channelId, channel] of this.typing) {
      const expired = [...channel].filter(([, at]) => now - at >= TYPING_TTL_MS)
      if (expired.length === 0) continue
      for (const [userId] of expired) channel.delete(userId)
      if (channel.size === 0) this.typing.delete(channelId)
      typingChanged.push(channelId)
    }

    return { offline, typingChanged }
  }
}
