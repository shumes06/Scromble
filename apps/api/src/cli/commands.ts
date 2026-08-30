import { eq } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { users, type UserRow } from '../db/schema.js'
import { AppError } from '../lib/errors.js'
import { writeAudit } from '../lib/audit.js'
import { hashPassword } from '../lib/password.js'
import { revokeAllSessions } from '../modules/auth/service.js'
import { issueReset } from '../modules/accounts/service.js'
import { resetUrl } from '../modules/accounts/tokens.js'
import { ensureSuperAdmin, findByHandle, isDatabaseEmpty, setRole } from './super-admin.js'
import { randomBytes } from 'node:crypto'

/**
 * The commands behind `pnpm admin:*`. They run as the super-admin, which is what makes
 * this both the bootstrap path and the permanent break-glass path: it is the only way
 * an admin's own password gets recovered, and the only way an admin is ever created.
 *
 * Split from the argument parsing so tests drive them directly against a real database.
 */
const CLI_IP = 'cli'

export type SeedResult = { user: UserRow; token: string; expiresAt: Date; bootstrapped: boolean }

/**
 * Creates an account with no usable password and prints a one-time link for the person
 * to set their own. Passwords are never accepted as an argument — they would sit in the
 * shell history of a machine several people can reach (security invariant 4).
 */
export async function seedUser(
  db: Db,
  input: { handle: string; role: 'member' | 'admin'; displayName?: string },
): Promise<SeedResult> {
  const superAdmin = await ensureSuperAdmin(db)
  const bootstrapped = await isDatabaseEmpty(db)

  if (await findByHandle(db, input.handle)) {
    throw new AppError(409, 'handle_taken', `Handle "${input.handle}" is already in use`)
  }

  const [user] = await db
    .insert(users)
    .values({
      handle: input.handle,
      displayName: input.displayName ?? input.handle,
      role: input.role,
      // Unusable until the claim link is consumed: nobody, including us, knows this.
      passwordHash: await hashPassword(randomBytes(32).toString('base64url')),
      mustChangePw: true,
    })
    .returning()
  if (!user) throw new Error('user insert returned no row')

  await writeAudit(db, {
    actorId: superAdmin.id,
    actorRole: 'super_admin',
    action: 'user.seeded',
    targetId: user.id,
    targetHandle: user.handle,
    clientIp: CLI_IP,
    metadata: { role: input.role, bootstrapped },
  })

  const issued = await issueReset(
    db,
    { id: superAdmin.id, role: 'super_admin', handle: superAdmin.handle },
    user.handle,
    CLI_IP,
  )

  return { user, token: issued.token, expiresAt: issued.expiresAt, bootstrapped }
}

export async function resetUserPassword(
  db: Db,
  handle: string,
): Promise<{ user: UserRow; token: string; expiresAt: Date }> {
  const superAdmin = await ensureSuperAdmin(db)
  const target = await findByHandle(db, handle)
  if (!target) throw new AppError(404, 'not_found', `No user with handle "${handle}"`)

  // Unlike the web path, this works on anyone including admins. It is the only way a
  // locked-out admin ever gets back in.
  const issued = await issueReset(
    db,
    { id: superAdmin.id, role: 'super_admin', handle: superAdmin.handle },
    target.handle,
    CLI_IP,
  )

  return { user: target, token: issued.token, expiresAt: issued.expiresAt }
}

export async function promote(db: Db, handle: string): Promise<UserRow> {
  return changeRole(db, handle, 'admin', 'user.promoted')
}

export async function demote(db: Db, handle: string): Promise<UserRow> {
  return changeRole(db, handle, 'member', 'user.demoted')
}

async function changeRole(
  db: Db,
  handle: string,
  role: 'member' | 'admin',
  action: 'user.promoted' | 'user.demoted',
): Promise<UserRow> {
  const superAdmin = await ensureSuperAdmin(db)
  const target = await findByHandle(db, handle)
  if (!target) throw new AppError(404, 'not_found', `No user with handle "${handle}"`)
  if (target.role === 'super_admin') {
    throw new AppError(403, 'forbidden', 'The super-admin principal cannot be re-roled')
  }
  if (target.role === role) {
    throw new AppError(409, 'no_change', `${target.handle} is already ${role}`)
  }

  await setRole(db, target.id, role)
  // Demotion has to bite immediately, not at the end of a 30-day session.
  if (role === 'member') await revokeAllSessions(db, target.id)

  await writeAudit(db, {
    actorId: superAdmin.id,
    actorRole: 'super_admin',
    action,
    targetId: target.id,
    targetHandle: target.handle,
    clientIp: CLI_IP,
    metadata: { from: target.role, to: role },
  })

  const [updated] = await db.select().from(users).where(eq(users.id, target.id)).limit(1)
  if (!updated) throw new Error('user disappeared mid-command')
  return updated
}

export async function deactivateUser(db: Db, handle: string): Promise<UserRow> {
  const superAdmin = await ensureSuperAdmin(db)
  const target = await findByHandle(db, handle)
  if (!target) throw new AppError(404, 'not_found', `No user with handle "${handle}"`)
  if (target.role === 'super_admin') {
    throw new AppError(403, 'forbidden', 'The super-admin principal cannot be deactivated')
  }

  const [updated] = await db
    .update(users)
    .set({ deactivatedAt: new Date() })
    .where(eq(users.id, target.id))
    .returning()
  if (!updated) throw new Error('user update returned no row')

  await revokeAllSessions(db, target.id)
  await writeAudit(db, {
    actorId: superAdmin.id,
    actorRole: 'super_admin',
    action: 'user.deactivated',
    targetId: target.id,
    targetHandle: target.handle,
    clientIp: CLI_IP,
  })

  return updated
}

export { resetUrl }
