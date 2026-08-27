import { describe, expect, it } from 'vitest'
import { healthResponseSchema } from './health.js'

describe('healthResponseSchema', () => {
  it('accepts a well-formed health payload', () => {
    const parsed = healthResponseSchema.parse({
      status: 'ok',
      version: '0.0.0',
      uptimeSeconds: 1.5,
    })
    expect(parsed.status).toBe('ok')
  })

  it('rejects a payload missing the version', () => {
    expect(() => healthResponseSchema.parse({ status: 'ok', uptimeSeconds: 0 })).toThrow()
  })
})
