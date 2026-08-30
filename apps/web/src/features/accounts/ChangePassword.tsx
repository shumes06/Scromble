import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { PasswordResetNotice } from '@scromble/shared'
import { ApiError, changePassword } from '../../lib/api.js'
import { SESSION_KEY } from '../auth/useSession.js'

/**
 * Always asks for the current password, even though the caller already holds a session.
 * That re-authentication is what stops a borrowed unlocked laptop from becoming a
 * permanent account takeover.
 */
export function ChangePassword({ notice }: { notice: PasswordResetNotice | null }) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const queryClient = useQueryClient()

  const change = useMutation({
    mutationFn: changePassword,
    onSuccess: () => {
      setCurrentPassword('')
      setNewPassword('')
      queryClient.invalidateQueries({ queryKey: SESSION_KEY })
    },
  })

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        change.mutate({ currentPassword, newPassword })
      }}
    >
      <h2 className="text-lg font-semibold">Change your password</h2>

      {notice && (
        <p data-testid="reset-notice" className="rounded bg-amber-50 p-2 text-sm text-amber-900">
          Your password was reset by {notice.byDisplayName} (@{notice.byHandle}) on{' '}
          {new Date(notice.at).toLocaleString()}. Choose a new one they have never seen.
        </p>
      )}

      <label className="flex flex-col gap-1 text-sm">
        Current password
        <input
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          className="rounded border border-neutral-300 px-2 py-1"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
        />
      </label>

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
        disabled={change.isPending}
        className="self-start rounded bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
      >
        {change.isPending ? 'Saving…' : 'Change password'}
      </button>

      {change.isSuccess && (
        <p data-testid="change-password-ok" className="text-sm text-green-700">
          Password changed. Every other session was signed out.
        </p>
      )}
      {change.error && (
        <p data-testid="change-password-error" role="alert" className="text-sm text-red-600">
          {change.error instanceof ApiError ? change.error.message : 'Could not change password'}
        </p>
      )}
    </form>
  )
}
