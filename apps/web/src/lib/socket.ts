import { io, type Socket } from 'socket.io-client'
import { create } from 'zustand'

/**
 * Same origin as the app, so the session cookie rides along and no CORS or token
 * handshake is needed. The server refuses a handshake from any other origin.
 */
let socket: Socket | null = null

type ConnectionState = {
  connected: boolean
  /** Bumped on every *re*-connection, so hooks can backfill without a race. */
  generation: number
}

export const useConnection = create<ConnectionState>(() => ({ connected: false, generation: 0 }))

export function getSocket(): Socket {
  if (socket) return socket

  socket = io({
    // Reconnection is the normal case through a tunnel, not an exception (roadmap §2).
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5_000,
    withCredentials: true,
  })

  socket.on('connect', () => {
    useConnection.setState((s) => ({ connected: true, generation: s.generation + 1 }))
  })
  socket.on('disconnect', () => useConnection.setState({ connected: false }))

  return socket
}

export function closeSocket(): void {
  socket?.close()
  socket = null
  useConnection.setState({ connected: false, generation: 0 })
}
