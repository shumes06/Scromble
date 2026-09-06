import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  presenceStateSchema,
  updateStatusRequestSchema,
  type PresenceListResponse,
} from '@scromble/shared'
import { users } from '../../db/schema.js'
import { currentUser, requireAuth } from '../../lib/session.js'
import { parseBody } from '../../lib/validate.js'
import type { Viewer } from '../channels/policy.js'
import { requireReadable } from '../channels/service.js'
import { directory } from '../dms/service.js'
import { presenceChanged, typingChanged } from './events.js'

const viewerOf = (user: { id: string; role: Viewer['role'] }): Viewer => ({
  id: user.id,
  role: user.role,
})

/**
 * The REST twins for presence and typing.
 *
 * Presence is inherently live, but a page that has just loaded still has to draw the
 * dots — and the invariant is not negotiable: a cold load must work without the socket.
 * Typing gets a twin too, so the socket event is never the only way to say it.
 */
export function presenceRoutes(app: FastifyInstance): void {
  const authed = { preHandler: requireAuth }

  app.get('/api/presence', authed, async (): Promise<PresenceListResponse> => {
    return { present: app.presence.present() }
  })

  app.get('/api/directory', authed, async () => ({ users: await directory(app.db) }))

  app.post('/api/presence/heartbeat', authed, async (req, reply) => {
    const body = parseBody(z.object({ state: presenceStateSchema }), req.body)
    // Keyed on the session rather than a socket id, so a client with no socket at all can
    // still say it is here — and its heartbeat expires exactly the same way.
    app.presence.heartbeat(currentUser(req).id, `session:${req.session?.id ?? ''}`, body.state)
    return reply.status(204).send()
  })

  app.post<{ Params: { ref: string } }>('/api/channels/:ref/typing', authed, async (req, reply) => {
    const viewer = viewerOf(currentUser(req))
    const { row, facts } = await requireReadable(app.db, viewer, req.params.ref)
    // Only somebody who could actually post can be typing. Silently ignored rather than
    // refused: a stale keystroke is not worth an error.
    if (facts.membership === null || facts.archived) return reply.status(204).send()

    app.presence.markTyping(row.id, viewer.id)
    app.bus.publish(typingChanged(row.id, app.presence.typingIn(row.id)))
    return reply.status(204).send()
  })

  app.get<{ Params: { ref: string } }>('/api/channels/:ref/typing', authed, async (req) => {
    const { row } = await requireReadable(app.db, viewerOf(currentUser(req)), req.params.ref)
    return { channelId: row.id, userIds: app.presence.typingIn(row.id) }
  })

  /** Custom status. The columns have been on `users` since Phase 0; nothing set them. */
  app.patch('/api/me/status', authed, async (req) => {
    const body = parseBody(updateStatusRequestSchema, req.body)
    const viewer = currentUser(req)

    await app.db
      .update(users)
      .set({
        statusText: body.statusText?.trim() || null,
        statusEmoji: body.statusEmoji?.trim() || null,
      })
      .where(eq(users.id, viewer.id))

    // A status is public to the workspace, so everyone's directory is stale now.
    app.bus.publish(presenceChanged(viewer.id, app.presence.stateOf(viewer.id)))

    return { statusText: body.statusText ?? null, statusEmoji: body.statusEmoji ?? null }
  })
}
