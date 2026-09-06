import { and, eq, isNull, sql } from 'drizzle-orm'
import type { MentionKind } from '@scromble/shared'
import { parseMentions } from '@scromble/shared'
import type { Db, DbOrTx } from '../../db/client.js'
import { channelMembers, mentions, users } from '../../db/schema.js'

export type ResolvedMention = { kind: MentionKind; userId: string | null }

/**
 * Turns the mentions in a body into rows to store.
 *
 * A named handle only becomes a mention if that person is in the channel. Mentioning
 * somebody who cannot see the message would either notify them about something they
 * cannot open, or quietly do nothing — and the second is what this does, deliberately:
 * the text still highlights, but nobody is told about a room they are not in.
 */
export async function resolveMentions(
  db: Db,
  channelId: string,
  body: string,
): Promise<ResolvedMention[]> {
  const parsed = parseMentions(body)
  if (parsed.length === 0) return []

  const handles = parsed.flatMap((m) => (m.kind === 'user' ? [m.handle] : []))
  const resolved: ResolvedMention[] = []

  if (handles.length > 0) {
    const rows = await db
      .select({ id: users.id, handle: users.handle })
      .from(users)
      .innerJoin(channelMembers, eq(channelMembers.userId, users.id))
      .where(
        and(
          eq(channelMembers.channelId, channelId),
          isNull(users.deactivatedAt),
          sql`lower(${users.handle}) in ${handles}`,
        ),
      )

    for (const row of rows) resolved.push({ kind: 'user', userId: row.id })
  }

  for (const mention of parsed) {
    if (mention.kind !== 'user') resolved.push({ kind: mention.kind, userId: null })
  }

  return resolved
}

export async function storeMentions(
  tx: DbOrTx,
  messageId: string,
  resolved: ResolvedMention[],
): Promise<void> {
  if (resolved.length === 0) return

  await tx
    .insert(mentions)
    .values(resolved.map((m) => ({ messageId, kind: m.kind, userId: m.userId })))
    // A handle named twice is one mention; the unique index says so and this obeys it.
    .onConflictDoNothing()
}

/** Replaces a message's mentions after an edit, so an added name is notified too. */
export async function replaceMentions(
  tx: DbOrTx,
  messageId: string,
  resolved: ResolvedMention[],
): Promise<void> {
  await tx.delete(mentions).where(eq(mentions.messageId, messageId))
  await storeMentions(tx, messageId, resolved)
}

export async function mentionsFor(db: Db, messageId: string): Promise<ResolvedMention[]> {
  const rows = await db
    .select({ kind: mentions.kind, userId: mentions.userId })
    .from(mentions)
    .where(eq(mentions.messageId, messageId))
  return rows
}
