import { z } from 'zod'

export const mentionKindSchema = z.enum(['user', 'channel', 'here'])
export type MentionKind = z.infer<typeof mentionKindSchema>

/**
 * What a mention looks like, defined once — in two pieces, because the server searches a
 * whole body for them while the client's parser tests one position at a time. Both use
 * these, so what gets highlighted is exactly what got stored as a notification.
 *
 * The handle may not *end* in punctuation, so "thanks @ada." mentions Ada and leaves the
 * full stop in the sentence. Getting this wrong by trimming afterwards is a trap: a
 * parser advances by what it matched, so the pattern has to be the thing that stops short.
 */
export const MENTION_HANDLE = /^@([a-z0-9](?:[a-z0-9._-]{0,30}[a-z0-9])?)/i

/**
 * What may not sit immediately before the `@`. Without this, `someone@example.com` reads
 * as a mention of `example` — which is most email addresses in most messages.
 */
export const MENTION_BOUNDARY_BEFORE = /[\w@/]/

/** True if a mention starts at exactly this index. */
export const startsMentionAt = (source: string, index: number): boolean => {
  if (source[index] !== '@') return false
  if (index === 0) return true
  const before = source[index - 1]
  return before === undefined || !MENTION_BOUNDARY_BEFORE.test(before)
}

export type ParsedMention =
  | { kind: 'user'; handle: string }
  | { kind: 'channel' }
  | { kind: 'here' }

/**
 * Blanks out code, preserving length so nothing else shifts.
 *
 * `@here` inside a code span is someone showing you what `@here` looks like, and
 * notifying the whole channel because of it would make the feature unusable for exactly
 * the conversations where it comes up.
 */
export function withoutCode(body: string): string {
  const blank = (match: string) => ' '.repeat(match.length)
  return body
    .replace(/```[\s\S]*?(```|$)/g, blank)
    .replace(/`[^`\n]*`/g, blank)
}

/** Every distinct mention in a message, in the order they first appear. */
export function parseMentions(body: string): ParsedMention[] {
  const text = withoutCode(body)
  const out: ParsedMention[] = []
  const seen = new Set<string>()

  for (let i = 0; i < text.length; i++) {
    if (!startsMentionAt(text, i)) continue

    const match = MENTION_HANDLE.exec(text.slice(i))
    const handle = (match?.[1] ?? '').toLowerCase()
    if (!match || handle.length < 2) continue
    // Skip past what was matched, so a handle cannot be found inside itself.
    i += match[0].length - 1

    const mention: ParsedMention =
      handle === 'channel'
        ? { kind: 'channel' }
        : handle === 'here'
          ? { kind: 'here' }
          : { kind: 'user', handle }

    const key = mention.kind === 'user' ? `user:${mention.handle}` : mention.kind
    if (seen.has(key)) continue
    seen.add(key)
    out.push(mention)
  }

  return out
}

/** Whether a stored mention is aimed at this viewer. */
export const mentionTargets = (
  mention: { kind: MentionKind; userId: string | null },
  userId: string,
): boolean => (mention.kind === 'user' ? mention.userId === userId : true)
