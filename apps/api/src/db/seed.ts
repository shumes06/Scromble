import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { and, eq, sql } from 'drizzle-orm'
import { loadEnv } from '../lib/env.js'
import { createDb, type Db } from './client.js'
import { channelMembers, channels, customEmoji, reactions, users } from './schema.js'
import { hashPassword } from '../lib/password.js'
import { InProcessEventBus } from '../lib/eventbus.js'
import { configureFileUrls } from '../lib/file-urls.js'
import { LocalStorage, storageKeyFor } from '../lib/storage.js'
import { sendMessage } from '../modules/messages/service.js'
import { toggleReaction } from '../modules/reactions/service.js'
import { openDm } from '../modules/dms/service.js'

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
export async function seed(db: Db, uploadDir = './uploads'): Promise<void> {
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

  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.handle}) = 'dev-admin'`)
    .limit(1)
  if (admin) await seedEmoji(db, uploadDir, admin)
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

  const member = people.find((p) => p.handle === 'dev-member')
  await seedMessages(db, admin, member)
}

/** A 1x1 PNG, so the seeded emoji is a real image rather than a broken one. */
const SEED_EMOJI_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/**
 * Through the real services, not straight into the tables: seeded messages carry the
 * same `seq`/`rev` numbering everything else depends on, seeded reactions go through
 * the same toggle, and none of it can drift from what the app itself would write.
 */
async function seedMessages(
  db: Db,
  admin: { id: string; role: 'member' | 'admin' | 'super_admin' },
  member: { id: string; handle: string; role: 'member' | 'admin' | 'super_admin' } | undefined,
): Promise<void> {
  const [general] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(sql`lower(${channels.slug}) = 'general'`)
    .limit(1)
  if (!general) return

  const bus = new InProcessEventBus()
  const actor = { id: admin.id, role: admin.role }
  const greetings = [
    'Welcome to Scromble. Try **bold**, `code`, and a list:\n\n- threads\n- reactions\n- files',
    'This channel was made by the seed script.',
    // A real mention, so a fresh workspace shows a badge and the highlighting.
    member ? `@${member.handle} welcome aboard.` : 'Nobody to welcome yet.',
  ]

  const sent = []
  for (const [index, body] of greetings.entries()) {
    // Idempotency keys fixed to the seed, so re-seeding does not stack up copies.
    sent.push(
      await sendMessage(db, bus, actor, general.id, { body, clientMsgId: `seed-general-${index}` }),
    )
  }

  // A DM between the two dev accounts, so a two-browser test has somewhere private to
  // talk and the sidebar is not empty of them. Opening is find-or-create, so re-seeding
  // finds the same conversation rather than making a second.
  if (member) {
    const { channel } = await openDm(db, bus, actor, [member.handle])
    await sendMessage(db, bus, actor, channel.id, {
      body: 'This is a direct message. Only the two of us can see it.',
      clientMsgId: 'seed-dm-0',
    })
  }

  // A thread, so a fresh workspace shows what one looks like.
  const parent = sent[0]
  if (parent && member) {
    await sendMessage(db, bus, { id: member.id, role: member.role }, general.id, {
      body: 'And replies hang off a message like this one.',
      clientMsgId: 'seed-general-reply-0',
      parentId: parent.id,
    })

    // Idempotent because toggling twice would take it straight back off again.
    const [existing] = await db
      .select({ emoji: reactions.emoji })
      .from(reactions)
      .where(and(eq(reactions.messageId, parent.id), eq(reactions.userId, member.id)))
      .limit(1)
    if (!existing) {
      await toggleReaction(db, bus, { id: member.id, role: member.role }, parent.id, '👋')
    }
  }
}

/** One custom emoji, so `:scromble:` resolves to something on a fresh workspace. */
async function seedEmoji(db: Db, uploadDir: string, admin: { id: string }): Promise<void> {
  const [existing] = await db
    .select({ id: customEmoji.id })
    .from(customEmoji)
    .where(sql`lower(${customEmoji.name}) = 'scromble'`)
    .limit(1)
  if (existing) return

  const id = randomUUID()
  const storageKey = storageKeyFor(id, 'emoji')
  await new LocalStorage(uploadDir).put(storageKey, Readable.from(SEED_EMOJI_PNG))

  await db
    .insert(customEmoji)
    .values({ id, name: 'scromble', storageKey, createdBy: admin.id })
}

const env = loadEnv()
if (env.NODE_ENV === 'production') {
  throw new Error('refusing to seed development accounts into a production database')
}

configureFileUrls(env.APP_SECRET)
const { sql: client, db } = createDb(env.DATABASE_URL)
try {
  await seed(db, env.UPLOAD_DIR)
  console.log(
    `seeded ${SEED_USERS.length} development accounts and ${SEED_CHANNELS.length} channels`,
  )
} finally {
  await client.end()
}
