import { randomBytes } from 'node:crypto'
import type { Role } from '@scromble/shared'
import type { Db } from '../../db/client.js'
import { users, type UserRow } from '../../db/schema.js'
import { hashPassword } from '../../lib/password.js'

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
