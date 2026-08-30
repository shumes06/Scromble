import type { Role } from '@scromble/shared'
import { AppError } from './errors.js'

/** Least to most privileged. */
const RANK: Record<Role, number> = { member: 0, admin: 1, super_admin: 2 }

export function atLeast(role: Role, minimum: Role): boolean {
  return RANK[role] >= RANK[minimum]
}

/**
 * Security invariant 3: role checks read the TARGET, not just the caller.
 *
 * An actor may only act on someone strictly below them. That is the whole reason an
 * admin cannot reset another admin's password or the super-admin's — being an admin
 * is not enough, the target has to be beneath you. Phase 2 leans on this for password
 * resets and deactivation.
 *
 * Acting on yourself is not covered here; self-service (changing your own password)
 * is a separate path with its own re-authentication requirement.
 */
export function canActOn(actor: { role: Role }, target: { role: Role }): boolean {
  return RANK[actor.role] > RANK[target.role]
}

export function assertCanActOn(
  actor: { id: string; role: Role },
  target: { role: Role; id?: string },
): void {
  if (target.id === actor.id) {
    throw new AppError(403, 'forbidden', 'Use the self-service path to act on your own account')
  }
  if (!canActOn(actor, target)) {
    throw new AppError(403, 'forbidden', 'You may not act on this account')
  }
}
