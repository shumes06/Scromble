import type { ChannelKind, NotifyReason } from '@scromble/shared'
import type { ResolvedMention } from '../mentions/service.js'

export type Recipient = { userId: string; muted: boolean }

export type Notification = { userId: string; reason: NotifyReason }

/**
 * Who should hear about a message, and why.
 *
 * Pure, because this is the rule the phase is actually judged on and it should be
 * assertable without a database, a socket or a push service. Everything it needs is an
 * argument.
 *
 * The three reasons are ordered by how personal they are, and mute only silences the
 * least personal one:
 *
 *   mention — somebody named you. Pierces a mute, always. That is the whole difference
 *             between "I am not reading this room" and "do not contact me".
 *   direct  — a DM. Someone chose to write to you specifically, so a mute is the only
 *             thing that stops it.
 *   message — ordinary channel traffic, which a mute silences.
 *
 * `@here` resolves against who is online *now*, which is what distinguishes it from
 * `@channel`. That is why presence is a parameter: the same message notifies different
 * people depending on when it was sent, and it has to be decided at that moment.
 */
export function decideNotifications(input: {
  authorId: string
  channelKind: ChannelKind
  mentions: ResolvedMention[]
  recipients: Recipient[]
  onlineUserIds: ReadonlySet<string>
}): Notification[] {
  const { authorId, channelKind, mentions, recipients, onlineUserIds } = input

  const namedDirectly = new Set(
    mentions.flatMap((m) => (m.kind === 'user' && m.userId ? [m.userId] : [])),
  )
  const mentionsChannel = mentions.some((m) => m.kind === 'channel')
  const mentionsHere = mentions.some((m) => m.kind === 'here')
  const isDirect = channelKind === 'dm' || channelKind === 'group_dm'

  const out: Notification[] = []

  for (const recipient of recipients) {
    // Nobody is notified about their own message, however they wrote it.
    if (recipient.userId === authorId) continue

    const mentioned =
      namedDirectly.has(recipient.userId) ||
      mentionsChannel ||
      (mentionsHere && onlineUserIds.has(recipient.userId))

    const reason: NotifyReason = mentioned ? 'mention' : isDirect ? 'direct' : 'message'

    if (recipient.muted && reason === 'message') continue
    out.push({ userId: recipient.userId, reason })
  }

  return out
}

/**
 * Whether to spend a push on it, as opposed to only a badge.
 *
 * A mention always earns one: it is the case the roadmap singles out, and being named is
 * worth interrupting someone for. Everything else waits until they are not already
 * looking — pushing a message to somebody watching it arrive is noise.
 */
export const shouldPush = (notification: Notification, online: boolean): boolean =>
  notification.reason === 'mention' || !online
