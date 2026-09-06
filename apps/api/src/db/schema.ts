import {
  bigint,
  boolean,
  index,
  jsonb,
  foreignKey,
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
    /**
     * A DM's canonical identity: its member ids, sorted and joined. Null for named
     * channels.
     *
     * Opening a conversation with the same people twice has to land in the same place,
     * and "the same people" is the only thing that identifies a DM — it has no name to
     * collide on. The unique index turns find-or-create into one insert, which is what
     * makes two clients opening the same DM at once land together rather than making
     * two conversations that each hold half the history.
     */
    dmKey: text('dm_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('channels_slug_lower_idx').on(sql`lower(${t.slug})`),
    uniqueIndex('channels_dm_key_idx').on(t.dmKey),
  ],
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
    /**
     * A thread reply. Replies still take a `seq` in the channel — they are messages in
     * it — but the channel's own scrollback filters them out unless the author asked
     * for the echo below. Threads are one level deep: a reply's parent is always a
     * top-level message, which is enforced in the service.
     */
    parentId: uuid('parent_id'),
    /** Slack's "also send to channel": the reply appears in the channel as well. */
    alsoSendToChannel: boolean('also_send_to_channel').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('messages_channel_seq_idx').on(t.channelId, t.seq),
    uniqueIndex('messages_channel_rev_idx').on(t.channelId, t.rev),
    uniqueIndex('messages_idempotency_idx').on(t.channelId, t.authorId, t.clientMsgId),
    index('messages_parent_idx').on(t.parentId),
    foreignKey({ columns: [t.parentId], foreignColumns: [t.id], name: 'messages_parent_fk' }),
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
    /**
     * Muting suppresses notifications for ordinary messages and nothing else. A mention
     * still badges and still pushes — that is the whole distinction between "I am not
     * reading this room" and "do not contact me", and the roadmap's acceptance criterion
     * is exactly that a mention pierces a mute.
     *
     * The roadmap's data model also names `notification_pref`. It is deliberately absent:
     * a timestamp already answers the only question this phase asks, and two columns
     * describing one preference is the same drift problem that keeps unread state on one
     * column. Phase 9 can add finer control when something actually needs it.
     */
    mutedAt: timestamp('muted_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.userId] }),
    index('channel_members_user_idx').on(t.userId),
  ],
)

export type ChannelRow = typeof channels.$inferSelect
export type MessageRow = typeof messages.$inferSelect
export type ChannelMemberRow = typeof channelMembers.$inferSelect


// --- Phase 4: rich messages --------------------------------------------------

/**
 * Everything in this phase changes how a message *renders*, so everything here bumps
 * that message's `rev`. A reaction, a reply, an attachment and an unfurl are all just
 * new reasons for the row to be re-sent — which means Phase 3's reconnect-and-backfill
 * already covers the lot, and no second sync mechanism exists to drift from the first.
 */

/**
 * Uploaded before the message that carries it exists, so `message_id` starts null and
 * the send claims it. `uploaded_by` is what stops one person attaching another's
 * upload; orphans are simply rows that were never claimed, which Phase 8's retention
 * job can sweep on age.
 */
export const attachments = pgTable(
  'attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: uuid('message_id').references(() => messages.id),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id),
    storageKey: text('storage_key').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    width: bigint('width', { mode: 'number' }),
    height: bigint('height', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('attachments_message_idx').on(t.messageId)],
)

/**
 * One row per person per emoji per message, so the reactor list is just the rows and
 * the count is just how many there are. No counter column: counters drift, and this is
 * the same reasoning that keeps unread state on one column (CLAUDE.md).
 *
 * `emoji` is either a literal unicode grapheme or `:name:` naming a row in custom_emoji.
 */
export const reactions = pgTable(
  'reactions',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    emoji: text('emoji').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.userId, t.emoji] }),
    index('reactions_message_idx').on(t.messageId),
  ],
)

/** Workspace-wide custom emoji, referenced from a reaction as `:name:`. */
export const customEmoji = pgTable(
  'custom_emoji',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    storageKey: text('storage_key').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('custom_emoji_name_lower_idx').on(sql`lower(${t.name})`)],
)

/**
 * At most one per message, for the first link in it. Slack unfurls several; one covers
 * the overwhelming majority of messages here and keeps the fetcher's blast radius to a
 * single outbound request per message.
 *
 * `failed_at` is recorded as well as success: without it a message whose link is
 * unreachable would be retried on every restart, and the unfurler is the one thing in
 * this app that makes outbound requests.
 */
export const messageUnfurls = pgTable('message_unfurls', {
  messageId: uuid('message_id')
    .primaryKey()
    .references(() => messages.id),
  url: text('url').notNull(),
  title: text('title'),
  description: text('description'),
  imageUrl: text('image_url'),
  siteName: text('site_name'),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }),
  failedAt: timestamp('failed_at', { withTimezone: true }),
})

export type AttachmentRow = typeof attachments.$inferSelect
export type ReactionRow = typeof reactions.$inferSelect
export type CustomEmojiRow = typeof customEmoji.$inferSelect
export type MessageUnfurlRow = typeof messageUnfurls.$inferSelect


// --- Phase 5: DMs, presence, notifications -----------------------------------

export const mentionKind = pgEnum('mention_kind', ['user', 'channel', 'here'])

/**
 * Parsed out of the body at send time and stored, rather than re-derived on every read.
 *
 * The reason is that a mention is a fact about the moment it was written: `@here` meant
 * whoever was online then, and a handle that has since been renamed still mentioned the
 * person it named. Re-parsing an old message would quietly change who it had notified.
 *
 * `user_id` is null for `@channel` and `@here`, whose recipients are the channel's
 * members — resolved when the notification goes out, not stored one row per person.
 */
export const mentions = pgTable(
  'mentions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id),
    userId: uuid('user_id').references(() => users.id),
    kind: mentionKind('kind').notNull(),
  },
  (t) => [
    index('mentions_message_idx').on(t.messageId),
    index('mentions_user_idx').on(t.userId),
    // One mention of a given person per message, however many times they were named.
    uniqueIndex('mentions_unique_idx').on(
      t.messageId,
      t.kind,
      sql`coalesce(${t.userId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
  ],
)

/**
 * One row per browser that asked to be notified. The endpoint is the identity — a
 * browser that re-subscribes gets the same row back rather than a second one.
 *
 * Deleted rather than soft-deleted when the push service says the endpoint is gone:
 * this is not history, it is a live address that has stopped existing.
 */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('push_subscriptions_user_idx').on(t.userId)],
)

export type MentionRow = typeof mentions.$inferSelect
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect
