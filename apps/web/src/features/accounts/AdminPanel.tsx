import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ApiError,
  createInvite,
  deactivateMember,
  listInvites,
  resetMemberPassword,
  revokeInvite,
} from '../../lib/api.js'

const INVITES_KEY = ['invites']

/**
 * Everything an admin can do, which is deliberately short: invite members, revoke an
 * invite, reset a member's password, deactivate a member. There is no control here for
 * creating or promoting an admin, because no web route does that (invariant 2), and the
 * member actions are addressed by handle rather than picked from a directory — the
 * directory is Phase 8's.
 */
export function AdminPanel() {
  const [handle, setHandle] = useState('')
  const [issuedUrl, setIssuedUrl] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: INVITES_KEY })

  const invites = useQuery({ queryKey: INVITES_KEY, queryFn: listInvites })

  const invite = useMutation({
    mutationFn: createInvite,
    onSuccess: (result) => {
      // Shown once: only the hash was stored, so there is no second chance to read it.
      setIssuedUrl(result.url)
      refresh()
    },
  })

  const revoke = useMutation({ mutationFn: revokeInvite, onSuccess: refresh })

  const reset = useMutation({
    mutationFn: () => resetMemberPassword(handle.trim().toLowerCase()),
    onSuccess: (result) => setIssuedUrl(result.url),
  })

  const deactivate = useMutation({
    mutationFn: () => deactivateMember(handle.trim().toLowerCase()),
  })

  const failure = [invite.error, revoke.error, reset.error, deactivate.error].find(Boolean)

  return (
    <section className="flex flex-col gap-4 border-t border-neutral-200 pt-4">
      <h2 className="text-lg font-semibold">Admin</h2>

      <button
        type="button"
        onClick={() => invite.mutate()}
        disabled={invite.isPending}
        className="self-start rounded bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
      >
        Create member invite
      </button>

      {issuedUrl && (
        <p
          data-testid="issued-url"
          className="break-all rounded bg-neutral-100 p-2 font-mono text-xs"
        >
          {issuedUrl}
        </p>
      )}

      <div className="flex flex-col gap-2">
        <label className="flex flex-col gap-1 text-sm">
          Member handle
          <input
            name="memberHandle"
            className="rounded border border-neutral-300 px-2 py-1"
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
          />
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => reset.mutate()}
            disabled={!handle || reset.isPending}
            className="rounded border border-neutral-300 px-3 py-1.5 text-sm disabled:opacity-50"
          >
            Reset password
          </button>
          <button
            type="button"
            onClick={() => deactivate.mutate()}
            disabled={!handle || deactivate.isPending}
            className="rounded border border-neutral-300 px-3 py-1.5 text-sm disabled:opacity-50"
          >
            Deactivate
          </button>
        </div>
        {deactivate.isSuccess && (
          <p data-testid="deactivate-ok" className="text-sm text-green-700">
            Deactivated. Their messages and files are untouched.
          </p>
        )}
      </div>

      {failure && (
        <p data-testid="admin-error" role="alert" className="text-sm text-red-600">
          {failure instanceof ApiError ? failure.message : 'Something went wrong'}
        </p>
      )}

      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold">Invites</h3>
        <ul data-testid="invite-list" className="flex flex-col gap-1 text-sm">
          {invites.data?.map((row) => (
            <li key={row.id} className="flex items-center gap-2">
              <span className="font-mono text-xs">{row.status}</span>
              <span className="text-neutral-600">
                by @{row.createdByHandle}
                {row.claimedByHandle ? ` → @${row.claimedByHandle}` : ''}
              </span>
              {row.status === 'pending' && (
                <button
                  type="button"
                  onClick={() => revoke.mutate(row.id)}
                  className="rounded border border-neutral-300 px-2 py-0.5 text-xs"
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
          {invites.data?.length === 0 && <li className="text-neutral-600">None yet.</li>}
        </ul>
      </div>
    </section>
  )
}
