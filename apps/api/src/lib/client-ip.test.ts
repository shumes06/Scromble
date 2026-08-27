import { describe, expect, it } from 'vitest'
import { buildApp } from '../app.js'
import { loadEnv } from './env.js'

const env = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://scromble:scromble@localhost:5432/scromble_test',
})

describe('client ip', () => {
  it('prefers CF-Connecting-IP over the socket address', async () => {
    const app = buildApp(env)
    app.get('/whoami', async (req) => ({ ip: req.clientIp }))

    const res = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { 'cf-connecting-ip': '203.0.113.7' },
    })

    expect(res.json()).toEqual({ ip: '203.0.113.7' })
    await app.close()
  })

  // If this ever passes with the socket address, rate limiting and the audit log are
  // recording cloudflared instead of a person. Invariant 8.
  it('does not fall back to the socket address when the header is present', async () => {
    const app = buildApp(env)
    app.get('/whoami', async (req) => ({ ip: req.clientIp, socket: req.ip }))

    const res = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { 'cf-connecting-ip': '198.51.100.42' },
    })

    const bodyJson = res.json()
    expect(bodyJson.ip).toBe('198.51.100.42')
    expect(bodyJson.ip).not.toBe(bodyJson.socket)
    await app.close()
  })

  it('falls back to the socket address when the header is absent', async () => {
    const app = buildApp(env)
    app.get('/whoami', async (req) => ({ ip: req.clientIp }))

    const res = await app.inject({ method: 'GET', url: '/whoami' })

    expect(res.json().ip).toBeTruthy()
    await app.close()
  })
})
