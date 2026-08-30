import cookie from '@fastify/cookie'
import Fastify, { type FastifyInstance } from 'fastify'
import { createDb, type Db } from './db/client.js'
import { registerClientIp } from './lib/client-ip.js'
import { registerErrorHandler } from './lib/errors.js'
import { loggerOptions } from './lib/logger.js'
import { RateLimiter } from './lib/rate-limit.js'
import { accountsRoutes } from './modules/accounts/route.js'
import { adminRoutes } from './modules/admin/route.js'
import { authRoutes } from './modules/auth/route.js'
import { healthRoutes } from './modules/health/route.js'
import type { Env } from './lib/env.js'

/** Ten bad passwords from one client IP, then a fifteen-minute cool-off. */
const LOGIN_ATTEMPT_LIMIT = 10
const LOGIN_WINDOW_MS = 15 * 60 * 1000
const LIMITER_SWEEP_MS = 60 * 1000

declare module 'fastify' {
  interface FastifyInstance {
    db: Db
    loginLimiter: RateLimiter
  }
}

export function buildApp(env: Env): FastifyInstance {
  const app = Fastify({
    logger: loggerOptions({ level: env.LOG_LEVEL, pretty: env.NODE_ENV === 'development' }),
    // nginx and cloudflared sit in front; without this every req.ip is a container address.
    trustProxy: true,
  })

  const { sql, db } = createDb(env.DATABASE_URL)
  const loginLimiter = new RateLimiter(LOGIN_ATTEMPT_LIMIT, LOGIN_WINDOW_MS)
  const sweep = setInterval(() => loginLimiter.sweep(), LIMITER_SWEEP_MS)
  sweep.unref()

  app.decorate('db', db)
  app.decorate('loginLimiter', loginLimiter)
  app.decorateRequest('user', null)
  app.decorateRequest('session', null)
  app.addHook('onClose', async () => {
    clearInterval(sweep)
    await sql.end()
  })

  app.register(cookie)

  registerClientIp(app)
  registerErrorHandler(app)
  healthRoutes(app, { version: env.APP_VERSION })
  authRoutes(app)
  adminRoutes(app)
  accountsRoutes(app, { baseUrl: env.APP_BASE_URL })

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
