import {
  apiErrorSchema,
  channelListResponseSchema,
  channelMemberListResponseSchema,
  channelResponseSchema,
  createInviteResponseSchema,
  healthResponseSchema,
  inviteListResponseSchema,
  issuedResetResponseSchema,
  loginResponseSchema,
  meResponseSchema,
  messageChangesSchema,
  messagePageSchema,
  messageResponseSchema,
  type ChangePasswordRequest,
  type Channel,
  type ChannelMember,
  type ClaimInviteRequest,
  type CreateChannelRequest,
  type CreateInviteResponse,
  type HealthResponse,
  type InviteSummary,
  type IssuedResetResponse,
  type LoginRequest,
  type LoginResponse,
  type MeResponse,
  type Message,
  type MessageChanges,
  type MessagePage,
  type SendMessageRequest,
  type ThreadResponse,
  type UpdateChannelRequest,
  customEmojiListResponseSchema,
  threadResponseSchema,
  uploadResponseSchema,
  type Attachment,
  type CustomEmoji,
  directoryResponseSchema,
  presenceListResponseSchema,
  pushConfigResponseSchema,
  type DirectoryUser,
  type MarkReadRequest,
  type PresenceListResponse,
  type PushSubscriptionInput,
  type UpdateStatusRequest,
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

// --- Channels ----------------------------------------------------------------

export const fetchChannels = (): Promise<Channel[]> =>
  request('/api/channels', channelListResponseSchema).then((r) => r.channels)

export const fetchChannel = (ref: string): Promise<Channel> =>
  request(`/api/channels/${encodeURIComponent(ref)}`, channelResponseSchema).then((r) => r.channel)

export const createChannel = (body: CreateChannelRequest): Promise<Channel> =>
  request('/api/channels', channelResponseSchema, {
    method: 'POST',
    body: JSON.stringify(body),
  }).then((r) => r.channel)

export const updateChannel = (ref: string, body: UpdateChannelRequest): Promise<Channel> =>
  request(`/api/channels/${encodeURIComponent(ref)}`, channelResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(body),
  }).then((r) => r.channel)

export const archiveChannel = (ref: string): Promise<Channel> =>
  request(`/api/channels/${encodeURIComponent(ref)}/archive`, channelResponseSchema, {
    method: 'POST',
  }).then((r) => r.channel)

export const joinChannel = (ref: string): Promise<Channel> =>
  request(`/api/channels/${encodeURIComponent(ref)}/join`, channelResponseSchema, {
    method: 'POST',
  }).then((r) => r.channel)

export const leaveChannel = (ref: string): Promise<void> =>
  request(`/api/channels/${encodeURIComponent(ref)}/leave`, empty, { method: 'POST' }).then(
    () => undefined,
  )

export const fetchChannelMembers = (ref: string): Promise<ChannelMember[]> =>
  request(`/api/channels/${encodeURIComponent(ref)}/members`, channelMemberListResponseSchema).then(
    (r) => r.members,
  )

export const addChannelMember = (ref: string, handle: string): Promise<ChannelMember[]> =>
  request(`/api/channels/${encodeURIComponent(ref)}/members`, channelMemberListResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ handle }),
  }).then((r) => r.members)

// --- Messages ----------------------------------------------------------------

/** Cold load, and paging further back. Works with no socket at all — that is the point. */
export const fetchMessages = (
  ref: string,
  opts: { before?: number; limit?: number } = {},
): Promise<MessagePage> => {
  const query = new URLSearchParams()
  if (opts.before !== undefined) query.set('before', String(opts.before))
  if (opts.limit !== undefined) query.set('limit', String(opts.limit))
  const suffix = query.size > 0 ? `?${query}` : ''
  return request(`/api/channels/${encodeURIComponent(ref)}/messages${suffix}`, messagePageSchema)
}

/** The REST twin of every message event: everything that changed above `since`. */
export const fetchChanges = (ref: string, since: number, limit?: number): Promise<MessageChanges> => {
  const query = new URLSearchParams({ since: String(since) })
  if (limit !== undefined) query.set('limit', String(limit))
  return request(`/api/channels/${encodeURIComponent(ref)}/changes?${query}`, messageChangesSchema)
}

export const sendMessage = (ref: string, body: SendMessageRequest): Promise<Message> =>
  request(`/api/channels/${encodeURIComponent(ref)}/messages`, messageResponseSchema, {
    method: 'POST',
    body: JSON.stringify(body),
  }).then((r) => r.message)

export const editMessage = (id: string, body: string): Promise<Message> =>
  request(`/api/messages/${encodeURIComponent(id)}`, messageResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify({ body }),
  }).then((r) => r.message)

export const deleteMessage = (id: string): Promise<Message> =>
  request(`/api/messages/${encodeURIComponent(id)}`, messageResponseSchema, {
    method: 'DELETE',
  }).then((r) => r.message)


// --- Threads, reactions and files --------------------------------------------

export const fetchThread = (parentId: string): Promise<ThreadResponse> =>
  request(`/api/messages/${encodeURIComponent(parentId)}/thread`, threadResponseSchema)

/** Toggles: the same call adds a reaction and takes it back. */
export const toggleReaction = (messageId: string, emoji: string): Promise<Message> =>
  request(`/api/messages/${encodeURIComponent(messageId)}/reactions`, messageResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ emoji }),
  }).then((r) => r.message)

/**
 * Uploaded before the message that carries it, so the send has a real attachment id to
 * claim and the optimistic copy never shows an image that is still climbing the wire.
 */
export async function uploadAttachment(file: File): Promise<Attachment> {
  const form = new FormData()
  form.append('file', file)

  const headers = new Headers()
  const token = csrfToken()
  if (token) headers.set('X-CSRF-Token', token)

  // No Content-Type: the browser sets it, with the multipart boundary.
  const res = await fetch('/api/uploads', {
    method: 'POST',
    headers,
    body: form,
    credentials: 'same-origin',
  })

  if (!res.ok) {
    const parsed = apiErrorSchema.safeParse(await res.json().catch(() => null))
    throw new ApiError(
      res.status,
      parsed.success ? parsed.data.error.code : 'unknown',
      parsed.success ? parsed.data.error.message : `Upload failed: ${res.status}`,
    )
  }

  return uploadResponseSchema.parse(await res.json()).attachment
}

export const fetchCustomEmoji = (): Promise<CustomEmoji[]> =>
  request('/api/emoji', customEmojiListResponseSchema).then((r) => r.emoji)

export async function uploadCustomEmoji(name: string, file: File): Promise<void> {
  const form = new FormData()
  form.append('name', name)
  form.append('file', file)

  const headers = new Headers()
  const token = csrfToken()
  if (token) headers.set('X-CSRF-Token', token)

  const res = await fetch('/api/emoji', {
    method: 'POST',
    headers,
    body: form,
    credentials: 'same-origin',
  })

  if (!res.ok) {
    const parsed = apiErrorSchema.safeParse(await res.json().catch(() => null))
    throw new ApiError(
      res.status,
      parsed.success ? parsed.data.error.code : 'unknown',
      parsed.success ? parsed.data.error.message : `Upload failed: ${res.status}`,
    )
  }
}


// --- Unread state and preferences --------------------------------------------

/** The only write that changes an unread count: the counts themselves are derived. */
export const markRead = (ref: string, body: MarkReadRequest): Promise<Channel> =>
  request(`/api/channels/${encodeURIComponent(ref)}/read`, channelResponseSchema, {
    method: 'POST',
    body: JSON.stringify(body),
  }).then((r) => r.channel)

export const setMuted = (ref: string, muted: boolean): Promise<Channel> =>
  request(`/api/channels/${encodeURIComponent(ref)}/mute`, channelResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ muted }),
  }).then((r) => r.channel)

// --- Direct messages ---------------------------------------------------------

/** Find or create, so clicking a name works without knowing whether it exists yet. */
export const openDm = (handles: string[]): Promise<Channel> =>
  request('/api/dms', channelResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ handles }),
  }).then((r) => r.channel)

export const fetchDirectory = (): Promise<DirectoryUser[]> =>
  request('/api/directory', directoryResponseSchema).then((r) => r.users)

// --- Presence, typing and status ---------------------------------------------

export const fetchPresence = (): Promise<PresenceListResponse> =>
  request('/api/presence', presenceListResponseSchema)

export const updateStatus = (body: UpdateStatusRequest): Promise<void> =>
  request('/api/me/status', z.object({ statusText: z.string().nullable(), statusEmoji: z.string().nullable() }), {
    method: 'PATCH',
    body: JSON.stringify(body),
  }).then(() => undefined)

/** The REST twin of the typing socket event, for a client with no socket. */
export const sendTyping = (ref: string): Promise<void> =>
  request(`/api/channels/${encodeURIComponent(ref)}/typing`, empty, { method: 'POST' }).then(
    () => undefined,
  )

// --- Web Push ----------------------------------------------------------------

/** Null when the deployment has no VAPID keys, which turns the feature off cleanly. */
export const fetchPushConfig = (): Promise<{ publicKey: string | null }> =>
  request('/api/push/config', pushConfigResponseSchema)

export const subscribeToPush = (body: PushSubscriptionInput): Promise<void> =>
  request('/api/push/subscribe', empty, {
    method: 'POST',
    body: JSON.stringify(body),
  }).then(() => undefined)

export const unsubscribeFromPush = (endpoint: string): Promise<void> =>
  request('/api/push/unsubscribe', empty, {
    method: 'POST',
    body: JSON.stringify({ endpoint }),
  }).then(() => undefined)
