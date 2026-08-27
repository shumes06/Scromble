import type { FastifyInstance, FastifyRequest } from 'fastify'

/**
 * Security invariant 8. Every request arrives through cloudflared, so the socket peer
 * address is the tunnel daemon and is useless for rate limiting or audit logs.
 * Cloudflare puts the real client in CF-Connecting-IP.
 *
 * Trusting a client-supplied header is only safe because nothing binds a public port:
 * the API is reachable only from inside the Compose network. If that ever stops being
 * true, this header must be stripped at the edge before it is believed.
 */
export const CLIENT_IP_HEADER = 'cf-connecting-ip'

export function clientIpOf(req: FastifyRequest): string {
  const header = req.headers[CLIENT_IP_HEADER]
  const value = Array.isArray(header) ? header[0] : header
  const trimmed = value?.trim()
  if (trimmed) return trimmed
  return req.ip
}

declare module 'fastify' {
  interface FastifyRequest {
    clientIp: string
  }
}

export function registerClientIp(app: FastifyInstance): void {
  app.decorateRequest('clientIp', '')
  app.addHook('onRequest', async (req) => {
    req.clientIp = clientIpOf(req)
  })
}
