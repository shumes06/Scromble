import cookie from '@fastify/cookie'
import multipart from '@fastify/multipart'
import Fastify, { type FastifyInstance } from 'fastify'
import { createDb, type Db } from './db/client.js'
import { registerClientIp } from './lib/client-ip.js'
import { registerErrorHandler } from './lib/errors.js'
import { loggerOptions } from './lib/logger.js'
import { RateLimiter } from './lib/rate-limit.js'
import { BackgroundTasks } from './lib/background.js'
import { InProcessEventBus, type EventBus } from './lib/eventbus.js'
import { configureFileUrls } from './lib/file-urls.js'
import { LocalStorage, type Storage } from './lib/storage.js'
import { InMemoryPresenceStore, type PresenceStore } from './lib/presence.js'
import { createPushSender, type PushSender } from './lib/push.js'
import { accountsRoutes } from './modules/accounts/route.js'
import { adminRoutes } from './modules/admin/route.js'
import { authRoutes } from './modules/auth/route.js'
import { channelRoutes } from './modules/channels/route.js'
import { healthRoutes } from './modules/health/route.js'
import { dmRoutes } from './modules/dms/route.js'
import { messageRoutes } from './modules/messages/route.js'
import { notificationRoutes } from './modules/notifications/route.js'
import { presenceRoutes } from './modules/presence/route.js'
import { reactionRoutes } from './modules/reactions/route.js'
import { uploadRoutes } from './modules/uploads/route.js'
import { attachGateway, type Gateway } from './modules/realtime/gateway.js'
import { MAX_UPLOAD_BYTES } from '@scromble/shared'
import type { Env } from './lib/env.js'

/** Ten bad passwords from one client IP, then a fifteen-minute cool-off. */
const LOGIN_ATTEMPT_LIMIT = 10
const LOGIN_WINDOW_MS = 15 * 60 * 1000
const LIMITER_SWEEP_MS = 60 * 1000

declare module 'fastify' {
  interface FastifyInstance {
    db: Db
    loginLimiter: RateLimiter
    /** Services publish here; only the realtime gateway turns events into sockets. */
    bus: EventBus
    gateway: Gateway
    storage: Storage
    /** In memory on purpose: presence that outlived the process would be a lie. */
    presence: PresenceStore
    push: PushSender
    /** Work that outlives its request. Drained on shutdown and awaited by tests. */
    background: BackgroundTasks
  }
}

/**
 * Overrides for tests. Whether a notification *should* go out is decided by mute,
 * mentions and presence, none of which needs a real push service — so a recording sender
 * lets those rules be asserted precisely. Nothing in production passes this.
 */
export type AppOverrides = { push?: PushSender; presence?: PresenceStore }

export function buildApp(env: Env, overrides: AppOverrides = {}): FastifyInstance {
  const app = Fastify({
    logger: loggerOptions({ level: env.LOG_LEVEL, pretty: env.NODE_ENV === 'development' }),
    // nginx and cloudflared sit in front; without this every req.ip is a container address.
    trustProxy: true,
  })

  const { sql, db } = createDb(env.DATABASE_URL)
  const loginLimiter = new RateLimiter(LOGIN_ATTEMPT_LIMIT, LOGIN_WINDOW_MS)
  const sweep = setInterval(() => loginLimiter.sweep(), LIMITER_SWEEP_MS)
  sweep.unref()

  const bus = new InProcessEventBus((err) => app.log.error({ err }, 'event subscriber failed'))
  const storage = new LocalStorage(env.UPLOAD_DIR)
  const background = new BackgroundTasks((err) => app.log.warn({ err }, 'background task failed'))
  const presence = overrides.presence ?? new InMemoryPresenceStore()
  const push = overrides.push ?? createPushSender(env)

  // Process configuration, set once, like the logger: attachment URLs are signed
  // wherever a message is built and there is no request in scope at that point.
  configureFileUrls(env.APP_SECRET)

  app.decorate('db', db)
  app.decorate('loginLimiter', loginLimiter)
  app.decorate('bus', bus)
  app.decorate('storage', storage)
  app.decorate('background', background)
  app.decorate('presence', presence)
  app.decorate('push', push)
  app.decorateRequest('user', null)
  app.decorateRequest('session', null)

  const gateway = attachGateway(app, {
    db,
    bus,
    presence,
    allowedOrigin: new URL(env.APP_BASE_URL).origin,
  })
  app.decorate('gateway', gateway)

  // preClose, not onClose: it runs before the server stops accepting, and Fastify will
  // otherwise wait for the very long-poll requests this is what tears down.
  app.addHook('preClose', async () => {
    await gateway.close()
    // Let the outstanding unfurls and pushes finish rather than tearing the pool out
    // from under a query they are halfway through.
    await background.drain()
  })

  app.addHook('onClose', async () => {
    clearInterval(sweep)
    await sql.end()
  })

  app.register(cookie)
  // One file per request is all any route here wants; the per-route limit is the cap
  // that actually matters and it is set where the file is read.
  app.register(multipart, { limits: { files: 1, fileSize: MAX_UPLOAD_BYTES } })

  registerClientIp(app)
  registerErrorHandler(app)
  healthRoutes(app, { version: env.APP_VERSION })
  authRoutes(app)
  adminRoutes(app)
  accountsRoutes(app, { baseUrl: env.APP_BASE_URL })
  channelRoutes(app)
  messageRoutes(app)
  reactionRoutes(app)
  uploadRoutes(app)
  dmRoutes(app)
  presenceRoutes(app)
  notificationRoutes(app)

  return app
}

/**
 * The `pages.` origin from the roadmap's two-hostname ingress. Phase 7 serves member
 * HTML here; until then it 404s everything. It exists now so the tunnel, the DNS route
 * and the origin boundary are all real before anything depends on them.
 *
 * It never registers the cookie plugin or any auth route — nothing served from this
 * origin should be able to so much as name a session.
 */
export function buildPagesApp(env: Env): FastifyInstance {
  const app = Fastify({
    logger: loggerOptions({ level: env.LOG_LEVEL, pretty: env.NODE_ENV === 'development' }),
    trustProxy: true,
  })

  registerClientIp(app)
  registerErrorHandler(app)

  return app
}
