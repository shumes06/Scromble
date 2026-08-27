import { useQuery } from '@tanstack/react-query'
import { fetchHealth } from './lib/api.js'

export function App() {
  const health = useQuery({ queryKey: ['health'], queryFn: fetchHealth })

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-3 p-8">
      <h1 className="text-2xl font-semibold">Scromble</h1>
      <p data-testid="api-status" className="text-sm text-neutral-600">
        {health.isPending && 'Checking the API…'}
        {health.isError && 'API unreachable'}
        {health.data && `API ok · v${health.data.version}`}
      </p>
    </main>
  )
}
