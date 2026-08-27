import { eq, sql } from 'drizzle-orm'
import { loadEnv } from '../lib/env.js'
import { createDb, type Db } from './client.js'
import { users } from './schema.js'
import { hashPassword } from '../lib/password.js'

/**
 * Development fixtures only. Real accounts come from the Phase 2 CLI and admin invites;
 * there is no other way into the system, and a seeded admin with a published password
 * would be a hole straight through that. Hence the production guard below.
 */
export const SEED_USERS = [
  { handle: 'dev-admin', displayName: 'Dev Admin', role: 'admin', password: 'dev-admin-pw' },
  { handle: 'dev-member', displayName: 'Dev Member', role: 'member', password: 'dev-member-pw' },
] as const

/** Re-runnable: a second `pnpm db:seed` resets these accounts rather than failing. */
export async function seed(db: Db): Promise<void> {
  for (const user of SEED_USERS) {
    const passwordHash = await hashPassword(user.password)
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.handle}) = ${user.handle}`)
      .limit(1)

    if (existing) {
      await db
        .update(users)
        .set({
          displayName: user.displayName,
          role: user.role,
          passwordHash,
          mustChangePw: false,
          deactivatedAt: null,
        })
        .where(eq(users.id, existing.id))
      continue
    }

    await db.insert(users).values({
      handle: user.handle,
      displayName: user.displayName,
      role: user.role,
      passwordHash,
    })
  }
}

const env = loadEnv()
if (env.NODE_ENV === 'production') {
  throw new Error('refusing to seed development accounts into a production database')
}

const { sql: client, db } = createDb(env.DATABASE_URL)
try {
  await seed(db)
  console.log(`seeded ${SEED_USERS.length} development accounts`)
} finally {
  await client.end()
}
