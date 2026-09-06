import { and, asc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type {
  Channel,
  ChannelMember,
  CreateChannelRequest,
  UpdateChannelRequest,
} from '@scromble/shared'
import type { Db } from '../../db/client.js'
import { channelMembers, channels, messages, users, type ChannelRow } from '../../db/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import type { EventBus } from '../../lib/eventbus.js'
import { channelChanged, publishJoin, publishLeave, unreadChanged } from './events.js'
import {
  canAddMember,
  canAdminister,
  canJoin,
  canLeave,
  canRead,
  canSetPreferences,
  isDirect,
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

/**
 * Unread state, derived from one column and nothing else.
 *
 * `channel_members.last_read_message_id` is the single source of truth (CLAUDE.md says
 * so outright), so these are counted per request rather than stored. A counter column
 * would be faster and would eventually be wrong: every path that writes a message would
 * have to remember to bump it, and the one that forgets produces a badge nobody can
 * clear. Counting is always the truth.
 *
 * Both counts cover the *channel view* — top-level messages and echoed replies — for the
 * same reason: `last_read_message_id` marks a position in the channel, so counting things
 * that position cannot advance past would make a badge that can never be cleared. A
 * reply that only exists inside a thread does not badge its channel; Phase 6's threads
 * view is where that belongs.
 */
const readCursor = (mine: ReturnType<typeof alias>) => sql`coalesce(
  (select lr.seq from ${messages} lr where lr.id = ${mine.lastReadMessageId}), 0
)`

const unreadCountSql = (viewerId: string, mine: ReturnType<typeof alias>) => sql<number>`(
  select count(*)::int from ${messages} m
  where m.channel_id = ${channels.id}
    and m.deleted_at is null
    and (m.parent_id is null or m.also_send_to_channel)
    and m.author_id <> ${viewerId}
    and m.seq > ${readCursor(mine)}
)`

/**
 * Mentions among the unread. Counted distinctly, because a message that says both
 * `@channel` and `@ada` mentioned Ada once, not twice.
 *
 * This is the count that survives a mute — see channel_members.muted_at.
 */
const mentionCountSql = (viewerId: string, mine: ReturnType<typeof alias>) => sql<number>`(
  select count(distinct m.id)::int from ${messages} m
  join mentions mn on mn.message_id = m.id
  where m.channel_id = ${channels.id}
    and m.deleted_at is null
    and (m.parent_id is null or m.also_send_to_channel)
    and m.author_id <> ${viewerId}
    and m.seq > ${readCursor(mine)}
    and (mn.user_id = ${viewerId} or mn.kind in ('channel', 'here'))
)`

/** Only for DMs, which are named by who is in them rather than by a name of their own. */
const dmMembersSql = sql<Channel['dmMembers']>`(
  case when ${channels.kind} in ('dm', 'group_dm') then (
    select coalesce(json_agg(json_build_object(
      'userId', u.id, 'handle', u.handle, 'displayName', u.display_name
    ) order by u.handle), '[]'::json)
    from ${channelMembers} dm join ${users} u on u.id = dm.user_id
    where dm.channel_id = ${channels.id}
  ) else null end
)`

type ChannelSelection = ChannelRow & {
  memberCount: number
  myRole: Channel['role']
  unreadCount: number
  mentionCount: number
  mutedAt: Date | null
  dmMembers: Channel['dmMembers']
}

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
    unreadCount: row.unreadCount,
    mentionCount: row.mentionCount,
    muted: row.mutedAt !== null,
    dmMembers: row.dmMembers,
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
      dmKey: channels.dmKey,
      createdAt: channels.createdAt,
      archivedAt: channels.archivedAt,
      memberCount: memberCountSql,
      myRole: mine.role,
      mutedAt: mine.mutedAt,
      unreadCount: unreadCountSql(viewerId, mine),
      mentionCount: mentionCountSql(viewerId, mine),
      dmMembers: dmMembersSql,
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

  // Checked before the idempotent path below, because joining a DM is not a no-op — it
  // is an operation that does not exist for DMs, and answering 200 would imply it does.
  if (isDirect(facts.kind)) {
    throw new AppError(409, 'not_joinable', 'A direct message is not something you join')
  }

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
  if (isDirect(facts.kind)) {
    throw new AppError(409, 'not_leavable', 'A direct message is not something you leave')
  }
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

// --- Unread state and preferences --------------------------------------------

/**
 * Moves the read cursor, and never backwards.
 *
 * Two tabs marking read at different points would otherwise fight, and a stale one would
 * un-read messages the other had already shown. The comparison is on `seq`, which is the
 * channel's own ordering, so this holds without needing to know which request arrived
 * first.
 */
export async function markRead(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  ref: string,
  messageId: string,
): Promise<Channel> {
  const { row, facts } = await requireReadable(db, viewer, ref)
  if (facts.membership === null) {
    throw new AppError(403, 'forbidden', 'Join the channel before marking it read')
  }

  const [target] = await db
    .select({ seq: messages.seq, channelId: messages.channelId })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1)
  if (!target || target.channelId !== row.id) throw notFound('No such message')

  await db
    .update(channelMembers)
    .set({ lastReadMessageId: messageId })
    .where(
      and(
        eq(channelMembers.channelId, row.id),
        eq(channelMembers.userId, viewer.id),
        // Only if this is genuinely further on than where we already were.
        sql`coalesce((select lr.seq from ${messages} lr where lr.id = ${channelMembers.lastReadMessageId}), 0) < ${target.seq}`,
      ),
    )

  // Only this person's badges changed, so only this person is told.
  bus.publish(unreadChanged(viewer.id, row.id))
  return getChannel(db, viewer, row.id)
}

/**
 * Muting is per person per channel, so it is a membership column rather than anything
 * about the channel — and it is deliberately not "notifications off": a mention still
 * badges and still pushes.
 */
export async function setMuted(
  db: Db,
  bus: EventBus,
  viewer: Viewer,
  ref: string,
  muted: boolean,
): Promise<Channel> {
  const { row, facts } = await requireReadable(db, viewer, ref)
  if (!canSetPreferences(viewer, facts)) {
    throw new AppError(403, 'forbidden', 'Join the channel before muting it')
  }

  await db
    .update(channelMembers)
    .set({ mutedAt: muted ? new Date() : null })
    .where(and(eq(channelMembers.channelId, row.id), eq(channelMembers.userId, viewer.id)))

  bus.publish(unreadChanged(viewer.id, row.id))
  return getChannel(db, viewer, row.id)
}

/** Who to consider notifying, and who among them is not listening to this room. */
export async function notifiableMembers(
  db: Db,
  channelId: string,
): Promise<Array<{ userId: string; muted: boolean }>> {
  const rows = await db
    .select({ userId: channelMembers.userId, mutedAt: channelMembers.mutedAt })
    .from(channelMembers)
    .innerJoin(users, eq(users.id, channelMembers.userId))
    .where(and(eq(channelMembers.channelId, channelId), isNull(users.deactivatedAt)))

  return rows.map((row) => ({ userId: row.userId, muted: row.mutedAt !== null }))
}
