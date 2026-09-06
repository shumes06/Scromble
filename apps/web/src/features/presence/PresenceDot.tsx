import type { PresenceState } from '@scromble/shared'
import { usePresenceStore } from './usePresence.js'

const COLOURS: Record<PresenceState, string> = {
  online: 'bg-green-500',
  away: 'bg-amber-400',
}

/** Absence is offline, which is a hollow ring rather than a colour. */
export function PresenceDot({ userId }: { userId: string }) {
  const state = usePresenceStore((s) => s.states[userId])

  return (
    <span
      data-testid="presence-dot"
      data-user={userId}
      data-state={state ?? 'offline'}
      title={state ?? 'offline'}
      className={`inline-block size-2 shrink-0 rounded-full ${
        state ? COLOURS[state] : 'border border-neutral-400'
      }`}
    />
  )
}
