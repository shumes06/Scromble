import { useState } from 'react'
import { ApiError } from '../../lib/api.js'
import { useLogin } from './useSession.js'

export function LoginForm() {
  const [handle, setHandle] = useState('')
  const [password, setPassword] = useState('')
  const signIn = useLogin()

  const message =
    signIn.error instanceof ApiError ? signIn.error.message : signIn.error ? 'Sign-in failed' : null

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        signIn.mutate({ handle: handle.trim().toLowerCase(), password })
      }}
    >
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
        Password
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          className="rounded border border-neutral-300 px-2 py-1"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>

      <button
        type="submit"
        disabled={signIn.isPending}
        className="rounded bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
      >
        {signIn.isPending ? 'Signing in…' : 'Sign in'}
      </button>

      {message && (
        <p data-testid="login-error" role="alert" className="text-sm text-red-600">
          {message}
        </p>
      )}
    </form>
  )
}
