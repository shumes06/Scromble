import { describe, expect, it } from 'vitest'
import { healthResponseSchema } from '@scromble/shared'
import { buildApp } from '../../app.js'
import { loadEnv } from '../../lib/env.js'

const env = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  APP_VERSION: '1.2.3',
  DATABASE_URL: 'postgres://scromble:scromble@localhost:5432/scromble_test',
})

describe('GET /health', () => {
  it('returns a payload matching the shared schema', async () => {
    const app = buildApp(env)

    const res = await app.inject({ method: 'GET', url: '/health' })

    expect(res.statusCode).toBe(200)
    const parsed = healthResponseSchema.parse(res.json())
    expect(parsed.version).toBe('1.2.3')
    await app.close()
  })
})
