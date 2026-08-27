import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { AppError } from './errors.js'

export const CSRF_HEADER = 'x-csrf-token'
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function generateCsrfToken(): string {
  return randomBytes(32).toString('base64url')
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/**
 * Double-submit: the token lives in the session row and in a readable cookie, and the
 * client echoes it in a header. SameSite=Lax already stops a foreign site from posting
 * with the session cookie attached, so this is defence in depth — but it is the layer
 * that matters most for this deployment. From Phase 7, `pages.example.com` serves
 * member-authored HTML and is *same-site* with `chat.example.com`, so SameSite alone
 * stops being a boundary between them. A header a sandboxed page cannot read is.
 *
 * Login is exempt: it carries no session, so there is no token to check yet.
 */
export function assertCsrf(req: FastifyRequest, expectedToken: string): void {
  if (!UNSAFE_METHODS.has(req.method)) return

  const header = req.headers[CSRF_HEADER]
  const provided = Array.isArray(header) ? header[0] : header
  if (!provided || !constantTimeEquals(provided, expectedToken)) {
    throw new AppError(403, 'csrf_failed', 'Missing or invalid CSRF token')
  }
}

export function setCsrfCookie(reply: FastifyReply, token: string, maxAgeSeconds: number): void {
  // Deliberately readable by scripts on the app origin — the client has to echo it back.
  reply.setCookie('scromble_csrf', token, {
    httpOnly: false,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeSeconds,
  })
}
