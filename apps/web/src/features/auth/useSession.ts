import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { LoginRequest, SessionUser } from '@scromble/shared'
import { ApiError, fetchMe, login, logout } from '../../lib/api.js'

const SESSION_KEY = ['session']

/** null means "definitely signed out"; undefined means "still asking". */
export function useSession() {
  return useQuery<SessionUser | null>({
    queryKey: SESSION_KEY,
    retry: false,
    queryFn: async () => {
      try {
        return (await fetchMe()).user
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
    onSuccess: (result) => queryClient.setQueryData(SESSION_KEY, result.user),
  })
}

export function useLogout() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: logout,
    onSuccess: () => queryClient.setQueryData(SESSION_KEY, null),
  })
}
