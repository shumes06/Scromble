import type { FastifyInstance } from 'fastify'
import { toggleReactionRequestSchema, type MessageResponse } from '@scromble/shared'
import { currentUser, requireAuth } from '../../lib/session.js'
import { parseBody } from '../../lib/validate.js'
import type { Viewer } from '../channels/policy.js'
import { reactorsFor, toggleReaction } from './service.js'

const viewerOf = (user: { id: string; role: Viewer['role'] }): Viewer => ({
  id: user.id,
  role: user.role,
})

export function reactionRoutes(app: FastifyInstance): void {
  const authed = { preHandler: requireAuth }
  type Id = { Params: { id: string } }

  /**
   * Returns the whole message, not just the reaction. The socket event carries the
   * message too, so a client that reacts and a client that watches someone react apply
   * exactly the same update — there is no second shape to keep in step.
   */
  app.post<Id>('/api/messages/:id/reactions', authed, async (req): Promise<MessageResponse> => {
    const body = parseBody(toggleReactionRequestSchema, req.body)
    const message = await toggleReaction(
      app.db,
      app.bus,
      viewerOf(currentUser(req)),
      req.params.id,
      body.emoji,
    )
    return { message }
  })

  /** The reactor list on its own, for a hover card that does not want the message. */
  app.get<Id>('/api/messages/:id/reactions', authed, async (req) => ({
    reactions: await reactorsFor(app.db, viewerOf(currentUser(req)), req.params.id),
  }))
}
