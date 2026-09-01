import {
  bigint,
  boolean,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

export const userRole = pgEnum('user_role', ['member', 'admin', 'super_admin'])

/**
 * Deactivated, never deleted: `deactivated_at` blocks login and hides the user from
 * pickers, but their messages and files stay and still render with their name.
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    handle: text('handle').notNull(),
    displayName: text('display_name').notNull(),
    avatarUrl: text('avatar_url'),
    role: userRole('role').notNull().default('member'),
    passwordHash: text('password_hash').notNull(),
    mustChangePw: boolean('must_change_pw').notNull().default(false),
    statusText: text('status_text'),
    statusEmoji: text('status_emoji'),
    timezone: text('timezone'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('users_handle_lower_idx').on(sql`lower(${t.handle})`)],
)

/**
 * Server-side sessions rather than signed cookies: Phase 2 has to invalidate every
 * session a user holds the moment a reset token is consumed, and you cannot revoke
 * a stateless token.
 *
 * `token_hash` is SHA-256, not Argon2 — the token is 32 bytes of CSPRNG output, so
 * there is no low-entropy secret to slow an attacker down over, and this is looked
 * up on every single request.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    csrfToken: text('csrf_token').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('sessions_user_id_idx').on(t.userId)],
)

export type UserRow = typeof users.$inferSelect
export type SessionRow = typeof sessions.$inferSelect

/**
 * Single-use member invites. Only the hash is stored: the link is shown to the admin
 * once and is a bearer token until it is claimed. `role_granted` exists because the
 * roadmap's data model names it, but nothing ever writes anything but 'member' —
 * security invariant 2 keeps admin creation in the CLI.
 */
export const invites = pgTable(
  'invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenHash: text('token_hash').notNull().unique(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    roleGranted: userRole('role_granted').notNull().default('member'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    consumedBy: uuid('consumed_by').references(() => users.id),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('invites_created_by_idx').on(t.createdBy)],
)

/**
 * One hour is plenty when delivery is face to face or over a side channel the group
 * already uses. Hashed and single-use for the same reason as invites.
 */
export const resetTokens = pgTable(
  'reset_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    issuedBy: uuid('issued_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
  },
  (t) => [index('reset_tokens_user_id_idx').on(t.userId)],
)

/**
 * Security invariant 10. Append-only in practice: nothing in the app updates or deletes
 * a row here. CLI actions land here too, attributed to the super-admin — which is the
 * only reason that role exists in the database at all.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => users.id),
    actorRole: userRole('actor_role').notNull(),
    action: text('action').notNull(),
    targetId: uuid('target_id').references(() => users.id),
    /** Denormalised so the log still reads correctly if a handle is ever changed. */
    targetHandle: text('target_handle'),
    clientIp: text('client_ip'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_log_created_at_idx').on(t.createdAt),
    index('audit_log_target_idx').on(t.targetId),
  ],
)

export type InviteRow = typeof invites.$inferSelect
export type ResetTokenRow = typeof resetTokens.$inferSelect
export type AuditRow = typeof auditLog.$inferSelect

// --- Phase 3: channels and messages ------------------------------------------

export const channelKind = pgEnum('channel_kind', ['public', 'private', 'dm', 'group_dm'])
export const channelMemberRole = pgEnum('channel_member_role', ['owner', 'member'])

/**
 * `seq_counter` is the ordering allocator for everything in the channel, and the reason
 * reconnect-and-backfill can be exact rather than approximate.
 *
 * A write does `UPDATE channels SET seq_counter = seq_counter + 1 ... RETURNING` inside
 * its own transaction, so the row lock serialises writers to one channel: a second
 * writer cannot draw a number until the first has committed. Allocation order therefore
 * equals commit order, and a reader can never see number N+1 while N is still invisible.
 *
 * A `bigserial` would not do this. Sequences hand out numbers before commit and do not
 * roll back, so two concurrent inserts routinely become visible out of order and an
 * aborted one leaves a permanent hole — either of which makes a cursor-following client
 * skip a message and never learn it did. Serialising writes per channel costs a row
 * lock held for one round trip, which for fifty people is nothing.
 *
 * Archived, never deleted: channels hold shared history (CLAUDE.md).
 */
export const channels = pgTable(
  'channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    topic: text('topic'),
    description: text('description'),
    kind: channelKind('kind').notNull().default('public'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    seqCounter: bigint('seq_counter', { mode: 'number' }).notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('channels_slug_lower_idx').on(sql`lower(${t.slug})`)],
)

/**
 * `seq` is position, allocated once. `rev` is last-changed, re-allocated on every edit
 * and delete. Both come from the channel's counter, so `WHERE rev > $cursor` returns
 * new messages, edits and deletions in one ordered answer — see packages/shared.
 *
 * `client_msg_id` is the idempotency key: unique per author per channel, so a send
 * retried after a dropped socket collides instead of duplicating. Author is part of the
 * key because the id is minted client-side and two clients could pick the same one.
 *
 * A deleted message keeps its body in the database and stops serving it. The row has to
 * survive (soft delete only), and Phase 8's moderation wants to see what was taken down.
 */
export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id),
    body: text('body').notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    rev: bigint('rev', { mode: 'number' }).notNull(),
    clientMsgId: text('client_msg_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('messages_channel_seq_idx').on(t.channelId, t.seq),
    uniqueIndex('messages_channel_rev_idx').on(t.channelId, t.rev),
    uniqueIndex('messages_idempotency_idx').on(t.channelId, t.authorId, t.clientMsgId),
  ],
)

/**
 * `last_read_message_id` is the single source of truth for unread state (CLAUDE.md) —
 * never a counter column, never a separate table, because counters drift. Phase 5 reads
 * it; it lives here from the moment the table exists so nothing is tempted to invent a
 * second answer in the meantime.
 */
export const channelMembers = pgTable(
  'channel_members',
  {
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: channelMemberRole('role').notNull().default('member'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    lastReadMessageId: uuid('last_read_message_id').references(() => messages.id),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.userId] }),
    index('channel_members_user_idx').on(t.userId),
  ],
)

export type ChannelRow = typeof channels.$inferSelect
export type MessageRow = typeof messages.$inferSelect
export type ChannelMemberRow = typeof channelMembers.$inferSelect
