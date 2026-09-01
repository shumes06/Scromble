import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm'
import type { SessionUser } from '@scromble/shared'
import type { Db, DbOrTx } from '../../db/client.js'
import { sessions, users, type UserRow } from '../../db/schema.js'
import { burnVerifyTime, verifyPassword } from '../../lib/password.js'
import { generateCsrfToken } from '../../lib/csrf.js'
import { SESSION_TTL_SECONDS, generateSessionToken, hashSessionToken } from '../../lib/session.js'

export function toSessionUser(row: UserRow): SessionUser {
  return {
    id: row.id,
    handle: row.handle,
    displayName: row.displayName,
    role: row.role,
    mustChangePassword: row.mustChangePw,
  }
}

export function findByHandle(db: Db, handle: string): Promise<UserRow | undefined> {
  return db
    .select()
    .from(users)
    .where(sql`lower(${users.handle}) = lower(${handle})`)
    .limit(1)
    .then((rows) => rows[0])
}

export type Credentials = { handle: string; password: string }
export type IssuedSession = { id: string; user: SessionUser; token: string; csrfToken: string }

/**
 * Returns null for every kind of failure, and the caller must not tell them apart: a
 * login endpoint that distinguishes "no such handle" from "wrong password" is a
 * membership oracle for a private workspace.
 */
export async function authenticate(db: Db, creds: Credentials): Promise<UserRow | null> {
  const user = await findByHandle(db, creds.handle)
  if (!user) {
    await burnVerifyTime(creds.password)
    return null
  }

  const ok = await verifyPassword(user.passwordHash, creds.password)
  if (!ok) return null
  if (user.deactivatedAt) return null

  // The roadmap is explicit: the super-admin exists in the DB so its CLI actions are
  // attributable, and must not be able to hold a web session at all.
  if (user.role === 'super_admin') return null

  return user
}

export async function createSession(db: Db, userId: string): Promise<IssuedSession> {
  const token = generateSessionToken()
  const csrfToken = generateCsrfToken()
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000)

  const [row] = await db
    .insert(sessions)
    .values({ userId, tokenHash: hashSessionToken(token), csrfToken, expiresAt })
    .returning({ id: sessions.id })

  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1)
  if (!row || !user) throw new Error('session insert did not return a row')

  return { id: row.id, user: toSessionUser(user), token, csrfToken }
}

export async function revokeSession(db: DbOrTx, sessionId: string): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)))
}

/**
 * Phase 2 calls this when a reset token is consumed. `except` keeps one session alive,
 * which is what a self-service password change wants for the tab you are sitting in.
 */
export async function revokeAllSessions(
  db: DbOrTx,
  userId: string,
  except?: string,
): Promise<void> {
  const conditions = [eq(sessions.userId, userId), isNull(sessions.revokedAt)]
  if (except) conditions.push(sql`${sessions.id} <> ${except}`)
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(...conditions))
}

/**
 * Which of these sessions are still usable right now. The realtime gateway asks
 * periodically: a socket authenticated at connect time would otherwise keep streaming
 * long after an admin reset revoked the session behind it, quietly undoing the
 * "consuming a reset invalidates every session" guarantee Phase 2 relies on.
 */
export async function liveSessionIds(db: Db, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()

  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        inArray(sessions.id, ids),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
        isNull(users.deactivatedAt),
      ),
    )

  return new Set(rows.map((r) => r.id))
}
