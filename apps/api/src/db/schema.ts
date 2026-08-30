import {
  boolean,
  index,
  jsonb,
  pgEnum,
  pgTable,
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
