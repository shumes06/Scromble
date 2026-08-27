import {
  apiErrorSchema,
  healthResponseSchema,
  loginResponseSchema,
  meResponseSchema,
  type HealthResponse,
  type LoginRequest,
  type LoginResponse,
  type MeResponse,
} from '@scromble/shared'
import type { z } from 'zod'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/** The CSRF cookie is deliberately readable; the server wants it echoed in a header. */
function csrfToken(): string | undefined {
  return document.cookie
    .split('; ')
    .find((c) => c.startsWith('scromble_csrf='))
    ?.slice('scromble_csrf='.length)
}

/**
 * Same origin as the app: nginx (prod) and the Vite proxy (dev) both forward to the API,
 * which is what keeps the session cookie scoped to the `chat.` host.
 */
async function request<T extends z.ZodTypeAny>(
  path: string,
  schema: T,
  init: RequestInit = {},
): Promise<z.infer<T>> {
  const headers = new Headers(init.headers)
  if (init.body) headers.set('Content-Type', 'application/json')
  const token = csrfToken()
  if (token) headers.set('X-CSRF-Token', token)

  const res = await fetch(path, { ...init, headers, credentials: 'same-origin' })

  if (!res.ok) {
    const parsed = apiErrorSchema.safeParse(await res.json().catch(() => null))
    throw new ApiError(
      res.status,
      parsed.success ? parsed.data.error.code : 'unknown',
      parsed.success ? parsed.data.error.message : `Request failed: ${res.status}`,
    )
  }

  if (res.status === 204) return undefined as z.infer<T>
  return schema.parse(await res.json())
}

export const fetchHealth = (): Promise<HealthResponse> => request('/health', healthResponseSchema)

export const fetchMe = (): Promise<MeResponse> => request('/api/auth/me', meResponseSchema)

export const login = (body: LoginRequest): Promise<LoginResponse> =>
  request('/api/auth/login', loginResponseSchema, { method: 'POST', body: JSON.stringify(body) })

export const logout = (): Promise<void> =>
  request('/api/auth/logout', meResponseSchema, { method: 'POST' }).then(() => undefined)
