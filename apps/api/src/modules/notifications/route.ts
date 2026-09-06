import type { FastifyInstance } from 'fastify'
import { pushSubscriptionSchema } from '@scromble/shared'
import { z } from 'zod'
import { currentUser, requireAuth } from '../../lib/session.js'
import { parseBody } from '../../lib/validate.js'
import { deleteSubscription, saveSubscription } from './service.js'

export function notificationRoutes(app: FastifyInstance): void {
  const authed = { preHandler: requireAuth }

  /**
   * Null when the deployment has no VAPID keys. The client reads this and simply does not
   * offer notifications, rather than asking for permission it cannot honour.
   */
  app.get('/api/push/config', authed, async () => ({ publicKey: app.push.publicKey }))

  app.post('/api/push/subscribe', authed, async (req, reply) => {
    const body = parseBody(pushSubscriptionSchema, req.body)
    await saveSubscription(app.db, currentUser(req).id, body)
    return reply.status(204).send()
  })

  app.post('/api/push/unsubscribe', authed, async (req, reply) => {
    const body = parseBody(z.object({ endpoint: z.string().max(2000) }), req.body)
    await deleteSubscription(app.db, currentUser(req).id, body.endpoint)
    return reply.status(204).send()
  })
}
