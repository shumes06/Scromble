import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Channel, CreateChannelRequest } from '@scromble/shared'
import * as api from '../../lib/api.js'

export const CHANNELS_KEY = ['channels']

/** Cold load and the source of truth for the sidebar; socket events only invalidate it. */
export function useChannels() {
  return useQuery<Channel[]>({ queryKey: CHANNELS_KEY, queryFn: api.fetchChannels })
}

export function useCreateChannel() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: CreateChannelRequest) => api.createChannel(body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CHANNELS_KEY }),
  })
}

export function useJoinChannel() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ref: string) => api.joinChannel(ref),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CHANNELS_KEY }),
  })
}

export function useLeaveChannel() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ref: string) => api.leaveChannel(ref),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CHANNELS_KEY }),
  })
}

export function useArchiveChannel() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ref: string) => api.archiveChannel(ref),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CHANNELS_KEY }),
  })
}

export function useAddChannelMember() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ ref, handle }: { ref: string; handle: string }) =>
      api.addChannelMember(ref, handle),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CHANNELS_KEY }),
  })
}

export function useMuteChannel() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ ref, muted }: { ref: string; muted: boolean }) => api.setMuted(ref, muted),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CHANNELS_KEY }),
  })
}
