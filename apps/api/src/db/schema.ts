import { boolean, index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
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
