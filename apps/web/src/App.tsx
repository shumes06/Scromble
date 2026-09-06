import { usePath } from './lib/route.js'
import { LoginForm } from './features/auth/LoginForm.js'
import { Workspace } from './features/messages/Workspace.js'
import { SignedIn } from './features/auth/SignedIn.js'
import { useSession } from './features/auth/useSession.js'
import { AdminPanel } from './features/accounts/AdminPanel.js'
import { ChangePassword } from './features/accounts/ChangePassword.js'
import { ClaimInvite } from './features/accounts/ClaimInvite.js'
import { EmojiManager } from './features/emoji/EmojiManager.js'
import { PushToggle } from './features/notifications/PushToggle.js'
import { StatusEditor } from './features/presence/StatusEditor.js'
import { SetPassword } from './features/accounts/SetPassword.js'

/**
 * Two token-bearing paths, both of which have to work before there is a session to
 * speak of, so they are matched before anything else is asked.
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
  const path = usePath()
  const route = tokenRoute(path)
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
    <div className="flex h-screen flex-col">
      <div className="flex items-center gap-4 border-b border-neutral-200 px-3 py-2">
        <SignedIn user={user} />
        {user.role === 'admin' && (
          <details className="text-sm">
            <summary data-testid="admin-toggle" className="cursor-pointer text-neutral-600">
              Admin
            </summary>
            <div className="absolute z-10 mt-2 w-96 rounded border border-neutral-200 bg-white p-3 shadow">
              <AdminPanel />
            </div>
          </details>
        )}
        <details className="text-sm">
          <summary data-testid="preferences-toggle" className="cursor-pointer text-neutral-600">
            You
          </summary>
          <div className="absolute z-10 mt-2 w-96 rounded border border-neutral-200 bg-white p-3 shadow">
            <div className="flex flex-col gap-3">
              <StatusEditor viewer={user} />
              <PushToggle />
            </div>
          </div>
        </details>
        <details className="text-sm">
          <summary data-testid="emoji-toggle" className="cursor-pointer text-neutral-600">
            Emoji
          </summary>
          <div className="absolute z-10 mt-2 w-96 rounded border border-neutral-200 bg-white p-3 shadow">
            <EmojiManager />
          </div>
        </details>
        <details className="text-sm">
          <summary
            data-testid="change-password-toggle"
            className="cursor-pointer text-neutral-600"
          >
            Change your password
          </summary>
          <div className="absolute z-10 mt-2 w-96 rounded border border-neutral-200 bg-white p-3 shadow">
            <ChangePassword notice={null} />
          </div>
        </details>
      </div>

      <div className="min-h-0 flex-1">
        <Workspace viewer={user} />
      </div>
    </div>
  )
}
