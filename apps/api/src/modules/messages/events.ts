import { SOCKET_EVENTS } from '@scromble/shared'
import type { Message, SocketEventName } from '@scromble/shared'
import type { BusEvent } from '../../lib/eventbus.js'

type MessageEventName = Extract<SocketEventName, `message.${string}`>

/**
 * Three names, one payload shape — and the same shape the backfill route returns. The
 * client's handler is an upsert by id either way, so live delivery and catch-up cannot
 * drift apart. The names stay distinct because Phase 5's mentions and push care which
 * of the three happened, and folding them into a `kind` field would only hide that.
 *
 * A deleted message still travels: recipients have to be told to stop showing it.
 */
const messageEvent = (name: MessageEventName, message: Message): BusEvent => ({
  audience: { room: 'channel', channelId: message.channelId },
  name,
  payload: { message },
})

export const messageCreated = (message: Message): BusEvent =>
  messageEvent(SOCKET_EVENTS.messageCreated, message)

export const messageUpdated = (message: Message): BusEvent =>
  messageEvent(SOCKET_EVENTS.messageUpdated, message)

export const messageDeleted = (message: Message): BusEvent =>
  messageEvent(SOCKET_EVENTS.messageDeleted, message)
