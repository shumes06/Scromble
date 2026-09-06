import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  SOCKET_EVENTS,
  messageEventSchema,
  presenceChangedEventSchema,
  typingChangedEventSchema,
} from '@scromble/shared'
import { getSocket, useConnection } from '../../lib/socket.js'
import { CHANNELS_KEY } from '../channels/useChannels.js'
import { backfillAll, receiveLive } from '../messages/store.js'
import {
  DIRECTORY_KEY,
  applyPresence,
  applyTyping,
  usePresenceHeartbeat,
  usePresenceSnapshot,
} from '../presence/usePresence.js'

/**
 * Wires the socket into the stores, once, for the whole signed-in session.
 *
 * Everything here has a REST route behind it: message events feed the same reducer the
 * backfill does, and channel events only say "your list is stale" so the list refetches.
 * A session whose socket never connects is slower, not broken.
 */
export function useRealtime(): void {
  const queryClient = useQueryClient()
  const generation = useConnection((s) => s.generation)

  usePresenceHeartbeat()
  usePresenceSnapshot()

  useEffect(() => {
    const socket = getSocket()

    const onMessage = (payload: unknown) => {
      const parsed = messageEventSchema.safeParse(payload)
      if (parsed.success) receiveLive(parsed.data.message)
    }
    const onChannels = () => void queryClient.invalidateQueries({ queryKey: CHANNELS_KEY })

    /**
     * A message changes somebody's badges, and badges are derived per viewer from the read
     * cursor — so the event says "look again" and the channel list answers it. Refetching
     * a list of channels for fifty people is cheaper than any scheme for keeping counts in
     * step client-side, and it cannot drift.
     */
    const onMessageAndBadges = (payload: unknown) => {
      onMessage(payload)
      onChannels()
    }

    const onPresence = (payload: unknown) => {
      const parsed = presenceChangedEventSchema.safeParse(payload)
      if (!parsed.success) return
      applyPresence(parsed.data.userId, parsed.data.state)
      // A status change arrives as presence, so the directory that holds it is stale too.
      void queryClient.invalidateQueries({ queryKey: DIRECTORY_KEY })
    }

    const onTyping = (payload: unknown) => {
      const parsed = typingChangedEventSchema.safeParse(payload)
      if (parsed.success) applyTyping(parsed.data.channelId, parsed.data.userIds)
    }

    socket.on(SOCKET_EVENTS.messageCreated, onMessageAndBadges)
    socket.on(SOCKET_EVENTS.messageUpdated, onMessage)
    socket.on(SOCKET_EVENTS.messageDeleted, onMessage)
    socket.on(SOCKET_EVENTS.channelChanged, onChannels)
    socket.on(SOCKET_EVENTS.membershipChanged, onChannels)
    socket.on(SOCKET_EVENTS.unreadChanged, onChannels)
    socket.on(SOCKET_EVENTS.presenceChanged, onPresence)
    socket.on(SOCKET_EVENTS.typingChanged, onTyping)

    return () => {
      socket.off(SOCKET_EVENTS.messageCreated, onMessageAndBadges)
      socket.off(SOCKET_EVENTS.messageUpdated, onMessage)
      socket.off(SOCKET_EVENTS.messageDeleted, onMessage)
      socket.off(SOCKET_EVENTS.channelChanged, onChannels)
      socket.off(SOCKET_EVENTS.membershipChanged, onChannels)
      socket.off(SOCKET_EVENTS.unreadChanged, onChannels)
      socket.off(SOCKET_EVENTS.presenceChanged, onPresence)
      socket.off(SOCKET_EVENTS.typingChanged, onTyping)
    }
  }, [queryClient])

  /**
   * Every reconnection, including the first. Whatever happened while the socket was
   * down is fetched by cursor for *every* open channel, not just the visible one — a
   * channel left behind would show a hole the moment you switched back to it.
   */
  useEffect(() => {
    if (generation === 0) return
    void backfillAll()
    void queryClient.invalidateQueries({ queryKey: CHANNELS_KEY })
    void queryClient.invalidateQueries({ queryKey: DIRECTORY_KEY })
  }, [generation, queryClient])
}
