import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import type { DbOrTx } from '../db/client.js'
import { users, type UserRow } from '../db/schema.js'
import { hashPassword } from '../lib/password.js'

export const SUPER_ADMIN_HANDLE = 'super-admin'

/**
 * The super-admin is a principal, not a person. It exists so CLI actions have something
 * to be attributed to in the audit log; it is never grantable through the web and
 * `authenticate` refuses it a web session outright.
 *
 * Its password hash is over 32 random bytes that are generated here and then thrown
 * away, so there is no credential to leak, share or accidentally log.
 */
export async function ensureSuperAdmin(db: DbOrTx): Promise<UserRow> {
  const [existing] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.handle}) = ${SUPER_ADMIN_HANDLE}`)
    .limit(1)
  if (existing) return existing

  const [created] = await db
    .insert(users)
    .values({
      handle: SUPER_ADMIN_HANDLE,
      displayName: 'Super Admin',
      role: 'super_admin',
      passwordHash: await hashPassword(randomBytes(32).toString('base64url')),
    })
    .returning()
  if (!created) throw new Error('super-admin insert returned no row')
  return created
}

export async function isDatabaseEmpty(db: DbOrTx): Promise<boolean> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(users)
    .where(sql`${users.role} <> 'super_admin'`)
  return (row?.count ?? 0) === 0
}

export function findByHandle(db: DbOrTx, handle: string): Promise<UserRow | undefined> {
  return db
    .select()
    .from(users)
    .where(sql`lower(${users.handle}) = lower(${handle})`)
    .limit(1)
    .then((rows) => rows[0])
}

export function setRole(db: DbOrTx, userId: string, role: 'member' | 'admin') {
  return db.update(users).set({ role }).where(eq(users.id, userId))
}
