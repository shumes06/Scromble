import { createHash, randomBytes } from 'node:crypto'

/**
 * 32 bytes of CSPRNG output, stored as a SHA-256 hash. Not Argon2: there is no
 * low-entropy secret here to slow an attacker down over, and a leaked database must
 * not hand out working invite or reset links.
 */
export function generateToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** An hour is plenty when the link is handed over face to face or on a side channel. */
export const RESET_TTL_MS = 60 * 60 * 1000

export const inviteUrl = (baseUrl: string, token: string) =>
  `${baseUrl.replace(/\/$/, '')}/invite/${token}`

export const resetUrl = (baseUrl: string, token: string) =>
  `${baseUrl.replace(/\/$/, '')}/set-password/${token}`
