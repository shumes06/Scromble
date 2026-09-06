import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { create } from 'zustand'
import {
  CLIENT_EVENTS,
  PRESENCE_HEARTBEAT_MS,
  TYPING_PING_MS,
  type DirectoryUser,
  type PresenceState,
} from '@scromble/shared'
import * as api from '../../lib/api.js'
import { getSocket, useConnection } from '../../lib/socket.js'

type PresenceStore = {
  /** Absence means offline: there is no entry for somebody who is not connected. */
  states: Record<string, PresenceState>
  typing: Record<string, string[]>
}

export const usePresenceStore = create<PresenceStore>(() => ({ states: {}, typing: {} }))

export function applyPresence(userId: string, state: PresenceState | null): void {
  usePresenceStore.setState((store) => {
    const states = { ...store.states }
    if (state === null) delete states[userId]
    else states[userId] = state
    return { states }
  })
}

export function applyTyping(channelId: string, userIds: string[]): void {
  usePresenceStore.setState((store) => ({ typing: { ...store.typing, [channelId]: userIds } }))
}

export function resetPresence(): void {
  usePresenceStore.setState({ states: {}, typing: {} })
}

export const DIRECTORY_KEY = ['directory']

/** Everyone the workspace has, for names, statuses and starting a DM. */
export function useDirectory() {
  return useQuery<DirectoryUser[]>({ queryKey: DIRECTORY_KEY, queryFn: api.fetchDirectory })
}

/**
 * Says whether this tab is watching or merely connected.
 *
 * The distinction is load-bearing rather than decorative: `@here` resolves against who is
 * online at the moment a message is sent, so a tab sitting in the background should not
 * be counted as present for it.
 */
export function usePresenceHeartbeat(): void {
  const generation = useConnection((s) => s.generation)

  useEffect(() => {
    const beat = () => {
      const state: PresenceState = document.visibilityState === 'visible' ? 'online' : 'away'
      getSocket().emit(CLIENT_EVENTS.heartbeat, { state })
    }

    beat()
    const timer = setInterval(beat, PRESENCE_HEARTBEAT_MS)
    // Switching tabs should register at once, not at the next beat.
    document.addEventListener('visibilitychange', beat)

    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', beat)
    }
    // Re-announced on every reconnection: the server forgot us while we were away.
  }, [generation])
}

/** A cold load still has to draw the dots, so presence is fetched as well as streamed. */
export function usePresenceSnapshot(): void {
  const generation = useConnection((s) => s.generation)

  useEffect(() => {
    void api.fetchPresence().then(({ present }) => {
      usePresenceStore.setState({
        states: Object.fromEntries(present.map((p) => [p.userId, p.state])),
      })
    })
  }, [generation])
}

/**
 * Rate-limited to one ping per interval. Typing is a fact about the last few seconds and
 * expires on its own, so there is nothing to send on every keystroke — and nothing to
 * send a "stop" for either.
 */
export function createTypingSignal(channelId: string): () => void {
  let lastSent = 0
  return () => {
    const now = Date.now()
    if (now - lastSent < TYPING_PING_MS) return
    lastSent = now
    getSocket().emit(CLIENT_EVENTS.typing, { channelId })
  }
}
