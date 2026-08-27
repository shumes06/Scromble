import { healthResponseSchema, type HealthResponse } from '@scromble/shared'

/** Same origin as the app: nginx (prod) and the Vite proxy (dev) both forward to the API. */
export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch('/health')
  if (!res.ok) throw new Error(`health check failed: ${res.status}`)
  return healthResponseSchema.parse(await res.json())
}
