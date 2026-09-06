import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { SessionUser } from '@scromble/shared'
import * as api from '../../lib/api.js'
import { SESSION_KEY } from '../auth/useSession.js'
import { DIRECTORY_KEY, useDirectory } from './usePresence.js'

/** A status is public to the workspace, so saving one refreshes everyone's directory. */
export function StatusEditor({ viewer }: { viewer: SessionUser }) {
  const directory = useDirectory()
  const mine = directory.data?.find((u) => u.id === viewer.id)

  const [emoji, setEmoji] = useState(mine?.statusEmoji ?? '')
  const [text, setText] = useState(mine?.statusText ?? '')
  const queryClient = useQueryClient()

  const save = useMutation({
    mutationFn: api.updateStatus,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: DIRECTORY_KEY })
      void queryClient.invalidateQueries({ queryKey: SESSION_KEY })
    },
  })

  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate({ statusEmoji: emoji.trim() || null, statusText: text.trim() || null })
      }}
    >
      <input
        aria-label="Status emoji"
        placeholder="🎧"
        value={emoji}
        onChange={(e) => setEmoji(e.target.value)}
        className="w-14 rounded border border-neutral-300 px-2 py-1 text-sm"
      />
      <input
        aria-label="Status"
        placeholder="What you are up to"
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="flex-1 rounded border border-neutral-300 px-2 py-1 text-sm"
      />
      <button
        type="submit"
        disabled={save.isPending}
        className="rounded bg-neutral-900 px-2 py-1 text-xs text-white disabled:opacity-50"
      >
        Save status
      </button>
      {save.isSuccess && (
        <span data-testid="status-saved" className="text-xs text-green-700">
          saved
        </span>
      )}
    </form>
  )
}
