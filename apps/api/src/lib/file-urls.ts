import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Attachment URLs are signed and expiring rather than sitting behind `requireAuth`, and
 * Phase 7 is the reason. Member HTML is served from the `pages.` origin inside an
 * iframe with no `allow-same-origin`, so it has no cookies at all — an authenticated
 * route would simply be unreachable from the only place that has to embed these. A
 * capability in the URL works from anywhere and carries no session with it.
 *
 * The trade is that whoever holds the link can fetch the file until it expires. That is
 * why the window is short: long enough to render a page, too short to pass around.
 */
export const ATTACHMENT_URL_TTL_MS = 60 * 60 * 1000

/** Configured once by buildApp — this is process configuration, like the logger. */
let secret: Buffer | null = null

export function configureFileUrls(appSecret: string): void {
  secret = Buffer.from(appSecret, 'utf8')
}

function sign(id: string, expiresAt: number): string {
  if (!secret) throw new Error('file URLs used before configureFileUrls')
  return createHmac('sha256', secret).update(`${id}:${expiresAt}`).digest('base64url')
}

export function signedAttachmentPath(id: string, now = Date.now()): string {
  const expiresAt = now + ATTACHMENT_URL_TTL_MS
  return `/files/${id}?exp=${expiresAt}&sig=${sign(id, expiresAt)}`
}

export function verifyAttachmentSignature(
  id: string,
  exp: string | undefined,
  sig: string | undefined,
  now = Date.now(),
): boolean {
  if (!exp || !sig) return false

  const expiresAt = Number(exp)
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return false

  const expected = Buffer.from(sign(id, expiresAt))
  const provided = Buffer.from(sig)
  // Compared in constant time, and only once the lengths match — timingSafeEqual
  // throws rather than returning false when they do not.
  if (expected.length !== provided.length) return false
  return timingSafeEqual(expected, provided)
}
