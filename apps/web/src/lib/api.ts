import {
  apiErrorSchema,
  createInviteResponseSchema,
  healthResponseSchema,
  inviteListResponseSchema,
  issuedResetResponseSchema,
  loginResponseSchema,
  meResponseSchema,
  type ChangePasswordRequest,
  type ClaimInviteRequest,
  type CreateInviteResponse,
  type HealthResponse,
  type InviteSummary,
  type IssuedResetResponse,
  type LoginRequest,
  type LoginResponse,
  type MeResponse,
} from '@scromble/shared'
import { z } from 'zod'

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

  return schema.parse(res.status === 204 ? undefined : await res.json())
}

const empty = z.undefined()

export const fetchHealth = (): Promise<HealthResponse> => request('/health', healthResponseSchema)

export const fetchMe = (): Promise<MeResponse> => request('/api/auth/me', meResponseSchema)

export const login = (body: LoginRequest): Promise<LoginResponse> =>
  request('/api/auth/login', loginResponseSchema, { method: 'POST', body: JSON.stringify(body) })

export const logout = (): Promise<void> =>
  request('/api/auth/logout', empty, { method: 'POST' }).then(() => undefined)

// --- Invites -----------------------------------------------------------------

export const createInvite = (): Promise<CreateInviteResponse> =>
  request('/api/admin/invites', createInviteResponseSchema, { method: 'POST' })

export const listInvites = (): Promise<InviteSummary[]> =>
  request('/api/admin/invites', inviteListResponseSchema).then((r) => r.invites)

export const revokeInvite = (id: string): Promise<void> =>
  request(`/api/admin/invites/${id}/revoke`, empty, { method: 'POST' }).then(() => undefined)

/** 404 for unknown, expired, consumed and revoked alike — no form without a live invite. */
export const checkInvite = (token: string): Promise<{ valid: true }> =>
  request(`/api/invites/${encodeURIComponent(token)}`, z.object({ valid: z.literal(true) }))

export const claimInvite = (token: string, body: ClaimInviteRequest): Promise<LoginResponse> =>
  request(`/api/invites/${encodeURIComponent(token)}/claim`, loginResponseSchema, {
    method: 'POST',
    body: JSON.stringify(body),
  })

// --- Passwords ---------------------------------------------------------------

export const changePassword = (body: ChangePasswordRequest): Promise<void> =>
  request('/api/password/change', empty, {
    method: 'POST',
    body: JSON.stringify(body),
  }).then(() => undefined)

export const consumeReset = (token: string, newPassword: string): Promise<LoginResponse> =>
  request(`/api/password/reset/${encodeURIComponent(token)}`, loginResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ newPassword }),
  })

// --- Admin actions on a member ------------------------------------------------

export const resetMemberPassword = (handle: string): Promise<IssuedResetResponse> =>
  request(
    `/api/admin/users/${encodeURIComponent(handle)}/reset-password`,
    issuedResetResponseSchema,
    {
      method: 'POST',
    },
  )

export const deactivateMember = (handle: string): Promise<void> =>
  request(`/api/admin/users/${encodeURIComponent(handle)}/deactivate`, empty, {
    method: 'POST',
  }).then(() => undefined)
