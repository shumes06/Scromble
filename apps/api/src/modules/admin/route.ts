import type { FastifyInstance } from 'fastify'
import { currentUser, requireAuth, requireRole } from '../../lib/session.js'

export function adminRoutes(app: FastifyInstance): void {
  /**
   * The only role-gated route Phase 1 has anything to gate. It exists so the middleware
   * is exercised end to end rather than only in unit tests; Phase 8 replaces it with the
   * real admin surface.
   */
  app.get('/api/admin/ping', { preHandler: [requireAuth, requireRole('admin')] }, async (req) => ({
    ok: true,
    role: currentUser(req).role,
  }))
}
