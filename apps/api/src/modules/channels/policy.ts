import type { ChannelKind, ChannelMemberRole, Role } from '@scromble/shared'
import { atLeast } from '../../lib/roles.js'

export type Viewer = { id: string; role: Role }

/** Everything the rules below need to know about one channel, from one viewer's angle. */
export type ChannelFacts = {
  id: string
  kind: ChannelKind
  archived: boolean
  /** The viewer's own membership row, or null if they are not in the channel. */
  membership: ChannelMemberRole | null
}

const isOpen = (kind: ChannelKind): boolean => kind === 'public'

/**
 * A DM is identified by who is in it, which makes its membership part of its identity
 * rather than a setting. So none of the usual channel verbs apply: you cannot join one,
 * you cannot be added to one, and there is nothing to rename or archive. Opening a
 * conversation with a different set of people is a different conversation.
 */
export const isDirect = (kind: ChannelKind): boolean => kind === 'dm' || kind === 'group_dm'

/**
 * Public channels are readable by the whole workspace whether or not you have joined —
 * that is what makes them public. Everything else is readable only from the inside, and
 * a caller who fails this must be told 404 rather than 403: a private channel's
 * existence is part of what is private.
 */
export function canRead(_viewer: Viewer, facts: ChannelFacts): boolean {
  return isOpen(facts.kind) || facts.membership !== null
}

/** Joining is self-service for public channels only; private ones add you (see below). */
export function canJoin(_viewer: Viewer, facts: ChannelFacts): boolean {
  return isOpen(facts.kind) && !facts.archived && facts.membership === null
}

export function canLeave(_viewer: Viewer, facts: ChannelFacts): boolean {
  // Leaving a DM would make it a conversation its own history says you were in, and
  // rejoining is not a thing a DM has. Closing it is the client's business.
  if (isDirect(facts.kind)) return false
  return facts.membership !== null
}

/**
 * Reading a public channel is not the same as talking in it: posting takes membership,
 * so "who is in this room" stays a real answer. An archive is read-only for everyone.
 */
export function canPost(viewer: Viewer, facts: ChannelFacts): boolean {
  return canRead(viewer, facts) && facts.membership !== null && !facts.archived
}

/**
 * Rename, re-topic, archive, and adding someone to a private channel.
 *
 * Workspace admins are included so that a channel whose owner has left is not stranded
 * forever. Phase 8 owns moderation proper; this is the smallest thing that keeps the
 * phase's own CRUD from having a dead end in it.
 */
export function canAdminister(viewer: Viewer, facts: ChannelFacts): boolean {
  // Nothing to administer: a DM has no name, no topic, and nobody who owns it.
  if (isDirect(facts.kind)) return false
  return facts.membership === 'owner' || atLeast(viewer.role, 'admin')
}

/**
 * Private channels have no invite tokens of their own: someone already inside adds you.
 * Public channels have nothing to add anyone to — you join them yourself.
 */
export function canAddMember(viewer: Viewer, facts: ChannelFacts): boolean {
  if (facts.archived) return false
  if (isOpen(facts.kind)) return false
  // Adding to a DM would change the thing that identifies it. Start another one.
  if (isDirect(facts.kind)) return false
  return facts.membership !== null || atLeast(viewer.role, 'admin')
}

/**
 * Muting is a private preference about a room you are in, so it needs membership and
 * nothing else — not even an unarchived channel, since an archive you were muting stays
 * muted.
 */
export function canSetPreferences(_viewer: Viewer, facts: ChannelFacts): boolean {
  return facts.membership !== null
}
