import { z } from 'zod'
import { handleSchema } from './auth.js'

/** Slack's limit is nine others; the same shape of number for a fifty-person group. */
export const MAX_DM_MEMBERS = 9

export const openDmRequestSchema = z.object({
  /** Everyone except the caller, who is always included. */
  handles: z.array(handleSchema).min(1).max(MAX_DM_MEMBERS),
})
export type OpenDmRequest = z.infer<typeof openDmRequestSchema>

/**
 * A DM's members are fixed when it opens.
 *
 * Slack works the same way, and the reason is the identity: a DM is identified by who is
 * in it, so adding somebody would either rewrite that identity or leave two
 * conversations claiming the same one. Adding a person starts a new conversation, which
 * also means nobody is ever dropped into the middle of a history they could not see.
 */
export const dmMemberSchema = z.object({
  userId: z.string().uuid(),
  handle: z.string(),
  displayName: z.string(),
})
export type DmMember = z.infer<typeof dmMemberSchema>
