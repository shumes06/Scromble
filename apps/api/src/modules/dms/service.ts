import { createHash } from 'node:crypto'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { Channel } from '@scromble/shared'
import { MAX_DM_MEMBERS } from '@scromble/shared'
import type { Db } from '../../db/client.js'
import { channelMembers, channels, users } from '../../db/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import type { EventBus } from '../../lib/eventbus.js'
import { channelChanged, publishJoin } from '../channels/events.js'
import { getChannel } from '../channels/service.js'
import type { Viewer } from '../channels/policy.js'

/**
 * A DM's identity is who is in it, so the key is the member ids sorted and joined. Sorted
 * because "Ada and Grace" and "Grace and Ada" are one conversation, and the database has
 * to be able to see that they are.
 */
export const dmKeyFor = (userIds: string[]): string => [...new Set(userIds)].sort().join(':')

/**
 * Slugs have to exist — the column is NOT NULL and `/c/:slug` addresses everything — but
 * a DM has no name to slugify. Hashing the key gives a stable, meaningless one, which is
 * the honest answer: two people opening the same DM get the same slug without either of
 * them having named anything.
 */
const dmSlugFor = (key: string): string =>
  `dm-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`

async function resolveMembers(
  db: Db,
  viewer: Viewer,
  handles: string[],
): Promise<Array<{ id: string; handle: string; displayName: string }>> {
  const wanted = [...new Set(handles.map((h) => h.trim().toLowerCase()))]

  const rows = await db
    .select({ id: users.id, handle: users.handle, displayName: users.displayName })
    .from(users)
    .where(and(sql`lower(${users.handle}) in ${wanted}`, isNull(users.deactivatedAt)))

  if (rows.length !== wanted.length) {
    // Deliberately not naming which one: a DM route that reports "no such handle" one
    // handle at a time is a way to enumerate the workspace.
    throw notFound('No such user')
  }
  return rows
}

/**
 * Find or create, and emphatically find *first*.
 *
 * Opening a conversation with the same people twice has to land in the same place, or the
 * history splits in two and each half looks like the whole. The unique index on `dm_key`
 * is what actually guarantees it: when two clients race, the loser's insert conflicts and
 * it reads the winner's row rather than making a second conversation.
 */
export async function openDm(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  handles: string[],
): Promise<{ channel: Channel; created: boolean }> {
  const others = await resolveMembers(db, viewer, handles)
  const memberIds = [...new Set([viewer.id, ...others.map((o) => o.id)])]

  if (memberIds.length > MAX_DM_MEMBERS + 1) {
    throw new AppError(400, 'too_many_members', 'That is more people than a group DM holds')
  }

  const key = dmKeyFor(memberIds)
  const kind = memberIds.length <= 2 ? 'dm' : 'group_dm'

  const existing = await findByDmKey(db, key)
  if (existing) return { channel: await getChannel(db, viewer, existing), created: false }

  const inserted = await db
    .insert(channels)
    .values({
      slug: dmSlugFor(key),
      // Stored for the sake of the column; the client labels a DM from its members, so
      // nothing displays this.
      name: others.map((o) => o.displayName).join(', ').slice(0, 64) || 'Direct message',
      kind,
      createdBy: viewer.id,
      dmKey: key,
    })
    // No target named on purpose. The slug is derived from the same key, so a race
    // conflicts on `channels_slug_lower_idx` as well as on `dm_key` — and naming one of
    // them leaves the other to raise, which is a 500 for what is really "somebody else
    // got there first".
    .onConflictDoNothing()
    .returning({ id: channels.id })

  const channelId = inserted[0]?.id ?? (await findByDmKey(db, key))
  if (!channelId) throw new Error('dm insert conflicted with nothing')


  // Only the winner adds members and announces it; the loser just found a conversation.
  if (inserted[0]) {
    await db
      .insert(channelMembers)
      .values(memberIds.map((userId) => ({ channelId, userId, role: 'member' as const })))
      .onConflictDoNothing()

    // Membership first: it is what puts each person's sockets in the room the channel
    // event is about to be sent to.
    for (const userId of memberIds) publishJoin(bus, userId, channelId)
    bus.publish(channelChanged({ id: channelId, kind }))
  }

  return { channel: await getChannel(db, viewer, channelId), created: inserted.length > 0 }
}

async function findByDmKey(db: Db, key: string): Promise<string | undefined> {
  const [row] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.dmKey, key))
    .limit(1)
  return row?.id
}

/** Everyone a DM could be opened with: the workspace, minus the deactivated. */
export async function directory(db: Db) {
  const rows = await db
    .select({
      id: users.id,
      handle: users.handle,
      displayName: users.displayName,
      statusText: users.statusText,
      statusEmoji: users.statusEmoji,
      deactivatedAt: users.deactivatedAt,
    })
    .from(users)
    // The super-admin is a principal for the audit log, not a person to message.
    .where(sql`${users.role} <> 'super_admin'`)
    .orderBy(users.handle)

  return rows.map(({ deactivatedAt, ...rest }) => ({ ...rest, deactivated: deactivatedAt !== null }))
}
