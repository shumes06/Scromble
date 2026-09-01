import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CustomEmoji } from '@scromble/shared'
import * as api from '../../lib/api.js'

export const EMOJI_KEY = ['custom-emoji']

/**
 * Workspace-wide and rarely changing, so it is fetched once and kept. Messages carry
 * reactions as `:name:`; the map is how a name becomes an image at render time, and a
 * name with no image left falls back to showing the name.
 */
export function useCustomEmoji() {
  const query = useQuery<CustomEmoji[]>({ queryKey: EMOJI_KEY, queryFn: api.fetchCustomEmoji })
  const list = useMemo(() => query.data ?? [], [query.data])
  const byName = useMemo(() => new Map(list.map((e) => [e.name, e])), [list])
  return { list, byName }
}

export function useUploadCustomEmoji() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ name, file }: { name: string; file: File }) => api.uploadCustomEmoji(name, file),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: EMOJI_KEY }),
  })
}
