import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { loginResponseSchema } from '@scromble/shared'
import { buildApp } from '../../app.js'
import { testEnv } from '../../testing.js'
import { SESSION_COOKIE } from '../../lib/session.js'
import { CSRF_HEADER } from '../../lib/csrf.js'
import { createUserFixture } from './fixtures.js'

let app: FastifyInstance

/**
 * Every request carries its own CF-Connecting-IP so the login limiter, which is keyed on
 * that header, cannot leak between tests. That the isolation works at all is itself
 * evidence for security invariant 8.
 */
const freshIp = () =>
  `203.0.113.${Math.floor(Math.random() * 250) + 1}.${randomBytes(2).toString('hex')}`

const login = (handle: string, password: string, ip = freshIp()) =>
  app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'cf-connecting-ip': ip },
    payload: { handle, password },
  })

function cookieValue(res: { cookies: Array<{ name: string; value: string }> }, name: string) {
  return res.cookies.find((c) => c.name === name)?.value
}

beforeAll(async () => {
  app = buildApp(testEnv())
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('POST /api/auth/login', () => {
  it('signs in a fixture user and returns the shared payload shape', async () => {
    const { user, password } = await createUserFixture(app.db, { displayName: 'Ada' })

    const res = await login(user.handle, password)

    expect(res.statusCode).toBe(200)
    const parsed = loginResponseSchema.parse(res.json())
    expect(parsed.user.handle).toBe(user.handle)
    expect(parsed.user.displayName).toBe('Ada')
    expect(parsed.user.role).toBe('member')
  })

  it('never returns the password hash', async () => {
    const { user, password } = await createUserFixture(app.db)

    const res = await login(user.handle, password)

    expect(res.body).not.toContain('$argon2')
    expect(res.body).not.toContain(password)
  })

  it('rejects a wrong password with the same message as an unknown handle', async () => {
    const { user, password } = await createUserFixture(app.db)

    const wrongPassword = await login(user.handle, `${password}x`)
    const unknownHandle = await login(`nobody${randomBytes(6).toString('hex')}`, 'whatever')

    expect(wrongPassword.statusCode).toBe(401)
    expect(unknownHandle.statusCode).toBe(401)
    expect(wrongPassword.json()).toEqual(unknownHandle.json())
  })

  it('refuses a deactivated member even with the right password', async () => {
    const { user, password } = await createUserFixture(app.db, { deactivated: true })

    const res = await login(user.handle, password)

    expect(res.statusCode).toBe(401)
  })

  // The roadmap: the super-admin exists so CLI actions are attributable, and must not
  // be able to hold a web session at all.
  it('refuses the super-admin over the web', async () => {
    const { user, password } = await createUserFixture(app.db, { role: 'super_admin' })

    const res = await login(user.handle, password)

    expect(res.statusCode).toBe(401)
  })
})

describe('session cookies', () => {
  it('is HttpOnly, Secure, SameSite=Lax and host-only', async () => {
    const { user, password } = await createUserFixture(app.db)

    const res = await login(user.handle, password)
    const session = res.cookies.find((c) => c.name === SESSION_COOKIE)

    expect(session).toBeDefined()
    expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' })
  })

  /**
   * Security invariant 6, and the load-bearing half of it. A `Domain` attribute would
   * widen the cookie to the apex and therefore to `pages.example.com`, where Phase 7
   * serves member-authored HTML. Omitting Domain keeps the cookie host-only.
   */
  it('sets no Domain attribute, so it never reaches the apex or the pages host', async () => {
    const { user, password } = await createUserFixture(app.db)

    const res = await login(user.handle, password)

    const setCookies = res.headers['set-cookie']
    const headers = Array.isArray(setCookies) ? setCookies : [setCookies]
    for (const header of headers) {
      expect(String(header).toLowerCase()).not.toContain('domain=')
    }
    for (const cookie of res.cookies) {
      expect(cookie).not.toHaveProperty('domain')
    }
  })

  it('issues a readable CSRF cookie alongside the HttpOnly session cookie', async () => {
    const { user, password } = await createUserFixture(app.db)

    const res = await login(user.handle, password)
    const csrf = res.cookies.find((c) => c.name === 'scromble_csrf')

    // No HttpOnly: the client has to read this one to echo it back in the header.
    expect(csrf).toMatchObject({ secure: true, sameSite: 'Lax' })
    expect(csrf).not.toHaveProperty('httpOnly')
    expect(csrf?.value.length).toBeGreaterThan(20)
  })
})

describe('the session lifecycle', () => {
  it('logs in, reaches /api/auth/me, and logs out', async () => {
    const { user, password } = await createUserFixture(app.db)
    const loggedIn = await login(user.handle, password)
    const token = cookieValue(loggedIn, SESSION_COOKIE)!
    const csrf = cookieValue(loggedIn, 'scromble_csrf')!

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [SESSION_COOKIE]: token },
    })
    expect(me.statusCode).toBe(200)
    expect(me.json().user.handle).toBe(user.handle)

    const out = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { [SESSION_COOKIE]: token },
      headers: { [CSRF_HEADER]: csrf },
    })
    expect(out.statusCode).toBe(204)

    const after = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [SESSION_COOKIE]: token },
    })
    expect(after.statusCode).toBe(401)
  })

  it('rejects a request with no session cookie', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me' })
    expect(res.statusCode).toBe(401)
  })

  it('rejects a forged session token', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [SESSION_COOKIE]: randomBytes(32).toString('base64url') },
    })
    expect(res.statusCode).toBe(401)
  })
})

describe('CSRF', () => {
  it('refuses an authenticated POST without the header', async () => {
    const { user, password } = await createUserFixture(app.db)
    const token = cookieValue(await login(user.handle, password), SESSION_COOKIE)!

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { [SESSION_COOKIE]: token },
    })

    expect(res.statusCode).toBe(403)
    expect(res.json().error.code).toBe('csrf_failed')
  })

  it('refuses an authenticated POST with someone else’s token', async () => {
    const a = await createUserFixture(app.db)
    const b = await createUserFixture(app.db)
    const sessionA = await login(a.user.handle, a.password)
    const sessionB = await login(b.user.handle, b.password)

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { [SESSION_COOKIE]: cookieValue(sessionA, SESSION_COOKIE)! },
      headers: { [CSRF_HEADER]: cookieValue(sessionB, 'scromble_csrf')! },
    })

    expect(res.statusCode).toBe(403)
  })
})

describe('role gating', () => {
  it('lets an admin through /api/admin/ping', async () => {
    const { user, password } = await createUserFixture(app.db, { role: 'admin' })
    const token = cookieValue(await login(user.handle, password), SESSION_COOKIE)!

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/ping',
      cookies: { [SESSION_COOKIE]: token },
    })

    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ ok: true, role: 'admin' })
  })

  it('refuses a member with 403, not 401', async () => {
    const { user, password } = await createUserFixture(app.db)
    const token = cookieValue(await login(user.handle, password), SESSION_COOKIE)!

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/ping',
      cookies: { [SESSION_COOKIE]: token },
    })

    expect(res.statusCode).toBe(403)
  })

  it('refuses an anonymous caller with 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/ping' })
    expect(res.statusCode).toBe(401)
  })
})

describe('login rate limiting', () => {
  it('trips after ten bad passwords from one client IP', async () => {
    const { user, password } = await createUserFixture(app.db)
    const ip = freshIp()

    for (let attempt = 1; attempt <= 10; attempt++) {
      const res = await login(user.handle, 'wrong', ip)
      expect(res.statusCode, `attempt ${attempt}`).toBe(401)
    }

    const tripped = await login(user.handle, 'wrong', ip)
    expect(tripped.statusCode).toBe(429)
    expect(tripped.headers['retry-after']).toBeDefined()

    // Locked out even with the correct password — otherwise the limiter is decoration.
    const correct = await login(user.handle, password, ip)
    expect(correct.statusCode).toBe(429)
  })

  /**
   * Security invariant 8: keyed on CF-Connecting-IP, not the socket address. Every
   * request here shares one socket peer, so if the limiter read req.ip the second
   * client would already be locked out.
   */
  it('keys on CF-Connecting-IP, so one attacker does not lock everyone out', async () => {
    const attacker = freshIp()
    const bystander = freshIp()
    const victim = await createUserFixture(app.db)
    const other = await createUserFixture(app.db)

    for (let i = 0; i < 11; i++) await login(victim.user.handle, 'wrong', attacker)
    expect((await login(victim.user.handle, victim.password, attacker)).statusCode).toBe(429)

    const unaffected = await login(other.user.handle, other.password, bystander)
    expect(unaffected.statusCode).toBe(200)
  })

  it('forgets the failures once you sign in successfully', async () => {
    const { user, password } = await createUserFixture(app.db)
    const ip = freshIp()

    for (let i = 0; i < 9; i++) await login(user.handle, 'wrong', ip)
    expect((await login(user.handle, password, ip)).statusCode).toBe(200)

    for (let i = 0; i < 9; i++) await login(user.handle, 'wrong', ip)
    expect((await login(user.handle, password, ip)).statusCode).toBe(200)
  })
})
