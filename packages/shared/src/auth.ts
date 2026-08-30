import { z } from 'zod'

/** Ordered least to most privileged; `lib/roles.ts` on the API depends on this order. */
export const roleSchema = z.enum(['member', 'admin', 'super_admin'])
export type Role = z.infer<typeof roleSchema>

/** What the server will tell a client about the person holding the session. */
export const sessionUserSchema = z.object({
  id: z.string().uuid(),
  handle: z.string(),
  displayName: z.string(),
  role: roleSchema,
  mustChangePassword: z.boolean(),
})
export type SessionUser = z.infer<typeof sessionUserSchema>

export const handleSchema = z
  .string()
  .trim()
  .min(2)
  .max(32)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'lowercase letters, digits, dot, dash and underscore only')

export const loginRequestSchema = z.object({
  handle: handleSchema,
  // Bounded so an attacker cannot make the server burn Argon2 time on a megabyte.
  password: z.string().min(1).max(1024),
})
export type LoginRequest = z.infer<typeof loginRequestSchema>

export const loginResponseSchema = z.object({ user: sessionUserSchema })
export type LoginResponse = z.infer<typeof loginResponseSchema>

/**
 * Shown to someone whose password an admin reset. The roadmap is blunt that an admin
 * who issues a reset link can also use it; naming the issuer to the target, in the app,
 * is one of the three procedural mitigations that makes that trade acceptable.
 */
export const passwordResetNoticeSchema = z.object({
  byHandle: z.string(),
  byDisplayName: z.string(),
  at: z.string(),
})
export type PasswordResetNotice = z.infer<typeof passwordResetNoticeSchema>

export const meResponseSchema = z.object({
  user: sessionUserSchema,
  /** Set only while `mustChangePassword` is true because an admin reset this account. */
  passwordResetNotice: passwordResetNoticeSchema.nullable(),
})
export type MeResponse = z.infer<typeof meResponseSchema>
