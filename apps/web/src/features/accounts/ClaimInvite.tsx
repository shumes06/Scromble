import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, checkInvite, claimInvite } from '../../lib/api.js'
import { SESSION_KEY } from '../auth/useSession.js'

/**
 * The form is rendered only after the server confirms the invite is live. An unknown,
 * expired, consumed or revoked token all come back 404 and get the same flat line —
 * no form, and nothing that distinguishes the four cases.
 */
export function ClaimInvite({ token }: { token: string }) {
  const [handle, setHandle] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const queryClient = useQueryClient()

  const invite = useQuery({
    queryKey: ['invite', token],
    retry: false,
    queryFn: () => checkInvite(token),
  })

  const claim = useMutation({
    mutationFn: () =>
      claimInvite(token, { handle: handle.trim().toLowerCase(), displayName, password }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: SESSION_KEY })
      window.location.assign('/')
    },
  })

  if (invite.isPending) return <p className="text-sm text-neutral-600">Checking the link…</p>
  if (invite.isError) {
    return (
      <p data-testid="invite-invalid" className="text-sm text-neutral-700">
        This invite link is not valid.
      </p>
    )
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        claim.mutate()
      }}
    >
      <h2 className="text-lg font-semibold">Claim your invite</h2>

      <label className="flex flex-col gap-1 text-sm">
        Handle
        <input
          name="handle"
          autoComplete="username"
          className="rounded border border-neutral-300 px-2 py-1"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
        />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Display name
        <input
          name="displayName"
          className="rounded border border-neutral-300 px-2 py-1"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
        />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Password
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={10}
          className="rounded border border-neutral-300 px-2 py-1"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>

      <button
        type="submit"
        disabled={claim.isPending}
        className="self-start rounded bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
      >
        {claim.isPending ? 'Creating…' : 'Create account'}
      </button>

      {claim.error && (
        <p data-testid="claim-error" role="alert" className="text-sm text-red-600">
          {claim.error instanceof ApiError ? claim.error.message : 'Could not claim this invite'}
        </p>
      )}
    </form>
  )
}
