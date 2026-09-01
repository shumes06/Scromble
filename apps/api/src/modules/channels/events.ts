import { SOCKET_EVENTS } from '@scromble/shared'
import type { ChannelKind } from '@scromble/shared'
import type { BusEvent, EventBus } from '../../lib/eventbus.js'

/**
 * A public channel's existence is workspace news; a private one's is not, so the same
 * event goes to a narrower audience. The payload is only an id either way — a channel
 * as a client sees it carries `joined` and `role`, which differ per recipient, so the
 * event says "your channel list is stale" and GET /api/channels answers it.
 */
export function channelChanged(channel: { id: string; kind: ChannelKind }): BusEvent {
  return {
    audience:
      channel.kind === 'public' ? { room: 'workspace' } : { room: 'channel', channelId: channel.id },
    name: SOCKET_EVENTS.channelChanged,
    payload: { channelId: channel.id },
  }
}

/** Sent to the one person it happened to, so their sidebar and rooms both catch up. */
export function membershipChanged(userId: string, channelId: string, joined: boolean): BusEvent {
  return {
    audience: { room: 'user', userId },
    name: SOCKET_EVENTS.membershipChanged,
    payload: { channelId, joined },
  }
}

export function publishJoin(bus: EventBus, userId: string, channelId: string): void {
  bus.publish(membershipChanged(userId, channelId, true))
}

export function publishLeave(bus: EventBus, userId: string, channelId: string): void {
  bus.publish(membershipChanged(userId, channelId, false))
}
