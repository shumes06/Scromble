import { z } from 'zod'
import { handleSchema } from './auth.js'

/**
 * Ten characters, no composition rules. The threat here is a friend guessing another
 * friend's password, not an offline attack on a stolen database — Argon2id handles
 * that. Length beats character classes for a group that has to remember these.
 */
export const passwordSchema = z.string().min(10).max(1024)
export const displayNameSchema = z.string().trim().min(1).max(64)

// --- Invites -----------------------------------------------------------------

/**
 * Deliberately no `role` field. Invites only ever grant `member`; an admin who could
 * choose the role could manufacture a peer, and the invite tree would stop being
 * rooted in physical access to the machine (security invariant 2).
 */
export const createInviteResponseSchema = z.object({
  id: z.string().uuid(),
  /** The full claim URL. Shown once — only its hash is stored. */
  url: z.string(),
  expiresAt: z.string(),
})
export type CreateInviteResponse = z.infer<typeof createInviteResponseSchema>

export const inviteStatusSchema = z.enum(['pending', 'claimed', 'revoked', 'expired'])

export const inviteSummarySchema = z.object({
  id: z.string().uuid(),
  status: inviteStatusSchema,
  createdByHandle: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  claimedByHandle: z.string().nullable(),
})
export type InviteSummary = z.infer<typeof inviteSummarySchema>

export const inviteListResponseSchema = z.object({ invites: z.array(inviteSummarySchema) })

export const claimInviteRequestSchema = z.object({
  handle: handleSchema,
  displayName: displayNameSchema,
  password: passwordSchema,
})
export type ClaimInviteRequest = z.infer<typeof claimInviteRequestSchema>

// --- Passwords ---------------------------------------------------------------

export const changePasswordRequestSchema = z.object({
  // Re-authentication. Holding a session is not enough: it is what stops a borrowed
  // unlocked laptop from becoming a permanent account takeover.
  currentPassword: z.string().min(1).max(1024),
  newPassword: passwordSchema,
})
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>

export const consumeResetRequestSchema = z.object({ newPassword: passwordSchema })
export type ConsumeResetRequest = z.infer<typeof consumeResetRequestSchema>

export const issuedResetResponseSchema = z.object({
  url: z.string(),
  expiresAt: z.string(),
})
export type IssuedResetResponse = z.infer<typeof issuedResetResponseSchema>

export const memberSummarySchema = z.object({
  handle: z.string(),
  displayName: z.string(),
  deactivatedAt: z.string().nullable(),
})
