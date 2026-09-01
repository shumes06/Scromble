import { and, asc, eq, isNotNull, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type {
  Channel,
  ChannelMember,
  CreateChannelRequest,
  UpdateChannelRequest,
} from '@scromble/shared'
import type { Db } from '../../db/client.js'
import { channelMembers, channels, users, type ChannelRow } from '../../db/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import type { EventBus } from '../../lib/eventbus.js'
import { channelChanged, publishJoin, publishLeave } from './events.js'
import {
  canAddMember,
  canAdminister,
  canJoin,
  canLeave,
  canRead,
  type ChannelFacts,
  type Viewer,
} from './policy.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Postgres' unique_violation, which a slug collision is — a 409, not a 500. Drizzle
 * wraps driver errors in a DrizzleQueryError, so the code sits on the cause rather than
 * the error you catch; walk the chain instead of trusting the top of it.
 */
function isUniqueViolation(err: unknown): boolean {
  for (let cur = err; cur instanceof Error || (typeof cur === 'object' && cur !== null); ) {
    if ('code' in cur && cur.code === '23505') return true
    const next: unknown = (cur as { cause?: unknown }).cause
    if (next === undefined || next === cur) return false
    cur = next
  }
  return false
}

const memberCountSql = sql<number>`(select count(*)::int from ${channelMembers} where ${channelMembers.channelId} = ${channels.id})`

type ChannelSelection = ChannelRow & { memberCount: number; myRole: Channel['role'] }

function toChannel(row: ChannelSelection): Channel {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    topic: row.topic,
    description: row.description,
    kind: row.kind,
    createdAt: row.createdAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
    memberCount: row.memberCount,
    joined: row.myRole !== null,
    role: row.myRole,
  }
}

function selection(viewerId: string) {
  const mine = alias(channelMembers, 'mine')
  return {
    mine,
    join: and(eq(mine.channelId, channels.id), eq(mine.userId, viewerId)),
    columns: {
      id: channels.id,
      slug: channels.slug,
      name: channels.name,
      topic: channels.topic,
      description: channels.description,
      kind: channels.kind,
      createdBy: channels.createdBy,
      seqCounter: channels.seqCounter,
      createdAt: channels.createdAt,
      archivedAt: channels.archivedAt,
      memberCount: memberCountSql,
      myRole: mine.role,
    },
  }
}

/** Every public channel, plus the private ones the viewer is actually in. */
export async function listChannels(db: Db, viewer: Viewer): Promise<Channel[]> {
  const { mine, join, columns } = selection(viewer.id)
  const rows = await db
    .select(columns)
    .from(channels)
    .leftJoin(mine, join)
    .where(or(eq(channels.kind, 'public'), isNotNull(mine.userId)))
    .orderBy(asc(channels.name))

  return rows.map(toChannel)
}

/** Accepts an id or a slug, so `/c/general` needs no lookup round trip in the client. */
async function findChannel(
  db: Db,
  viewer: Viewer,
  ref: string,
): Promise<ChannelSelection | undefined> {
  const { mine, join, columns } = selection(viewer.id)
  const rows = await db
    .select(columns)
    .from(channels)
    .leftJoin(mine, join)
    .where(UUID.test(ref) ? eq(channels.id, ref) : sql`lower(${channels.slug}) = lower(${ref})`)
    .limit(1)

  return rows[0]
}

const factsOf = (row: ChannelSelection): ChannelFacts => ({
  id: row.id,
  kind: row.kind,
  archived: row.archivedAt !== null,
  membership: row.myRole,
})

/**
 * The single gate every channel-scoped route goes through. Unreadable and non-existent
 * produce the same 404 on purpose — a private channel's existence is part of what is
 * private, and a 403 would confirm it.
 */
export async function requireReadable(
  db: Db,
  viewer: Viewer,
  ref: string,
): Promise<{ row: ChannelSelection; facts: ChannelFacts }> {
  const row = await findChannel(db, viewer, ref)
  if (!row) throw notFound('No such channel')

  const facts = factsOf(row)
  if (!canRead(viewer, facts)) throw notFound('No such channel')
  return { row, facts }
}

export async function getChannel(db: Db, viewer: Viewer, ref: string): Promise<Channel> {
  const { row } = await requireReadable(db, viewer, ref)
  return toChannel(row)
}

export async function createChannel(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  input: CreateChannelRequest,
): Promise<Channel> {
  const created = await db
    .transaction(async (tx) => {
      const [row] = await tx
        .insert(channels)
        .values({
          slug: input.slug,
          name: input.name,
          kind: input.kind,
          topic: input.topic ?? null,
          description: input.description ?? null,
          createdBy: viewer.id,
        })
        .returning()
      if (!row) throw new Error('channel insert returned no row')

      // Whoever makes the room is in it, and owns it.
      await tx
        .insert(channelMembers)
        .values({ channelId: row.id, userId: viewer.id, role: 'owner' })

      return row
    })
    .catch((err: unknown) => {
      if (isUniqueViolation(err)) {
        throw new AppError(409, 'slug_taken', 'A channel with that name already exists')
      }
      throw err
    })

  // Membership first: it is what puts the creator's sockets in the room that the
  // channel event is about to be sent to.
  publishJoin(bus, viewer.id, created.id)
  bus.publish(channelChanged(created))

  return getChannel(db, viewer, created.id)
}

export async function updateChannel(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  ref: string,
  input: UpdateChannelRequest,
): Promise<Channel> {
  const { row, facts } = await requireReadable(db, viewer, ref)
  if (!canAdminister(viewer, facts)) {
    throw new AppError(403, 'forbidden', 'Only the channel owner can change this')
  }
  if (facts.archived) {
    throw new AppError(409, 'channel_archived', 'This channel is archived')
  }

  await db
    .update(channels)
    .set({
      ...(input.name !== undefined && { name: input.name }),
      ...(input.topic !== undefined && { topic: input.topic }),
      ...(input.description !== undefined && { description: input.description }),
    })
    .where(eq(channels.id, row.id))

  bus.publish(channelChanged(row))
  return getChannel(db, viewer, row.id)
}

/**
 * Archive is the only delete a channel has. Hard deletion would tear holes in shared
 * history (CLAUDE.md), so the row and every message in it stay; the channel simply
 * stops accepting writes.
 */
export async function archiveChannel(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  ref: string,
): Promise<Channel> {
  const { row, facts } = await requireReadable(db, viewer, ref)
  if (!canAdminister(viewer, facts)) {
    throw new AppError(403, 'forbidden', 'Only the channel owner can archive this channel')
  }

  if (!facts.archived) {
    await db.update(channels).set({ archivedAt: new Date() }).where(eq(channels.id, row.id))
    bus.publish(channelChanged(row))
  }

  return getChannel(db, viewer, row.id)
}

export async function joinChannel(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  ref: string,
): Promise<Channel> {
  const { row, facts } = await requireReadable(db, viewer, ref)

  if (facts.membership === null) {
    if (!canJoin(viewer, facts)) {
      throw new AppError(403, 'forbidden', 'You cannot join this channel')
    }
    await db
      .insert(channelMembers)
      .values({ channelId: row.id, userId: viewer.id, role: 'member' })
      .onConflictDoNothing()

    publishJoin(bus, viewer.id, row.id)
    // The member count moved, so everyone's list of this channel is stale.
    bus.publish(channelChanged(row))
  }

  return getChannel(db, viewer, row.id)
}

/**
 * A membership row is not history — it is a statement about right now — so leaving
 * deletes it. The messages the leaver wrote stay exactly where they are.
 */
export async function leaveChannel(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  ref: string,
): Promise<void> {
  const { row, facts } = await requireReadable(db, viewer, ref)
  if (!canLeave(viewer, facts)) throw new AppError(409, 'not_a_member', 'You are not in this channel')

  await db
    .delete(channelMembers)
    .where(and(eq(channelMembers.channelId, row.id), eq(channelMembers.userId, viewer.id)))

  publishLeave(bus, viewer.id, row.id)
  bus.publish(channelChanged(row))
}

export async function listMembers(db: Db, viewer: Viewer, ref: string): Promise<ChannelMember[]> {
  const { row } = await requireReadable(db, viewer, ref)

  const rows = await db
    .select({
      userId: users.id,
      handle: users.handle,
      displayName: users.displayName,
      role: channelMembers.role,
      joinedAt: channelMembers.joinedAt,
    })
    .from(channelMembers)
    .innerJoin(users, eq(users.id, channelMembers.userId))
    .where(eq(channelMembers.channelId, row.id))
    .orderBy(asc(users.handle))

  return rows.map((r) => ({ ...r, joinedAt: r.joinedAt.toISOString() }))
}

/** Private channels have no invite of their own: someone already inside adds you. */
export async function addMember(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  ref: string,
  handle: string,
): Promise<ChannelMember[]> {
  const { row, facts } = await requireReadable(db, viewer, ref)
  if (!canAddMember(viewer, facts)) {
    throw new AppError(403, 'forbidden', 'You cannot add people to this channel')
  }

  const [target] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.handle}) = lower(${handle})`)
    .limit(1)

  // Deactivated accounts are hidden from pickers, so they cannot be added to rooms.
  if (!target || target.deactivatedAt) throw notFound('No such user')

  const inserted = await db
    .insert(channelMembers)
    .values({ channelId: row.id, userId: target.id, role: 'member' })
    .onConflictDoNothing()
    .returning({ userId: channelMembers.userId })

  if (inserted.length > 0) {
    publishJoin(bus, target.id, row.id)
    bus.publish(channelChanged(row))
  }

  return listMembers(db, viewer, row.id)
}

// --- Queries the realtime gateway needs --------------------------------------

/** Which channel rooms a freshly connected socket belongs in. */
export async function readableChannelIds(db: Db, userId: string): Promise<string[]> {
  const mine = alias(channelMembers, 'mine')
  const rows = await db
    .select({ id: channels.id })
    .from(channels)
    .leftJoin(mine, and(eq(mine.channelId, channels.id), eq(mine.userId, userId)))
    .where(or(eq(channels.kind, 'public'), isNotNull(mine.userId)))

  return rows.map((r) => r.id)
}

/**
 * Who should be in one channel's room. Public channels answer "everyone", which is why
 * the kind comes back rather than just a member list.
 */
export async function channelAudience(
  db: Db,
  channelId: string,
): Promise<{ kind: ChannelRow['kind']; memberIds: string[] } | null> {
  const [channel] = await db
    .select({ kind: channels.kind })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1)
  if (!channel) return null

  const rows = await db
    .select({ userId: channelMembers.userId })
    .from(channelMembers)
    .where(eq(channelMembers.channelId, channelId))

  return { kind: channel.kind, memberIds: rows.map((r) => r.userId) }
}
