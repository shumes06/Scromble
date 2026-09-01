import { z } from 'zod'

/**
 * Either a literal unicode emoji or `:name:` naming a custom one. Both live in the same
 * column because a reaction is a reaction — the client decides whether to draw a
 * character or an image, and nothing else in the system has to care which it got.
 */
export const reactionKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(34)
  .refine(
    (value) => /^:[a-z0-9][a-z0-9_-]{0,31}:$/.test(value) || (!value.includes(':') && value.length <= 16),
    'a unicode emoji or :custom_name:',
  )

/**
 * The reactor list, not just a count. For fifty people the names fit in the message
 * payload, so "who reacted" needs no second request and survives a cold load — and
 * there is no counter column to drift from the rows it counts.
 */
export const reactionSchema = z.object({
  emoji: reactionKeySchema,
  count: z.number().int().positive(),
  /** Ordered oldest first, so the list reads as the order people arrived. */
  reactors: z.array(z.object({ userId: z.string().uuid(), handle: z.string(), displayName: z.string() })),
})
export type Reaction = z.infer<typeof reactionSchema>

/**
 * Deliberately not a field on the wire. A message event is broadcast to a whole channel,
 * so every field in it has to mean the same thing to everyone who receives it — and
 * "did *you* react" does not. The reactor list is already there, so each client answers
 * it for itself and the payload stays identical for all of them.
 */
export const reactedBy = (reaction: Reaction, userId: string): boolean =>
  reaction.reactors.some((r) => r.userId === userId)

export const toggleReactionRequestSchema = z.object({ emoji: reactionKeySchema })
export type ToggleReactionRequest = z.infer<typeof toggleReactionRequestSchema>
