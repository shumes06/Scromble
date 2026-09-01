import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { SOCKET_EVENTS, messageEventSchema } from '@scromble/shared'
import { getSocket, useConnection } from '../../lib/socket.js'
import { CHANNELS_KEY } from '../channels/useChannels.js'
import { backfillAll, receiveLive } from '../messages/store.js'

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

  useEffect(() => {
    const socket = getSocket()

    const onMessage = (payload: unknown) => {
      const parsed = messageEventSchema.safeParse(payload)
      if (parsed.success) receiveLive(parsed.data.message)
    }
    const onChannels = () => void queryClient.invalidateQueries({ queryKey: CHANNELS_KEY })

    socket.on(SOCKET_EVENTS.messageCreated, onMessage)
    socket.on(SOCKET_EVENTS.messageUpdated, onMessage)
    socket.on(SOCKET_EVENTS.messageDeleted, onMessage)
    socket.on(SOCKET_EVENTS.channelChanged, onChannels)
    socket.on(SOCKET_EVENTS.membershipChanged, onChannels)

    return () => {
      socket.off(SOCKET_EVENTS.messageCreated, onMessage)
      socket.off(SOCKET_EVENTS.messageUpdated, onMessage)
      socket.off(SOCKET_EVENTS.messageDeleted, onMessage)
      socket.off(SOCKET_EVENTS.channelChanged, onChannels)
      socket.off(SOCKET_EVENTS.membershipChanged, onChannels)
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
  }, [generation, queryClient])
}
