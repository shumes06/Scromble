import type { FastifyInstance } from 'fastify'
import { loginRequestSchema, type LoginResponse, type MeResponse } from '@scromble/shared'
import { AppError } from '../../lib/errors.js'
import { parseBody } from '../../lib/validate.js'
import { clearAuthCookies, currentUser, issueAuthCookies, requireAuth } from '../../lib/session.js'
import { authenticate, createSession, revokeSession } from './service.js'
import { passwordResetNotice } from '../accounts/service.js'

export function authRoutes(app: FastifyInstance): void {
  app.post('/api/auth/login', async (req, reply): Promise<LoginResponse> => {
    const body = parseBody(loginRequestSchema, req.body)

    // Keyed on the real client, not the tunnel daemon (security invariant 8).
    const key = req.clientIp
    const limit = app.loginLimiter.check(key)
    if (!limit.allowed) {
      reply.header('Retry-After', String(limit.retryAfterSeconds))
      throw new AppError(429, 'too_many_attempts', 'Too many failed sign-ins. Try again later.')
    }

    const user = await authenticate(app.db, body)
    if (!user) {
      app.loginLimiter.record(key)
      req.log.warn({ handle: body.handle, clientIp: key }, 'failed sign-in')
      throw new AppError(401, 'invalid_credentials', 'Invalid handle or password')
    }

    app.loginLimiter.clear(key)
    const session = await createSession(app.db, user.id)
    issueAuthCookies(reply, session.token, session.csrfToken)
    req.log.info({ userId: user.id, clientIp: key }, 'signed in')

    return { user: session.user }
  })

  app.post('/api/auth/logout', { preHandler: requireAuth }, async (req, reply) => {
    if (req.session) await revokeSession(app.db, req.session.id)
    clearAuthCookies(reply)
    return reply.status(204).send()
  })

  app.get('/api/auth/me', { preHandler: requireAuth }, async (req): Promise<MeResponse> => {
    const user = currentUser(req)
    return { user, passwordResetNotice: await passwordResetNotice(app.db, user) }
  })
}
