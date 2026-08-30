import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { and, desc, eq } from 'drizzle-orm'
import { buildApp } from '../../app.js'
import { testEnv } from '../../testing.js'
import { auditLog, users } from '../../db/schema.js'
import { SESSION_COOKIE } from '../../lib/session.js'
import { CSRF_HEADER } from '../../lib/csrf.js'
import { createUserFixture } from '../auth/fixtures.js'

let app: FastifyInstance

const freshIp = () =>
  `10.10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`
const strongPassword = () => `pw-${randomBytes(10).toString('hex')}`

type Session = { cookie: string; csrf: string }

async function signIn(handle: string, password: string): Promise<Session> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'cf-connecting-ip': freshIp() },
    payload: { handle, password },
  })
  if (res.statusCode !== 200) throw new Error(`sign-in failed: ${res.statusCode} ${res.body}`)
  return {
    cookie: res.cookies.find((c) => c.name === SESSION_COOKIE)!.value,
    csrf: res.cookies.find((c) => c.name === 'scromble_csrf')!.value,
  }
}

const as = (session: Session) => ({
  cookies: { [SESSION_COOKIE]: session.cookie },
  headers: { [CSRF_HEADER]: session.csrf, 'cf-connecting-ip': freshIp() },
})

async function anAdmin() {
  const fixture = await createUserFixture(app.db, { role: 'admin', password: strongPassword() })
  return { ...fixture, session: await signIn(fixture.user.handle, fixture.password) }
}

const tokenFromUrl = (url: string) => url.split('/').pop()!

const latestAudit = (action: string, targetId: string) =>
  app.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.action, action), eq(auditLog.targetId, targetId)))
    .orderBy(desc(auditLog.createdAt))
    .limit(1)
    .then((rows) => rows[0])

beforeAll(async () => {
  app = buildApp(testEnv({ APP_BASE_URL: 'https://chat.example.com' }))
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

describe('there is no way in from outside', () => {
  // Security invariant 1. Not a form, not an error page — a 404.
  it('404s /signup', async () => {
    const res = await app.inject({ method: 'GET', url: '/signup' })
    expect(res.statusCode).toBe(404)
  })

  it('has no forgot-password route and no email anywhere', async () => {
    for (const url of ['/api/auth/forgot-password', '/api/password/forgot', '/forgot-password']) {
      expect((await app.inject({ method: 'POST', url })).statusCode, url).toBe(404)
    }
  })

  it('404s an unknown, malformed or empty invite token alike', async () => {
    for (const token of [randomBytes(32).toString('base64url'), 'nonsense', '%20']) {
      const res = await app.inject({ method: 'GET', url: `/api/invites/${token}` })
      expect(res.statusCode, token).toBe(404)
    }
  })
})

describe('an admin invites a member', () => {
  it('issues a claim link that a new member can use exactly once', async () => {
    const admin = await anAdmin()

    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      ...as(admin.session),
    })
    expect(created.statusCode).toBe(200)
    const { url } = created.json()
    expect(url.startsWith('https://chat.example.com/invite/')).toBe(true)

    const token = tokenFromUrl(url)
    expect((await app.inject({ method: 'GET', url: `/api/invites/${token}` })).statusCode).toBe(200)

    const handle = `m${randomBytes(6).toString('hex')}`
    const claimed = await app.inject({
      method: 'POST',
      url: `/api/invites/${token}/claim`,
      payload: { handle, displayName: 'New Member', password: strongPassword() },
    })
    expect(claimed.statusCode).toBe(200)
    expect(claimed.json().user).toMatchObject({ handle, displayName: 'New Member', role: 'member' })
    // Claiming signs you in, so nobody has to type the password they just chose.
    expect(claimed.cookies.some((c) => c.name === SESSION_COOKIE)).toBe(true)

    // Reused: rejected.
    const reused = await app.inject({
      method: 'POST',
      url: `/api/invites/${token}/claim`,
      payload: {
        handle: `m${randomBytes(6).toString('hex')}`,
        displayName: 'X',
        password: strongPassword(),
      },
    })
    expect(reused.statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/api/invites/${token}` })).statusCode).toBe(404)
  })

  it('rejects an expired invite', async () => {
    const admin = await anAdmin()
    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      ...as(admin.session),
    })
    const token = tokenFromUrl(created.json().url)

    const { invites } = await import('../../db/schema.js')
    await app.db
      .update(invites)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(invites.id, created.json().id))

    expect((await app.inject({ method: 'GET', url: `/api/invites/${token}` })).statusCode).toBe(404)
  })

  it('rejects a revoked invite', async () => {
    const admin = await anAdmin()
    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      ...as(admin.session),
    })
    const token = tokenFromUrl(created.json().url)

    const revoked = await app.inject({
      method: 'POST',
      url: `/api/admin/invites/${created.json().id}/revoke`,
      ...as(admin.session),
    })
    expect(revoked.statusCode).toBe(204)
    expect((await app.inject({ method: 'GET', url: `/api/invites/${token}` })).statusCode).toBe(404)
  })

  /**
   * Security invariant 2. The endpoint takes no role at all, and an admin who tries to
   * smuggle one in still gets a member. This is what keeps the invite tree rooted in
   * physical access to the machine.
   */
  it('grants member even when the admin asks for something else', async () => {
    const admin = await anAdmin()
    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      ...as(admin.session),
      payload: { role: 'admin', roleGranted: 'admin' },
    })
    const token = tokenFromUrl(created.json().url)

    const handle = `m${randomBytes(6).toString('hex')}`
    const claimed = await app.inject({
      method: 'POST',
      url: `/api/invites/${token}/claim`,
      payload: { handle, displayName: 'Sneaky', password: strongPassword() },
    })

    expect(claimed.json().user.role).toBe('member')
  })

  it('refuses a member trying to create an invite', async () => {
    const member = await createUserFixture(app.db, { password: strongPassword() })
    const session = await signIn(member.user.handle, member.password)

    const res = await app.inject({ method: 'POST', url: '/api/admin/invites', ...as(session) })

    expect(res.statusCode).toBe(403)
  })

  it('writes an audit row naming the admin who created the invite', async () => {
    const admin = await anAdmin()
    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      ...as(admin.session),
    })

    const [row] = await app.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'invite.created'), eq(auditLog.actorId, admin.user.id)))
      .limit(1)

    expect(row).toBeDefined()
    expect(row!.metadata).toMatchObject({ inviteId: created.json().id })
  })
})

describe('a member changes their own password', () => {
  it('requires the current password, and rejects the change without it', async () => {
    const member = await createUserFixture(app.db, { password: strongPassword() })
    const session = await signIn(member.user.handle, member.password)
    const newPassword = strongPassword()

    const wrong = await app.inject({
      method: 'POST',
      url: '/api/password/change',
      ...as(session),
      payload: { currentPassword: 'not-the-current-one', newPassword },
    })
    expect(wrong.statusCode).toBe(403)

    const missing = await app.inject({
      method: 'POST',
      url: '/api/password/change',
      ...as(session),
      payload: { newPassword },
    })
    expect(missing.statusCode).toBe(400)

    const ok = await app.inject({
      method: 'POST',
      url: '/api/password/change',
      ...as(session),
      payload: { currentPassword: member.password, newPassword },
    })
    expect(ok.statusCode).toBe(204)

    expect((await signIn(member.user.handle, newPassword)).cookie).toBeTruthy()
  })

  it('keeps the current session and kills every other one', async () => {
    const member = await createUserFixture(app.db, { password: strongPassword() })
    const laptop = await signIn(member.user.handle, member.password)
    const phone = await signIn(member.user.handle, member.password)

    await app.inject({
      method: 'POST',
      url: '/api/password/change',
      ...as(laptop),
      payload: { currentPassword: member.password, newPassword: strongPassword() },
    })

    const stillHere = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [SESSION_COOKIE]: laptop.cookie },
    })
    const kicked = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [SESSION_COOKIE]: phone.cookie },
    })

    expect(stillHere.statusCode).toBe(200)
    expect(kicked.statusCode).toBe(401)
  })
})

describe('an admin resets a member’s password', () => {
  it('logs them out everywhere, forces a new password, and names the admin in the log', async () => {
    const admin = await anAdmin()
    const member = await createUserFixture(app.db, { password: strongPassword() })
    const before = await signIn(member.user.handle, member.password)

    const issued = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${member.user.handle}/reset-password`,
      ...as(admin.session),
    })
    expect(issued.statusCode).toBe(200)
    expect(issued.json().url).toContain('/set-password/')

    // Logged out everywhere.
    const oldSession = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [SESSION_COOKIE]: before.cookie },
    })
    expect(oldSession.statusCode).toBe(401)

    // Even with the old password, which they may well still remember, they are held at
    // the change-password screen and can do nothing else.
    const backIn = await signIn(member.user.handle, member.password)
    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [SESSION_COOKIE]: backIn.cookie },
    })
    expect(me.json().user.mustChangePassword).toBe(true)
    expect(me.json().passwordResetNotice).toMatchObject({ byHandle: admin.user.handle })

    const blocked = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      ...as(backIn),
    })
    expect(blocked.statusCode).toBe(403)
    expect(blocked.json().error.code).toBe('password_change_required')

    // Audit row names issuer and target.
    const row = await latestAudit('password.reset_issued', member.user.id)
    expect(row).toBeDefined()
    expect(row!.actorId).toBe(admin.user.id)
    expect(row!.actorRole).toBe('admin')
    expect(row!.targetHandle).toBe(member.user.handle)
  })

  it('consumes the link once, sets the password and clears the flag', async () => {
    const admin = await anAdmin()
    const member = await createUserFixture(app.db, { password: strongPassword() })

    const issued = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${member.user.handle}/reset-password`,
      ...as(admin.session),
    })
    const token = tokenFromUrl(issued.json().url)
    const newPassword = strongPassword()

    const consumed = await app.inject({
      method: 'POST',
      url: `/api/password/reset/${token}`,
      payload: { newPassword },
    })
    expect(consumed.statusCode).toBe(200)
    expect(consumed.json().user.mustChangePassword).toBe(false)

    // Single use.
    const again = await app.inject({
      method: 'POST',
      url: `/api/password/reset/${token}`,
      payload: { newPassword: strongPassword() },
    })
    expect(again.statusCode).toBe(404)

    const session = await signIn(member.user.handle, newPassword)
    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [SESSION_COOKIE]: session.cookie },
    })
    expect(me.json().user.mustChangePassword).toBe(false)
    expect(me.json().passwordResetNotice).toBeNull()
  })

  it('rejects an expired reset link', async () => {
    const admin = await anAdmin()
    const member = await createUserFixture(app.db, { password: strongPassword() })
    const issued = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${member.user.handle}/reset-password`,
      ...as(admin.session),
    })
    const token = tokenFromUrl(issued.json().url)

    const { resetTokens } = await import('../../db/schema.js')
    await app.db
      .update(resetTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(resetTokens.userId, member.user.id))

    const res = await app.inject({
      method: 'POST',
      url: `/api/password/reset/${token}`,
      payload: { newPassword: strongPassword() },
    })
    expect(res.statusCode).toBe(404)
  })

  /**
   * Security invariant 3, and the boundary the whole tier system rests on: an admin can
   * restore a member's access but cannot manufacture or take over a peer.
   */
  it('refuses an admin targeting another admin', async () => {
    const admin = await anAdmin()
    const otherAdmin = await createUserFixture(app.db, { role: 'admin' })

    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${otherAdmin.user.handle}/reset-password`,
      ...as(admin.session),
    })

    expect(res.statusCode).toBe(403)
    expect(await latestAudit('password.reset_issued', otherAdmin.user.id)).toBeUndefined()
  })

  it('refuses an admin targeting the super-admin', async () => {
    const admin = await anAdmin()
    const superAdmin = await createUserFixture(app.db, { role: 'super_admin' })

    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${superAdmin.user.handle}/reset-password`,
      ...as(admin.session),
    })

    expect(res.statusCode).toBe(403)
  })

  it('refuses an admin targeting themselves', async () => {
    const admin = await anAdmin()

    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${admin.user.handle}/reset-password`,
      ...as(admin.session),
    })

    expect(res.statusCode).toBe(403)
  })
})

describe('deactivation', () => {
  it('blocks login and revokes sessions, but keeps the account and its name', async () => {
    const admin = await anAdmin()
    const member = await createUserFixture(app.db, {
      password: strongPassword(),
      displayName: 'Still Named',
    })
    const session = await signIn(member.user.handle, member.password)

    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${member.user.handle}/deactivate`,
      ...as(admin.session),
    })
    expect(res.statusCode).toBe(204)

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/auth/me',
          cookies: { [SESSION_COOKIE]: session.cookie },
        })
      ).statusCode,
    ).toBe(401)

    const loginAttempt = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'cf-connecting-ip': freshIp() },
      payload: { handle: member.user.handle, password: member.password },
    })
    expect(loginAttempt.statusCode).toBe(401)

    // Never deleted: the row and the display name survive, so past messages will still
    // render with their name once Phase 3 has messages.
    const [row] = await app.db.select().from(users).where(eq(users.id, member.user.id)).limit(1)
    expect(row).toBeDefined()
    expect(row!.displayName).toBe('Still Named')
    expect(row!.deactivatedAt).not.toBeNull()
  })

  it('refuses an admin deactivating another admin', async () => {
    const admin = await anAdmin()
    const otherAdmin = await createUserFixture(app.db, { role: 'admin' })

    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${otherAdmin.user.handle}/deactivate`,
      ...as(admin.session),
    })

    expect(res.statusCode).toBe(403)
  })
})

describe('an outstanding reset link is not a standing key', () => {
  /**
   * The roadmap is blunt that whoever issues a reset link can also use it. That window
   * has to close the moment the target re-establishes their own password, or an admin
   * keeps an hour-long key to an account whose owner thinks they have taken it back.
   */
  it('dies when the target changes their own password instead of following it', async () => {
    const admin = await anAdmin()
    const member = await createUserFixture(app.db, { password: strongPassword() })

    const issued = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${member.user.handle}/reset-password`,
      ...as(admin.session),
    })
    const token = tokenFromUrl(issued.json().url)

    // The member signs in with the password they still remember and changes it.
    const session = await signIn(member.user.handle, member.password)
    const chosen = strongPassword()
    const changed = await app.inject({
      method: 'POST',
      url: '/api/password/change',
      ...as(session),
      payload: { currentPassword: member.password, newPassword: chosen },
    })
    expect(changed.statusCode).toBe(204)

    // The admin's link is now dead.
    const used = await app.inject({
      method: 'POST',
      url: `/api/password/reset/${token}`,
      payload: { newPassword: strongPassword() },
    })
    expect(used.statusCode).toBe(404)

    // And the password the member chose still works.
    expect((await signIn(member.user.handle, chosen)).cookie).toBeTruthy()
  })

  it('dies when the target is deactivated', async () => {
    const admin = await anAdmin()
    const member = await createUserFixture(app.db, { password: strongPassword() })

    const issued = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${member.user.handle}/reset-password`,
      ...as(admin.session),
    })
    const token = tokenFromUrl(issued.json().url)

    await app.inject({
      method: 'POST',
      url: `/api/admin/users/${member.user.handle}/deactivate`,
      ...as(admin.session),
    })

    const used = await app.inject({
      method: 'POST',
      url: `/api/password/reset/${token}`,
      payload: { newPassword: strongPassword() },
    })
    expect(used.statusCode).toBe(404)
  })

  it('kills its siblings when one of several is consumed', async () => {
    const admin = await anAdmin()
    const member = await createUserFixture(app.db, { password: strongPassword() })

    const first = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${member.user.handle}/reset-password`,
      ...as(admin.session),
    })
    const second = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${member.user.handle}/reset-password`,
      ...as(admin.session),
    })

    const consumed = await app.inject({
      method: 'POST',
      url: `/api/password/reset/${tokenFromUrl(second.json().url)}`,
      payload: { newPassword: strongPassword() },
    })
    expect(consumed.statusCode).toBe(200)

    const stale = await app.inject({
      method: 'POST',
      url: `/api/password/reset/${tokenFromUrl(first.json().url)}`,
      payload: { newPassword: strongPassword() },
    })
    expect(stale.statusCode).toBe(404)
  })
})
