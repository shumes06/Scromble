import type { FastifyInstance } from 'fastify'
import {
  addChannelMemberRequestSchema,
  createChannelRequestSchema,
  markReadRequestSchema,
  setMutedRequestSchema,
  updateChannelRequestSchema,
  type ChannelListResponse,
  type ChannelResponse,
} from '@scromble/shared'
import { currentUser, requireAuth } from '../../lib/session.js'
import { parseBody } from '../../lib/validate.js'
import {
  addMember,
  archiveChannel,
  createChannel,
  getChannel,
  joinChannel,
  leaveChannel,
  listChannels,
  listMembers,
  markRead,
  setMuted,
  updateChannel,
} from './service.js'
import type { Viewer } from './policy.js'

const viewerOf = (user: { id: string; role: Viewer['role'] }): Viewer => ({
  id: user.id,
  role: user.role,
})

/**
 * Channels are addressed by id or slug throughout, so `/c/general` in the browser needs
 * no lookup round trip before it can ask for anything.
 */
export function channelRoutes(app: FastifyInstance): void {
  const authed = { preHandler: requireAuth }
  type Ref = { Params: { ref: string } }

  app.get('/api/channels', authed, async (req): Promise<ChannelListResponse> => {
    return { channels: await listChannels(app.db, viewerOf(currentUser(req))) }
  })

  app.post('/api/channels', authed, async (req, reply): Promise<ChannelResponse> => {
    const body = parseBody(createChannelRequestSchema, req.body)
    const channel = await createChannel(app.db, app.bus, viewerOf(currentUser(req)), body)
    reply.status(201)
    return { channel }
  })

  app.get<Ref>('/api/channels/:ref', authed, async (req): Promise<ChannelResponse> => {
    return { channel: await getChannel(app.db, viewerOf(currentUser(req)), req.params.ref) }
  })

  app.patch<Ref>('/api/channels/:ref', authed, async (req): Promise<ChannelResponse> => {
    const body = parseBody(updateChannelRequestSchema, req.body)
    const channel = await updateChannel(
      app.db,
      app.bus,
      viewerOf(currentUser(req)),
      req.params.ref,
      body,
    )
    return { channel }
  })

  /** Archive is a channel's only delete — the history in it has to survive. */
  app.post<Ref>('/api/channels/:ref/archive', authed, async (req): Promise<ChannelResponse> => {
    const channel = await archiveChannel(app.db, app.bus, viewerOf(currentUser(req)), req.params.ref)
    return { channel }
  })

  app.post<Ref>('/api/channels/:ref/join', authed, async (req): Promise<ChannelResponse> => {
    const channel = await joinChannel(app.db, app.bus, viewerOf(currentUser(req)), req.params.ref)
    return { channel }
  })

  app.post<Ref>('/api/channels/:ref/leave', authed, async (req, reply) => {
    await leaveChannel(app.db, app.bus, viewerOf(currentUser(req)), req.params.ref)
    return reply.status(204).send()
  })

  /**
   * Moves the read cursor. The only write anywhere that changes an unread count, because
   * the counts are derived from this one column and never stored.
   */
  app.post<Ref>('/api/channels/:ref/read', authed, async (req): Promise<ChannelResponse> => {
    const body = parseBody(markReadRequestSchema, req.body)
    const channel = await markRead(
      app.db,
      app.bus,
      viewerOf(currentUser(req)),
      req.params.ref,
      body.messageId,
    )
    return { channel }
  })

  app.post<Ref>('/api/channels/:ref/mute', authed, async (req): Promise<ChannelResponse> => {
    const body = parseBody(setMutedRequestSchema, req.body)
    const channel = await setMuted(
      app.db,
      app.bus,
      viewerOf(currentUser(req)),
      req.params.ref,
      body.muted,
    )
    return { channel }
  })

  app.get<Ref>('/api/channels/:ref/members', authed, async (req) => {
    return { members: await listMembers(app.db, viewerOf(currentUser(req)), req.params.ref) }
  })

  app.post<Ref>('/api/channels/:ref/members', authed, async (req) => {
    const body = parseBody(addChannelMemberRequestSchema, req.body)
    const members = await addMember(
      app.db,
      app.bus,
      viewerOf(currentUser(req)),
      req.params.ref,
      body.handle,
    )
    return { members }
  })
}
