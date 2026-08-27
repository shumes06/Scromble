import { describe, expect, it } from 'vitest'
import { RateLimiter } from './rate-limit.js'

describe('RateLimiter', () => {
  it('allows exactly `limit` failures before tripping', () => {
    const limiter = new RateLimiter(10, 60_000)

    for (let i = 0; i < 10; i++) {
      expect(limiter.check('ip'), `attempt ${i + 1}`).toEqual({ allowed: true })
      limiter.record('ip')
    }

    const result = limiter.check('ip')
    expect(result.allowed).toBe(false)
  })

  it('reports how long to wait', () => {
    const limiter = new RateLimiter(1, 60_000)
    limiter.record('ip', 0)

    const result = limiter.check('ip', 10_000)
    expect(result).toEqual({ allowed: false, retryAfterSeconds: 50 })
  })

  it('keeps keys independent', () => {
    const limiter = new RateLimiter(1, 60_000)
    limiter.record('a')

    expect(limiter.check('a').allowed).toBe(false)
    expect(limiter.check('b').allowed).toBe(true)
  })

  it('forgets a key once the window passes', () => {
    const limiter = new RateLimiter(1, 60_000)
    limiter.record('ip', 0)

    expect(limiter.check('ip', 30_000).allowed).toBe(false)
    expect(limiter.check('ip', 60_001).allowed).toBe(true)
  })

  it('clears on success so a mistyped password is not held against you', () => {
    const limiter = new RateLimiter(1, 60_000)
    limiter.record('ip')
    limiter.clear('ip')

    expect(limiter.check('ip').allowed).toBe(true)
  })

  it('sweeps expired windows so the map stays bounded', () => {
    const limiter = new RateLimiter(5, 60_000)
    limiter.record('a', 0)
    limiter.record('b', 0)

    limiter.sweep(60_001)
    expect(limiter.size).toBe(0)
  })
})
