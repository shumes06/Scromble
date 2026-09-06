import { SOCKET_EVENTS, type PresenceState } from '@scromble/shared'
import type { BusEvent } from '../../lib/eventbus.js'

/**
 * Presence goes to the whole workspace: in a fifty-person group everyone can see
 * everyone, so there is no narrower audience to work out and nothing private in it.
 */
export function presenceChanged(userId: string, state: PresenceState | null): BusEvent {
  return {
    audience: { room: 'workspace' },
    name: SOCKET_EVENTS.presenceChanged,
    payload: { userId, state },
  }
}

/**
 * Typing goes to the one channel it happened in, and carries the whole list rather than
 * a start/stop. A list cannot desynchronise: a dropped "stop" would otherwise leave
 * somebody typing forever on someone else's screen.
 */
export function typingChanged(channelId: string, userIds: string[]): BusEvent {
  return {
    audience: { room: 'channel', channelId },
    name: SOCKET_EVENTS.typingChanged,
    payload: { channelId, userIds },
  }
}
