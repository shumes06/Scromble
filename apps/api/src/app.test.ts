import { describe, expect, it } from 'vitest'
import { buildApp, buildPagesApp } from './app.js'
import { AppError } from './lib/errors.js'
import { loadEnv } from './lib/env.js'

const env = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://scromble:scromble@localhost:5432/scromble_test',
})

describe('error handler', () => {
  it('renders an AppError with its status and code', async () => {
    const app = buildApp(env)
    app.get('/boom', async () => {
      throw new AppError(418, 'teapot', 'Short and stout')
    })

    const res = await app.inject({ method: 'GET', url: '/boom' })

    expect(res.statusCode).toBe(418)
    expect(res.json()).toEqual({ error: { code: 'teapot', message: 'Short and stout' } })
    await app.close()
  })

  it('does not leak internal error messages to the client', async () => {
    const app = buildApp(env)
    app.get('/boom', async () => {
      throw new Error('connection to postgres://user:hunter2@db failed')
    })

    const res = await app.inject({ method: 'GET', url: '/boom' })

    expect(res.statusCode).toBe(500)
    expect(res.body).not.toContain('hunter2')
    expect(res.json()).toEqual({
      error: { code: 'internal_error', message: 'Internal server error' },
    })
    await app.close()
  })

  it('returns a JSON 404 for unknown routes', async () => {
    const app = buildApp(env)

    const res = await app.inject({ method: 'GET', url: '/nope' })

    expect(res.statusCode).toBe(404)
    expect(res.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } })
    await app.close()
  })
})

describe('pages origin', () => {
  // Phase 7 puts untrusted member HTML here. Until then it must serve nothing at all —
  // in particular it must not accidentally inherit the app's routes.
  it('404s every path, including the app routes', async () => {
    const app = buildPagesApp(env)

    for (const url of ['/', '/health', '/@someone']) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode, url).toBe(404)
    }

    await app.close()
  })
})
