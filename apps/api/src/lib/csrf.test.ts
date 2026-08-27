import { describe, expect, it } from 'vitest'
import type { FastifyRequest } from 'fastify'
import { CSRF_HEADER, assertCsrf, generateCsrfToken } from './csrf.js'

const req = (method: string, header?: string) =>
  ({ method, headers: header ? { [CSRF_HEADER]: header } : {} }) as unknown as FastifyRequest

describe('assertCsrf', () => {
  it('ignores safe methods', () => {
    expect(() => assertCsrf(req('GET'), 'expected')).not.toThrow()
    expect(() => assertCsrf(req('HEAD'), 'expected')).not.toThrow()
  })

  it('requires a matching token on unsafe methods', () => {
    expect(() => assertCsrf(req('POST', 'expected'), 'expected')).not.toThrow()
    expect(() => assertCsrf(req('POST', 'wrong'), 'expected')).toThrow(/CSRF/)
    expect(() => assertCsrf(req('POST'), 'expected')).toThrow(/CSRF/)
    expect(() => assertCsrf(req('DELETE', 'wrong-length'), 'expected')).toThrow(/CSRF/)
  })

  it('generates tokens with real entropy', () => {
    const tokens = new Set(Array.from({ length: 50 }, generateCsrfToken))
    expect(tokens.size).toBe(50)
    expect(generateCsrfToken().length).toBeGreaterThanOrEqual(43)
  })
})
