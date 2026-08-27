import type { FastifyInstance } from 'fastify'
import type { HealthResponse } from '@scromble/shared'

/**
 * Liveness probe for Compose and the tunnel. Intentionally does no database work:
 * see the note on healthResponseSchema in @scromble/shared.
 */
export function healthRoutes(app: FastifyInstance, opts: { version: string }): void {
  app.get('/health', async (): Promise<HealthResponse> => {
    return {
      status: 'ok',
      version: opts.version,
      uptimeSeconds: Number(process.uptime().toFixed(3)),
    }
  })
}
