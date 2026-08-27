import { LoginForm } from './features/auth/LoginForm.js'
import { SignedIn } from './features/auth/SignedIn.js'
import { useSession } from './features/auth/useSession.js'

export function App() {
  const session = useSession()

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-8">
      <h1 className="text-2xl font-semibold">Scromble</h1>

      {session.isPending && <p className="text-sm text-neutral-600">Loading…</p>}
      {session.isSuccess && (session.data ? <SignedIn user={session.data} /> : <LoginForm />)}
    </main>
  )
}
