import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, consumeReset } from '../../lib/api.js'
import { SESSION_KEY } from '../auth/useSession.js'

/**
 * The far end of a link from `admin:seed`, `admin:reset` or an admin's reset button.
 * Consuming it sets the password, kills every session the account held, and signs this
 * browser in — so the issuer never sees the password that gets chosen.
 */
export function SetPassword({ token }: { token: string }) {
  const [newPassword, setNewPassword] = useState('')
  const queryClient = useQueryClient()

  const submit = useMutation({
    mutationFn: () => consumeReset(token, newPassword),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: SESSION_KEY })
      window.location.assign('/')
    },
  })

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        submit.mutate()
      }}
    >
      <h2 className="text-lg font-semibold">Set your password</h2>

      <label className="flex flex-col gap-1 text-sm">
        New password
        <input
          name="newPassword"
          type="password"
          autoComplete="new-password"
          minLength={10}
          className="rounded border border-neutral-300 px-2 py-1"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
        />
      </label>

      <button
        type="submit"
        disabled={submit.isPending}
        className="self-start rounded bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
      >
        {submit.isPending ? 'Saving…' : 'Set password'}
      </button>

      {submit.error && (
        <p data-testid="set-password-error" role="alert" className="text-sm text-red-600">
          {submit.error instanceof ApiError
            ? submit.error.message
            : 'Could not set a password with this link'}
        </p>
      )}
    </form>
  )
}
