import type { FastifyInstance } from 'fastify'
import { openDmRequestSchema, type ChannelResponse } from '@scromble/shared'
import { currentUser, requireAuth } from '../../lib/session.js'
import { parseBody } from '../../lib/validate.js'
import type { Viewer } from '../channels/policy.js'
import { openDm } from './service.js'

const viewerOf = (user: { id: string; role: Viewer['role'] }): Viewer => ({
  id: user.id,
  role: user.role,
})

export function dmRoutes(app: FastifyInstance): void {
  /**
   * Find or create, so the client can call it every time somebody clicks a name without
   * having to remember whether that conversation exists. 200 rather than 201 because it
   * usually already does — the same reasoning as an idempotent send.
   */
  app.post('/api/dms', { preHandler: requireAuth }, async (req): Promise<ChannelResponse> => {
    const body = parseBody(openDmRequestSchema, req.body)
    const { channel } = await openDm(app.db, app.bus, viewerOf(currentUser(req)), body.handles)
    return { channel }
  })
}
