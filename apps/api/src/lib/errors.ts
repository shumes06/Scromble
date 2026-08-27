import type { FastifyError, FastifyInstance } from 'fastify'

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export const notFound = (message = 'Not found') => new AppError(404, 'not_found', message)

type ErrorBody = { error: { code: string; message: string } }

const body = (code: string, message: string): ErrorBody => ({ error: { code, message } })

export function registerErrorHandler(app: FastifyInstance): void {
  app.setNotFoundHandler((req, reply) => {
    reply.status(404).send(body('not_found', 'Not found'))
  })

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      req.log.info({ err, code: err.code }, 'request rejected')
      return reply.status(err.statusCode).send(body(err.code, err.message))
    }

    // Fastify's own errors (schema validation, bad JSON) already carry a status.
    const fastifyError = err as FastifyError
    const status = fastifyError.statusCode ?? 500
    if (status < 500) {
      req.log.info({ err }, 'request rejected')
      return reply
        .status(status)
        .send(body(fastifyError.code ?? 'bad_request', fastifyError.message))
    }

    // Internal failures are logged in full and described to the client in the vaguest
    // terms that are still true — messages can carry query fragments and identifiers.
    req.log.error({ err }, 'request failed')
    return reply.status(500).send(body('internal_error', 'Internal server error'))
  })
}
