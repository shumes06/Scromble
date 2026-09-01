import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Role } from '@scromble/shared'
import type { Db } from '../../db/client.js'
import { users, type UserRow } from '../../db/schema.js'
import { CSRF_HEADER } from '../../lib/csrf.js'
import { hashPassword } from '../../lib/password.js'
import { SESSION_COOKIE } from '../../lib/session.js'

export type UserFixture = { user: UserRow; password: string }

/**
 * Phase 1 has no signup route by design, so tests create people directly. Handles are
 * random because test files run in parallel against one database.
 */
export async function createUserFixture(
  db: Db,
  opts: {
    role?: Role
    password?: string
    handle?: string
    displayName?: string
    deactivated?: boolean
    mustChangePw?: boolean
  } = {},
): Promise<UserFixture> {
  const password = opts.password ?? `pw-${randomBytes(12).toString('hex')}`
  const handle = opts.handle ?? `t${randomBytes(8).toString('hex')}`

  const [user] = await db
    .insert(users)
    .values({
      handle,
      displayName: opts.displayName ?? `Test ${handle}`,
      role: opts.role ?? 'member',
      passwordHash: await hashPassword(password),
      mustChangePw: opts.mustChangePw ?? false,
      deactivatedAt: opts.deactivated ? new Date() : null,
    })
    .returning()

  if (!user) throw new Error('user fixture insert returned no row')
  return { user, password }
}

/** 198.18.0.0/15 is the benchmarking range: never a real client, so never confusable. */
const fixtureIp = (): string =>
  `198.18.${1 + Math.floor(Math.random() * 254)}.${1 + Math.floor(Math.random() * 254)}`

export type AuthedFixture = UserFixture & {
  /** Ready to spread into `app.inject` — session cookie and CSRF header together. */
  auth: { cookies: Record<string, string>; headers: Record<string, string> }
}

/**
 * A user plus a live web session. Phase 3's routes all sit behind requireAuth, and the
 * cookie-and-CSRF dance is the same four lines every time.
 */
export async function signedInFixture(
  app: FastifyInstance,
  opts: Parameters<typeof createUserFixture>[1] = {},
): Promise<AuthedFixture> {
  const fixture = await createUserFixture(app.db, opts)

  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    // The limiter keys on this, so a fresh address per fixture keeps tests independent.
    headers: { 'cf-connecting-ip': fixtureIp() },
    payload: { handle: fixture.user.handle, password: fixture.password },
  })
  if (res.statusCode !== 200) throw new Error(`sign-in fixture failed: ${res.statusCode} ${res.body}`)

  const value = (name: string): string => {
    const found = res.cookies.find((c) => c.name === name)?.value
    if (!found) throw new Error(`sign-in fixture returned no ${name} cookie`)
    return found
  }

  return {
    ...fixture,
    auth: {
      cookies: { [SESSION_COOKIE]: value(SESSION_COOKIE) },
      headers: { [CSRF_HEADER]: value('scromble_csrf') },
    },
  }
}
