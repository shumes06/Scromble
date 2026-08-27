import Fastify, { type FastifyInstance } from 'fastify'
import { registerClientIp } from './lib/client-ip.js'
import { registerErrorHandler } from './lib/errors.js'
import { loggerOptions } from './lib/logger.js'
import { healthRoutes } from './modules/health/route.js'
import type { Env } from './lib/env.js'

export function buildApp(env: Env): FastifyInstance {
  const app = Fastify({
    logger: loggerOptions({ level: env.LOG_LEVEL, pretty: env.NODE_ENV === 'development' }),
    // nginx and cloudflared sit in front; without this every req.ip is a container address.
    trustProxy: true,
  })

  registerClientIp(app)
  registerErrorHandler(app)
  healthRoutes(app, { version: env.APP_VERSION })

  return app
}

/**
 * The `pages.` origin from the roadmap's two-hostname ingress. Phase 7 serves member
 * HTML here; until then it 404s everything. It exists now so the tunnel, the DNS route
 * and the origin boundary are all real before anything depends on them.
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
