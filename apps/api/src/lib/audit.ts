import type { Role } from '@scromble/shared'
import type { DbOrTx } from '../db/client.js'
import { auditLog } from '../db/schema.js'

/**
 * Security invariant 10: every privileged action writes a row naming issuer, target,
 * action and time. CLI actions included — those are attributed to the super-admin,
 * which is the only reason that role exists in the database.
 */
export type AuditAction =
  | 'user.seeded'
  | 'user.promoted'
  | 'user.demoted'
  | 'user.deactivated'
  | 'invite.created'
  | 'invite.revoked'
  | 'invite.claimed'
  | 'password.reset_issued'
  | 'password.reset_consumed'
  | 'password.changed'

export type AuditEntry = {
  actorId: string
  actorRole: Role
  action: AuditAction
  targetId?: string | null
  targetHandle?: string | null
  clientIp?: string | null
  metadata?: Record<string, unknown>
}

export async function writeAudit(db: DbOrTx, entry: AuditEntry): Promise<void> {
  await db.insert(auditLog).values({
    actorId: entry.actorId,
    actorRole: entry.actorRole,
    action: entry.action,
    targetId: entry.targetId ?? null,
    targetHandle: entry.targetHandle ?? null,
    clientIp: entry.clientIp ?? null,
    metadata: entry.metadata ?? null,
  })
}
