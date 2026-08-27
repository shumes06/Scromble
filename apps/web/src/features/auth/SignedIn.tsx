import type { SessionUser } from '@scromble/shared'
import { useLogout } from './useSession.js'

export function SignedIn({ user }: { user: SessionUser }) {
  const signOut = useLogout()

  return (
    <div className="flex flex-col gap-3">
      <p data-testid="signed-in-as" className="text-sm">
        Signed in as <strong>{user.displayName}</strong> (@{user.handle}) · {user.role}
      </p>

      <button
        type="button"
        onClick={() => signOut.mutate()}
        disabled={signOut.isPending}
        className="self-start rounded border border-neutral-300 px-3 py-1.5 text-sm disabled:opacity-50"
      >
        Sign out
      </button>
    </div>
  )
}
