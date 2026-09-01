import { eq, sql } from 'drizzle-orm'
import { loadEnv } from '../lib/env.js'
import { createDb, type Db } from './client.js'
import { channelMembers, channels, users } from './schema.js'
import { hashPassword } from '../lib/password.js'
import { InProcessEventBus } from '../lib/eventbus.js'
import { sendMessage } from '../modules/messages/service.js'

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

  await seedChannels(db)
}

export const SEED_CHANNELS = [
  { slug: 'general', name: 'General', topic: 'Everything and nothing' },
  { slug: 'random', name: 'Random', topic: null },
] as const

/**
 * A workspace with no channel in it is not usable, and every e2e test would have to
 * build one first. Both dev accounts are put in both channels so a two-browser test has
 * somewhere to talk.
 */
async function seedChannels(db: Db): Promise<void> {
  const people = await db
    .select({ id: users.id, handle: users.handle, role: users.role })
    .from(users)
    .where(sql`lower(${users.handle}) in ('dev-admin', 'dev-member')`)

  const admin = people.find((p) => p.handle === 'dev-admin')
  if (!admin) throw new Error('seed users missing')

  for (const spec of SEED_CHANNELS) {
    const [existing] = await db
      .select({ id: channels.id })
      .from(channels)
      .where(sql`lower(${channels.slug}) = ${spec.slug}`)
      .limit(1)

    let channelId = existing?.id
    if (!channelId) {
      const [row] = await db
        .insert(channels)
        .values({
          slug: spec.slug,
          name: spec.name,
          topic: spec.topic,
          kind: 'public',
          createdBy: admin.id,
        })
        .returning({ id: channels.id })
      if (!row) throw new Error('channel insert returned no row')
      channelId = row.id
    }

    for (const person of people) {
      await db
        .insert(channelMembers)
        .values({
          channelId,
          userId: person.id,
          role: person.id === admin.id ? 'owner' : 'member',
        })
        .onConflictDoNothing()
    }
  }

  await seedMessages(db, admin)
}

/**
 * Through the real service, not straight into the table: seeded messages then carry the
 * same `seq`/`rev` numbering everything else depends on, and cannot drift from it.
 */
async function seedMessages(db: Db, admin: { id: string; role: 'member' | 'admin' | 'super_admin' }): Promise<void> {
  const [general] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(sql`lower(${channels.slug}) = 'general'`)
    .limit(1)
  if (!general) return

  const bus = new InProcessEventBus()
  const greetings = ['Welcome to Scromble.', 'This channel was made by the seed script.']

  for (const [index, body] of greetings.entries()) {
    // Idempotency keys fixed to the seed, so re-seeding does not stack up copies.
    await sendMessage(db, bus, { id: admin.id, role: admin.role }, general.id, {
      body,
      clientMsgId: `seed-general-${index}`,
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
  console.log(
    `seeded ${SEED_USERS.length} development accounts and ${SEED_CHANNELS.length} channels`,
  )
} finally {
  await client.end()
}
