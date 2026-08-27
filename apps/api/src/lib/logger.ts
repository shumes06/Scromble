import type { FastifyServerOptions } from 'fastify'

/**
 * Redaction is not cosmetic: security invariant 4 says passwords are never logged.
 * Anything that could carry a credential gets scrubbed before it reaches a transport.
 */
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.password_hash',
  '*.token',
  '*.tokenHash',
]

export function loggerOptions(opts: {
  level: string
  pretty: boolean
}): FastifyServerOptions['logger'] {
  return {
    level: opts.level,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    transport: opts.pretty
      ? { target: 'pino-pretty', options: { translateTime: true } }
      : undefined,
    serializers: {
      req(req) {
        return {
          method: req.method,
          url: req.url,
          // The socket address is always cloudflared. See lib/client-ip.ts.
          clientIp: req.headers['cf-connecting-ip'] ?? req.ip,
        }
      },
    },
  }
}
