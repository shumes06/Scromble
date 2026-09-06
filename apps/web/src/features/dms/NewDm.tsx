import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { SessionUser } from '@scromble/shared'
import { ApiError } from '../../lib/api.js'
import * as api from '../../lib/api.js'
import { channelPath, navigate } from '../../lib/route.js'
import { CHANNELS_KEY } from '../channels/useChannels.js'
import { PresenceDot } from '../presence/PresenceDot.js'
import { useDirectory } from '../presence/usePresence.js'

/**
 * Opening a DM is find-or-create, so clicking a name works whether or not that
 * conversation already exists — the client never has to remember which.
 */
export function NewDm({ viewer }: { viewer: SessionUser }) {
  const [picked, setPicked] = useState<string[]>([])
  const directory = useDirectory()
  const queryClient = useQueryClient()

  const open = useMutation({
    mutationFn: (handles: string[]) => api.openDm(handles),
    onSuccess: (channel) => {
      void queryClient.invalidateQueries({ queryKey: CHANNELS_KEY })
      setPicked([])
      navigate(channelPath(channel.slug))
    },
  })

  const people = (directory.data ?? []).filter((u) => !u.deactivated && u.id !== viewer.id)

  return (
    <div className="flex flex-col gap-1">
      <ul data-testid="directory" className="max-h-40 overflow-y-auto">
        {people.map((person) => {
          const chosen = picked.includes(person.handle)
          return (
            <li key={person.id}>
              <button
                type="button"
                data-testid={`person-${person.handle}`}
                data-picked={chosen}
                onClick={() =>
                  setPicked((prev) =>
                    chosen ? prev.filter((h) => h !== person.handle) : [...prev, person.handle],
                  )
                }
                className={`flex w-full items-center gap-1 rounded px-2 py-1 text-left text-sm ${
                  chosen ? 'bg-neutral-200' : 'hover:bg-neutral-100'
                }`}
              >
                <PresenceDot userId={person.id} />
                <span className="truncate">{person.displayName}</span>
                {person.statusEmoji && <span aria-hidden>{person.statusEmoji}</span>}
              </button>
            </li>
          )
        })}
      </ul>

      <button
        type="button"
        data-testid="open-dm"
        disabled={picked.length === 0 || open.isPending}
        onClick={() => open.mutate(picked)}
        className="rounded bg-neutral-900 px-2 py-1 text-xs text-white disabled:opacity-50"
      >
        {picked.length > 1 ? `Message ${picked.length} people` : 'Message'}
      </button>

      {open.error && (
        <p role="alert" data-testid="dm-error" className="text-xs text-red-600">
          {open.error instanceof ApiError ? open.error.message : 'Could not open that'}
        </p>
      )}
    </div>
  )
}
