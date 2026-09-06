import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  MESSAGE_PAGE_MAX,
  MESSAGE_PAGE_SIZE,
  editMessageRequestSchema,
  sendMessageRequestSchema,
  type MessageChanges,
  type MessagePage,
  type MessageResponse,
  type ThreadResponse,
} from '@scromble/shared'
import { currentUser, requireAuth } from '../../lib/session.js'
import { parseBody } from '../../lib/validate.js'
import type { Viewer } from '../channels/policy.js'
import { notifyForMessage } from '../notifications/service.js'
import { unfurlMessageIfLinked } from '../unfurl/service.js'
import {
  deleteMessage,
  editMessage,
  listChanges,
  listMessages,
  listThread,
  sendMessage,
} from './service.js'

const viewerOf = (user: { id: string; role: Viewer['role'] }): Viewer => ({
  id: user.id,
  role: user.role,
})

const limitSchema = z.coerce.number().int().min(1).max(MESSAGE_PAGE_MAX).default(MESSAGE_PAGE_SIZE)
const cursorSchema = z.coerce.number().int().nonnegative()

const scrollbackQuerySchema = z.object({
  before: cursorSchema.positive().optional(),
  limit: limitSchema,
})

const changesQuerySchema = z.object({ since: cursorSchema, limit: limitSchema })

/**
 * Every socket event in this module has its twin here: `/messages` cold-loads a channel,
 * `/changes` catches a reconnecting client up. A page that never opens a socket is
 * slower, not broken.
 */
export function messageRoutes(app: FastifyInstance): void {
  const authed = { preHandler: requireAuth }
  type Ref = { Params: { ref: string } }
  type Id = { Params: { id: string } }

  app.get<Ref>('/api/channels/:ref/messages', authed, async (req): Promise<MessagePage> => {
    const query = parseBody(scrollbackQuerySchema, req.query)
    return listMessages(app.db, viewerOf(currentUser(req)), req.params.ref, query)
  })

  /** The REST twin of message.created / .updated / .deleted, all three at once. */
  app.get<Ref>('/api/channels/:ref/changes', authed, async (req): Promise<MessageChanges> => {
    const query = parseBody(changesQuerySchema, req.query)
    return listChanges(app.db, viewerOf(currentUser(req)), req.params.ref, query)
  })

  app.post<Ref>('/api/channels/:ref/messages', authed, async (req): Promise<MessageResponse> => {
    const body = parseBody(sendMessageRequestSchema, req.body)
    // Idempotent on clientMsgId, so a retry after a dropped socket is not a second
    // message — hence 200 rather than 201, since the send may well be the same one.
    const message = await sendMessage(app.db, app.bus, viewerOf(currentUser(req)), req.params.ref, body)

    // Neither of these is awaited: a preview arrives as an update, and a notification
    // reaches somebody else's phone. Both are tracked, so a shutdown lets them finish.
    if (message.body) {
      const body = message.body
      app.background.run(() => unfurlMessageIfLinked(app, message.id, body))
    }
    app.background.run(() =>
      notifyForMessage(
        { db: app.db, bus: app.bus, presence: app.presence, push: app.push, log: req.log },
        message,
      ),
    )

    // Sending is the end of typing, whatever the timer would have said.
    app.presence.clearTyping(message.channelId, message.authorId)

    return { message }
  })

  /** A thread. The REST twin of the events a client sees while it has one open. */
  app.get<Id>('/api/messages/:id/thread', authed, async (req): Promise<ThreadResponse> => {
    return listThread(app.db, viewerOf(currentUser(req)), req.params.id)
  })

  app.patch<Id>('/api/messages/:id', authed, async (req): Promise<MessageResponse> => {
    const body = parseBody(editMessageRequestSchema, req.body)
    const message = await editMessage(
      app.db,
      app.bus,
      viewerOf(currentUser(req)),
      req.params.id,
      body.body,
    )
    return { message }
  })

  app.delete<Id>('/api/messages/:id', authed, async (req): Promise<MessageResponse> => {
    const message = await deleteMessage(app.db, app.bus, viewerOf(currentUser(req)), req.params.id)
    return { message }
  })
}
