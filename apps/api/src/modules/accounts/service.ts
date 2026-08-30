import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { InviteSummary, PasswordResetNotice, Role, SessionUser } from '@scromble/shared'
import type { Db, DbOrTx } from '../../db/client.js'
import { invites, resetTokens, users, type UserRow } from '../../db/schema.js'
import { AppError } from '../../lib/errors.js'
import { hashPassword, verifyPassword } from '../../lib/password.js'
import { assertCanActOn } from '../../lib/roles.js'
import { writeAudit } from '../../lib/audit.js'
import { revokeAllSessions } from '../auth/service.js'
import { INVITE_TTL_MS, RESET_TTL_MS, generateToken, hashToken } from './tokens.js'

export type Actor = { id: string; role: Role; handle: string }

async function requireUserByHandle(db: Db, handle: string): Promise<UserRow> {
  const [row] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.handle}) = lower(${handle})`)
    .limit(1)
  if (!row) throw new AppError(404, 'not_found', 'No such user')
  return row
}

// --- Invites -----------------------------------------------------------------

export async function createInvite(
  db: Db,
  actor: Actor,
  clientIp: string,
): Promise<{ id: string; token: string; expiresAt: Date }> {
  const token = generateToken()
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS)

  // roleGranted is not a parameter. An admin cannot manufacture a peer.
  const [row] = await db
    .insert(invites)
    .values({ tokenHash: hashToken(token), createdBy: actor.id, roleGranted: 'member', expiresAt })
    .returning({ id: invites.id })
  if (!row) throw new Error('invite insert returned no row')

  await writeAudit(db, {
    actorId: actor.id,
    actorRole: actor.role,
    action: 'invite.created',
    clientIp,
    metadata: { inviteId: row.id, expiresAt: expiresAt.toISOString() },
  })

  return { id: row.id, token, expiresAt }
}

export async function listInvites(db: Db): Promise<InviteSummary[]> {
  const creator = alias(users, 'creator')
  const claimer = alias(users, 'claimer')
  const rows = await db
    .select({
      id: invites.id,
      createdAt: invites.createdAt,
      expiresAt: invites.expiresAt,
      consumedAt: invites.consumedAt,
      revokedAt: invites.revokedAt,
      createdByHandle: creator.handle,
      claimedByHandle: claimer.handle,
    })
    .from(invites)
    .innerJoin(creator, eq(creator.id, invites.createdBy))
    .leftJoin(claimer, eq(claimer.id, invites.consumedBy))
    .orderBy(desc(invites.createdAt))

  const now = Date.now()
  return rows.map((row) => ({
    id: row.id,
    status: row.revokedAt
      ? 'revoked'
      : row.consumedAt
        ? 'claimed'
        : row.expiresAt.getTime() <= now
          ? 'expired'
          : 'pending',
    createdByHandle: row.createdByHandle,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    claimedByHandle: row.claimedByHandle,
  }))
}

export async function revokeInvite(
  db: Db,
  actor: Actor,
  inviteId: string,
  clientIp: string,
): Promise<void> {
  const updated = await db
    .update(invites)
    .set({ revokedAt: new Date() })
    .where(and(eq(invites.id, inviteId), isNull(invites.consumedAt), isNull(invites.revokedAt)))
    .returning({ id: invites.id })

  if (updated.length === 0) throw new AppError(404, 'not_found', 'No such open invite')

  await writeAudit(db, {
    actorId: actor.id,
    actorRole: actor.role,
    action: 'invite.revoked',
    clientIp,
    metadata: { inviteId },
  })
}

/** Returns null for expired, consumed, revoked or unknown — the caller must 404 all four. */
export async function findOpenInvite(db: Db, token: string) {
  const [row] = await db
    .select()
    .from(invites)
    .where(eq(invites.tokenHash, hashToken(token)))
    .limit(1)

  if (!row) return null
  if (row.revokedAt || row.consumedAt) return null
  if (row.expiresAt.getTime() <= Date.now()) return null
  return row
}

export async function claimInvite(
  db: Db,
  token: string,
  input: { handle: string; displayName: string; password: string },
  clientIp: string,
): Promise<UserRow> {
  const invite = await findOpenInvite(db, token)
  if (!invite) throw new AppError(404, 'not_found', 'This invite link is not valid')

  const [taken] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.handle}) = lower(${input.handle})`)
    .limit(1)
  if (taken) throw new AppError(409, 'handle_taken', 'That handle is already in use')

  const passwordHash = await hashPassword(input.password)

  return db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        handle: input.handle,
        displayName: input.displayName,
        // Never invite.roleGranted-as-given: members only, whatever the column says.
        role: 'member',
        passwordHash,
      })
      .returning()
    if (!user) throw new Error('user insert returned no row')

    // Conditional so two people racing the same link cannot both become members.
    const consumed = await tx
      .update(invites)
      .set({ consumedAt: new Date(), consumedBy: user.id })
      .where(and(eq(invites.id, invite.id), isNull(invites.consumedAt), isNull(invites.revokedAt)))
      .returning({ id: invites.id })
    if (consumed.length === 0) throw new AppError(404, 'not_found', 'This invite link is not valid')

    await writeAudit(tx, {
      actorId: user.id,
      actorRole: 'member',
      action: 'invite.claimed',
      targetId: user.id,
      targetHandle: user.handle,
      clientIp,
      metadata: { inviteId: invite.id },
    })

    return user
  })
}

// --- Passwords ---------------------------------------------------------------

/**
 * Kills every outstanding reset link for a user. Whoever issued one can also use it, so
 * any event that re-establishes the account's password has to close that window — or a
 * member who changes their own password still leaves the admin an hour-long key.
 */
async function invalidateResetTokens(tx: DbOrTx, userId: string, except?: string): Promise<void> {
  const conditions = [eq(resetTokens.userId, userId), isNull(resetTokens.consumedAt)]
  if (except) conditions.push(sql`${resetTokens.id} <> ${except}`)
  await tx
    .update(resetTokens)
    .set({ consumedAt: new Date() })
    .where(and(...conditions))
}

/**
 * Issuing a reset kills every session the target holds and flags the account, so they
 * are locked out of everything until they pick a new password — whether they follow the
 * link or sign in with the old password they still remember.
 */
export async function issueReset(
  db: Db,
  actor: Actor,
  targetHandle: string,
  clientIp: string,
): Promise<{ token: string; expiresAt: Date; target: UserRow }> {
  const target = await requireUserByHandle(db, targetHandle)

  // Security invariant 3: the check reads the target's role, not just the caller's.
  assertCanActOn(actor, target)

  const token = generateToken()
  const expiresAt = new Date(Date.now() + RESET_TTL_MS)

  await db.transaction(async (tx) => {
    await tx
      .insert(resetTokens)
      .values({ tokenHash: hashToken(token), userId: target.id, issuedBy: actor.id, expiresAt })
    await tx.update(users).set({ mustChangePw: true }).where(eq(users.id, target.id))
    await revokeAllSessions(tx, target.id)
    await writeAudit(tx, {
      actorId: actor.id,
      actorRole: actor.role,
      action: 'password.reset_issued',
      targetId: target.id,
      targetHandle: target.handle,
      clientIp,
      metadata: { expiresAt: expiresAt.toISOString() },
    })
  })

  return { token, expiresAt, target }
}

export async function consumeReset(
  db: Db,
  token: string,
  newPassword: string,
  clientIp: string,
): Promise<UserRow> {
  const [row] = await db
    .select()
    .from(resetTokens)
    .where(eq(resetTokens.tokenHash, hashToken(token)))
    .limit(1)

  if (!row || row.consumedAt || row.expiresAt.getTime() <= Date.now()) {
    throw new AppError(404, 'not_found', 'This reset link is not valid')
  }

  const [owner] = await db.select().from(users).where(eq(users.id, row.userId)).limit(1)
  // A link issued before someone was deactivated must not let them back in.
  if (!owner || owner.deactivatedAt) {
    throw new AppError(404, 'not_found', 'This reset link is not valid')
  }

  const passwordHash = await hashPassword(newPassword)

  return db.transaction(async (tx) => {
    // Conditional update: single-use even if two requests arrive together.
    const consumed = await tx
      .update(resetTokens)
      .set({ consumedAt: new Date() })
      .where(and(eq(resetTokens.id, row.id), isNull(resetTokens.consumedAt)))
      .returning({ id: resetTokens.id })
    if (consumed.length === 0) {
      throw new AppError(404, 'not_found', 'This reset link is not valid')
    }

    const [user] = await tx
      .update(users)
      .set({ passwordHash, mustChangePw: false })
      .where(eq(users.id, row.userId))
      .returning()
    if (!user) throw new Error('user update returned no row')

    // Consuming a reset invalidates every session that user holds, and every other
    // reset link outstanding against them.
    await revokeAllSessions(tx, user.id)
    await invalidateResetTokens(tx, user.id, row.id)

    await writeAudit(tx, {
      actorId: user.id,
      actorRole: user.role,
      action: 'password.reset_consumed',
      targetId: user.id,
      targetHandle: user.handle,
      clientIp,
      metadata: { issuedBy: row.issuedBy },
    })

    return user
  })
}

export async function changeOwnPassword(
  db: Db,
  user: SessionUser,
  sessionId: string,
  input: { currentPassword: string; newPassword: string },
  clientIp: string,
): Promise<void> {
  const [row] = await db.select().from(users).where(eq(users.id, user.id)).limit(1)
  if (!row) throw new AppError(404, 'not_found', 'No such user')

  if (!(await verifyPassword(row.passwordHash, input.currentPassword))) {
    throw new AppError(403, 'invalid_credentials', 'Current password is incorrect')
  }

  const passwordHash = await hashPassword(input.newPassword)

  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash, mustChangePw: false }).where(eq(users.id, row.id))
    // Every other session dies; the tab you are sitting in survives.
    await revokeAllSessions(tx, row.id, sessionId)
    await invalidateResetTokens(tx, row.id)
    await writeAudit(tx, {
      actorId: row.id,
      actorRole: row.role,
      action: 'password.changed',
      targetId: row.id,
      targetHandle: row.handle,
      clientIp,
    })
  })
}

/** Names the admin who reset you, in the app, as the roadmap's stated mitigation. */
export async function passwordResetNotice(
  db: Db,
  user: SessionUser,
): Promise<PasswordResetNotice | null> {
  if (!user.mustChangePassword) return null

  const [row] = await db
    .select({
      byHandle: users.handle,
      byDisplayName: users.displayName,
      at: resetTokens.createdAt,
      issuedBy: resetTokens.issuedBy,
    })
    .from(resetTokens)
    .innerJoin(users, eq(users.id, resetTokens.issuedBy))
    .where(and(eq(resetTokens.userId, user.id), isNull(resetTokens.consumedAt)))
    .orderBy(desc(resetTokens.createdAt))
    .limit(1)

  if (!row || row.issuedBy === user.id) return null
  return { byHandle: row.byHandle, byDisplayName: row.byDisplayName, at: row.at.toISOString() }
}

// --- Deactivation ------------------------------------------------------------

/** Deactivated, never deleted: hard deletion would tear holes in shared history. */
export async function deactivate(
  db: Db,
  actor: Actor,
  targetHandle: string,
  clientIp: string,
): Promise<UserRow> {
  const target = await requireUserByHandle(db, targetHandle)
  assertCanActOn(actor, target)

  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(users)
      .set({ deactivatedAt: new Date() })
      .where(eq(users.id, target.id))
      .returning()
    if (!updated) throw new Error('user update returned no row')

    await revokeAllSessions(tx, target.id)
    await invalidateResetTokens(tx, target.id)
    await writeAudit(tx, {
      actorId: actor.id,
      actorRole: actor.role,
      action: 'user.deactivated',
      targetId: target.id,
      targetHandle: target.handle,
      clientIp,
    })

    return updated
  })
}
