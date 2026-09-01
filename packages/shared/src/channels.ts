import { z } from 'zod'

/**
 * All four kinds exist from the start even though Phase 3 only creates two. Postgres
 * cannot add an enum value inside a transaction, and the migrator runs everything in
 * one — so a `dm` added in Phase 5 would mean a hand-written migration. Declaring the
 * full set now costs nothing.
 */
export const channelKindSchema = z.enum(['public', 'private', 'dm', 'group_dm'])
export type ChannelKind = z.infer<typeof channelKindSchema>

/** What Phase 3 lets you create. DMs are Phase 5 and come through a different route. */
export const createdChannelKindSchema = z.enum(['public', 'private'])

export const channelMemberRoleSchema = z.enum(['owner', 'member'])
export type ChannelMemberRole = z.infer<typeof channelMemberRoleSchema>

export const channelSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(48)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase letters, digits and dashes only')

export const channelNameSchema = z.string().trim().min(1).max(64)
export const channelTopicSchema = z.string().trim().max(200)
export const channelDescriptionSchema = z.string().trim().max(2000)

export const channelSchema = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  name: z.string(),
  topic: z.string().nullable(),
  description: z.string().nullable(),
  kind: channelKindSchema,
  createdAt: z.string(),
  archivedAt: z.string().nullable(),
  memberCount: z.number().int().nonnegative(),
  /** Whether the caller is a member. Public channels are readable either way. */
  joined: z.boolean(),
  role: channelMemberRoleSchema.nullable(),
})
export type Channel = z.infer<typeof channelSchema>

export const channelListResponseSchema = z.object({ channels: z.array(channelSchema) })
export type ChannelListResponse = z.infer<typeof channelListResponseSchema>

export const channelResponseSchema = z.object({ channel: channelSchema })
export type ChannelResponse = z.infer<typeof channelResponseSchema>

export const createChannelRequestSchema = z.object({
  slug: channelSlugSchema,
  name: channelNameSchema,
  kind: createdChannelKindSchema,
  topic: channelTopicSchema.optional(),
  description: channelDescriptionSchema.optional(),
})
export type CreateChannelRequest = z.infer<typeof createChannelRequestSchema>

/** Every field optional, but at least one has to be present or the request is a no-op. */
export const updateChannelRequestSchema = z
  .object({
    name: channelNameSchema.optional(),
    topic: channelTopicSchema.nullable().optional(),
    description: channelDescriptionSchema.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update')
export type UpdateChannelRequest = z.infer<typeof updateChannelRequestSchema>

export const channelMemberSchema = z.object({
  userId: z.string().uuid(),
  handle: z.string(),
  displayName: z.string(),
  role: channelMemberRoleSchema,
  joinedAt: z.string(),
})
export type ChannelMember = z.infer<typeof channelMemberSchema>

export const channelMemberListResponseSchema = z.object({
  members: z.array(channelMemberSchema),
})

/**
 * Private channels have no invite flow of their own in Phase 3: an existing member adds
 * someone by handle. Without this a private channel is a room of one.
 */
export const addChannelMemberRequestSchema = z.object({ handle: z.string().trim().min(1).max(32) })
export type AddChannelMemberRequest = z.infer<typeof addChannelMemberRequestSchema>
