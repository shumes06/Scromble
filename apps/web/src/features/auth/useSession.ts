import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { LoginRequest, MeResponse } from '@scromble/shared'
import { ApiError, fetchMe, login, logout } from '../../lib/api.js'

export const SESSION_KEY = ['session']

/** null means "definitely signed out"; pending means "still asking". */
export function useSession() {
  return useQuery<MeResponse | null>({
    queryKey: SESSION_KEY,
    retry: false,
    queryFn: async () => {
      try {
        return await fetchMe()
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null
        throw err
      }
    },
  })
}

export function useLogin() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: LoginRequest) => login(body),
    // Refetch rather than write the login payload in: /me carries the reset notice too.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SESSION_KEY }),
  })
}

export function useLogout() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: logout,
    onSuccess: () => queryClient.setQueryData(SESSION_KEY, null),
  })
}
