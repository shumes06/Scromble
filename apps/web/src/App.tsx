import { LoginForm } from './features/auth/LoginForm.js'
import { SignedIn } from './features/auth/SignedIn.js'
import { useSession } from './features/auth/useSession.js'
import { AdminPanel } from './features/accounts/AdminPanel.js'
import { ChangePassword } from './features/accounts/ChangePassword.js'
import { ClaimInvite } from './features/accounts/ClaimInvite.js'
import { SetPassword } from './features/accounts/SetPassword.js'

/**
 * Two token-bearing paths and everything else. A real router arrives with Phase 3's
 * channels; until then a path match is the whole of it.
 */
function tokenRoute(pathname: string): { kind: 'invite' | 'set-password'; token: string } | null {
  const invite = /^\/invite\/(.+)$/.exec(pathname)
  if (invite?.[1]) return { kind: 'invite', token: decodeURIComponent(invite[1]) }

  const reset = /^\/set-password\/(.+)$/.exec(pathname)
  if (reset?.[1]) return { kind: 'set-password', token: decodeURIComponent(reset[1]) }

  return null
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-8">
      <h1 className="text-2xl font-semibold">Scromble</h1>
      {children}
    </main>
  )
}

export function App() {
  const route = tokenRoute(window.location.pathname)
  const session = useSession()

  if (route) {
    return (
      <Shell>
        {route.kind === 'invite' ? (
          <ClaimInvite token={route.token} />
        ) : (
          <SetPassword token={route.token} />
        )}
      </Shell>
    )
  }

  if (session.isPending) {
    return (
      <Shell>
        <p className="text-sm text-neutral-600">Loading…</p>
      </Shell>
    )
  }

  if (!session.data) {
    return (
      <Shell>
        <LoginForm />
      </Shell>
    )
  }

  const { user, passwordResetNotice } = session.data

  // While the flag is set the server refuses everything else, so the app shows nothing
  // else either.
  if (user.mustChangePassword) {
    return (
      <Shell>
        <SignedIn user={user} />
        <ChangePassword notice={passwordResetNotice} />
      </Shell>
    )
  }

  return (
    <Shell>
      <SignedIn user={user} />
      {user.role === 'admin' && <AdminPanel />}
      <details>
        <summary
          data-testid="change-password-toggle"
          className="cursor-pointer text-sm text-neutral-600"
        >
          Change your password
        </summary>
        <div className="pt-3">
          <ChangePassword notice={null} />
        </div>
      </details>
    </Shell>
  )
}
