import type { FastifyInstance } from 'fastify'
import {
  changePasswordRequestSchema,
  claimInviteRequestSchema,
  consumeResetRequestSchema,
  type CreateInviteResponse,
  type IssuedResetResponse,
} from '@scromble/shared'
import { AppError } from '../../lib/errors.js'
import { parseBody } from '../../lib/validate.js'
import { currentUser, issueAuthCookies, requireAuth, requireRole } from '../../lib/session.js'
import { createSession } from '../auth/service.js'
import {
  changeOwnPassword,
  claimInvite,
  consumeReset,
  createInvite,
  deactivate,
  findOpenInvite,
  issueReset,
  listInvites,
  revokeInvite,
  type Actor,
} from './service.js'
import { inviteUrl, resetUrl } from './tokens.js'

const actorOf = (user: { id: string; role: Actor['role']; handle: string }): Actor => ({
  id: user.id,
  role: user.role,
  handle: user.handle,
})

export function accountsRoutes(app: FastifyInstance, opts: { baseUrl: string }): void {
  const adminOnly = { preHandler: [requireAuth, requireRole('admin')] }

  // --- Admin: invites --------------------------------------------------------

  app.post('/api/admin/invites', adminOnly, async (req): Promise<CreateInviteResponse> => {
    const invite = await createInvite(app.db, actorOf(currentUser(req)), req.clientIp)
    // The token is returned exactly once; only its hash was stored.
    return {
      id: invite.id,
      url: inviteUrl(opts.baseUrl, invite.token),
      expiresAt: invite.expiresAt.toISOString(),
    }
  })

  app.get('/api/admin/invites', adminOnly, async () => ({ invites: await listInvites(app.db) }))

  app.post<{ Params: { id: string } }>(
    '/api/admin/invites/:id/revoke',
    adminOnly,
    async (req, reply) => {
      await revokeInvite(app.db, actorOf(currentUser(req)), req.params.id, req.clientIp)
      return reply.status(204).send()
    },
  )

  // --- Admin: acting on a member --------------------------------------------

  app.post<{ Params: { handle: string } }>(
    '/api/admin/users/:handle/reset-password',
    adminOnly,
    async (req): Promise<IssuedResetResponse> => {
      // issueReset checks the TARGET's role: an admin is refused another admin and the
      // super-admin (security invariant 3).
      const issued = await issueReset(
        app.db,
        actorOf(currentUser(req)),
        req.params.handle,
        req.clientIp,
      )
      return {
        url: resetUrl(opts.baseUrl, issued.token),
        expiresAt: issued.expiresAt.toISOString(),
      }
    },
  )

  app.post<{ Params: { handle: string } }>(
    '/api/admin/users/:handle/deactivate',
    adminOnly,
    async (req, reply) => {
      await deactivate(app.db, actorOf(currentUser(req)), req.params.handle, req.clientIp)
      return reply.status(204).send()
    },
  )

  // --- Claiming an invite ----------------------------------------------------

  /**
   * 404 for unknown, expired, consumed or revoked alike. The client uses this to decide
   * whether to render the claim form at all: no valid token, no form (invariant 1).
   */
  app.get<{ Params: { token: string } }>('/api/invites/:token', async (req) => {
    const invite = await findOpenInvite(app.db, req.params.token)
    if (!invite) throw new AppError(404, 'not_found', 'This invite link is not valid')
    return { valid: true as const }
  })

  app.post<{ Params: { token: string } }>('/api/invites/:token/claim', async (req, reply) => {
    const body = parseBody(claimInviteRequestSchema, req.body)
    const user = await claimInvite(app.db, req.params.token, body, req.clientIp)

    const session = await createSession(app.db, user.id)
    issueAuthCookies(reply, session.token, session.csrfToken)
    return { user: session.user }
  })

  // --- Passwords -------------------------------------------------------------

  app.post('/api/password/change', { preHandler: requireAuth }, async (req, reply) => {
    const body = parseBody(changePasswordRequestSchema, req.body)
    const user = currentUser(req)
    if (!req.session) throw new AppError(401, 'unauthenticated', 'Sign in first')

    await changeOwnPassword(app.db, user, req.session.id, body, req.clientIp)
    return reply.status(204).send()
  })

  app.post<{ Params: { token: string } }>('/api/password/reset/:token', async (req, reply) => {
    const body = parseBody(consumeResetRequestSchema, req.body)
    const user = await consumeReset(app.db, req.params.token, body.newPassword, req.clientIp)

    // Consuming killed every session including any this browser held; mint a fresh one.
    const session = await createSession(app.db, user.id)
    issueAuthCookies(reply, session.token, session.csrfToken)
    return { user: session.user }
  })
}
