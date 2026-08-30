import { createHash, randomBytes } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify'
import type { Role, SessionUser } from '@scromble/shared'
import { sessions, users } from '../db/schema.js'
import type { Db } from '../db/client.js'
import { assertCsrf, setCsrfCookie } from './csrf.js'
import { AppError } from './errors.js'
import { atLeast } from './roles.js'

export const SESSION_COOKIE = 'scromble_session'
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60

/** Only refresh last_seen_at when it is genuinely stale; every request would be a write. */
const LAST_SEEN_REFRESH_MS = 5 * 60 * 1000

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * Security invariant 6. Note what is NOT here: a `domain` option. Omitting it makes the
 * cookie host-only, so the browser sends it to `chat.example.com` and nowhere else —
 * not to the apex, and crucially not to `pages.example.com`, where Phase 7 serves
 * member-authored HTML. Setting a domain here would hand every user page a session.
 */
export function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  })
}

export function issueAuthCookies(reply: FastifyReply, token: string, csrfToken: string): void {
  setSessionCookie(reply, token)
  setCsrfCookie(reply, csrfToken, SESSION_TTL_SECONDS)
}

export function clearAuthCookies(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' })
  reply.clearCookie('scromble_csrf', { path: '/' })
}

export type ActiveSession = { id: string; csrfToken: string; user: SessionUser }

export async function loadSession(db: Db, token: string): Promise<ActiveSession | null> {
  const rows = await db
    .select({
      sessionId: sessions.id,
      csrfToken: sessions.csrfToken,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
      id: users.id,
      handle: users.handle,
      displayName: users.displayName,
      role: users.role,
      mustChangePw: users.mustChangePw,
      deactivatedAt: users.deactivatedAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashSessionToken(token)), isNull(sessions.revokedAt)))
    .limit(1)

  const row = rows[0]
  if (!row) return null
  if (row.expiresAt.getTime() <= Date.now()) return null
  // A deactivated user's existing sessions stop working immediately.
  if (row.deactivatedAt) return null

  if (Date.now() - row.lastSeenAt.getTime() > LAST_SEEN_REFRESH_MS) {
    await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, row.sessionId))
  }

  return {
    id: row.sessionId,
    csrfToken: row.csrfToken,
    user: {
      id: row.id,
      handle: row.handle,
      displayName: row.displayName,
      role: row.role,
      mustChangePassword: row.mustChangePw,
    },
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null
    session: ActiveSession | null
  }
}

/** Narrows away the null for handlers that ran behind requireAuth. */
export function currentUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new AppError(401, 'unauthenticated', 'Sign in first')
  return req.user
}

/**
 * While `must_change_pw` is set, the account can do exactly three things: find out who
 * it is, sign out, and choose a new password. This is what makes an admin reset stick —
 * the target is locked out of the app whether they follow the reset link or sign in with
 * the old password they still remember.
 */
const PASSWORD_CHANGE_EXEMPT = new Set(['/api/auth/me', '/api/auth/logout', '/api/password/change'])

export const requireAuth: preHandlerHookHandler = async (req) => {
  const token = req.cookies[SESSION_COOKIE]
  if (!token) throw new AppError(401, 'unauthenticated', 'Sign in first')

  const session = await loadSession(req.server.db, token)
  if (!session) throw new AppError(401, 'unauthenticated', 'Sign in first')

  // Any authenticated state-changing request has to carry the token too.
  assertCsrf(req, session.csrfToken)

  req.session = session
  req.user = session.user

  if (session.user.mustChangePassword && !PASSWORD_CHANGE_EXEMPT.has(req.routeOptions.url ?? '')) {
    throw new AppError(403, 'password_change_required', 'Choose a new password to continue')
  }
}

/**
 * Gates on the CALLER's role. Acting on someone else additionally needs assertCanActOn
 * from lib/roles.ts — being an admin is not enough when the target is also an admin
 * (security invariant 3).
 */
export function requireRole(minimum: Role): preHandlerHookHandler {
  return async (req) => {
    const user = currentUser(req)
    if (!atLeast(user.role, minimum)) {
      throw new AppError(403, 'forbidden', 'Insufficient role')
    }
  }
}
