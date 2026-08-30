import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { and, desc, eq, sql } from 'drizzle-orm'
import { createDb, type Db } from '../db/client.js'
import { auditLog, users } from '../db/schema.js'
import { testEnv } from '../testing.js'
import { buildApp } from '../app.js'
import { SESSION_COOKIE } from '../lib/session.js'
import { createUserFixture } from '../modules/auth/fixtures.js'
import { consumeReset } from '../modules/accounts/service.js'
import { deactivateUser, demote, promote, resetUserPassword, seedUser } from './commands.js'
import { SUPER_ADMIN_HANDLE, ensureSuperAdmin } from './super-admin.js'
import type { FastifyInstance } from 'fastify'

let db: Db
let closeDb: () => Promise<void>
let app: FastifyInstance

const handle = () => `cli${randomBytes(6).toString('hex')}`
const strongPassword = () => `pw-${randomBytes(10).toString('hex')}`

const latestAudit = (action: string, targetId: string) =>
  db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.action, action), eq(auditLog.targetId, targetId)))
    .orderBy(desc(auditLog.createdAt))
    .limit(1)
    .then((rows) => rows[0])

beforeAll(async () => {
  const env = testEnv()
  const created = createDb(env.DATABASE_URL)
  db = created.db
  closeDb = () => created.sql.end()
  app = buildApp(env)
  await app.ready()
})

afterAll(async () => {
  await app.close()
  await closeDb()
})

describe('the super-admin principal', () => {
  it('is created once and is not a person you can sign in as', async () => {
    const first = await ensureSuperAdmin(db)
    const second = await ensureSuperAdmin(db)

    expect(second.id).toBe(first.id)
    expect(first.role).toBe('super_admin')
    expect(first.handle).toBe(SUPER_ADMIN_HANDLE)

    // Its password is 32 random bytes nobody kept. Even so, the web refuses the role.
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'cf-connecting-ip': '10.99.0.1' },
      payload: { handle: SUPER_ADMIN_HANDLE, password: 'anything' },
    })
    expect(res.statusCode).toBe(401)
  })
})

describe('admin:seed', () => {
  it('creates an admin with no usable password and a one-time link to set one', async () => {
    const h = handle()
    const result = await seedUser(db, { handle: h, role: 'admin', displayName: 'Bootstrap' })

    expect(result.user.role).toBe('admin')
    expect(result.user.mustChangePw).toBe(true)
    expect(result.token).toBeTruthy()
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now())

    const newPassword = strongPassword()
    const user = await consumeReset(db, result.token, newPassword, 'test')
    expect(user.mustChangePw).toBe(false)

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'cf-connecting-ip': '10.99.0.2' },
      payload: { handle: h, password: newPassword },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().user.role).toBe('admin')
  })

  it('attributes the action to the super-admin in the audit log', async () => {
    const superAdmin = await ensureSuperAdmin(db)
    const result = await seedUser(db, { handle: handle(), role: 'admin' })

    const row = await latestAudit('user.seeded', result.user.id)
    expect(row!.actorId).toBe(superAdmin.id)
    expect(row!.actorRole).toBe('super_admin')
    expect(row!.clientIp).toBe('cli')
  })

  it('refuses a handle that is already taken', async () => {
    const h = handle()
    await seedUser(db, { handle: h, role: 'member' })
    await expect(seedUser(db, { handle: h, role: 'member' })).rejects.toThrow(/already in use/)
  })

  it('reports whether it bootstrapped an empty database', async () => {
    // This database already has accounts from the other tests, so it must say no.
    const result = await seedUser(db, { handle: handle(), role: 'admin' })
    expect(result.bootstrapped).toBe(false)

    const [{ count } = { count: 0 }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(sql`${users.role} <> 'super_admin'`)
    expect(count).toBeGreaterThan(0)
  })
})

describe('admin:reset', () => {
  /**
   * The break-glass path, and the only way a locked-out admin gets back in — the web
   * reset refuses an admin target on purpose.
   */
  it('works on an admin, which the web path refuses', async () => {
    const admin = await createUserFixture(db, { role: 'admin', password: strongPassword() })

    const result = await resetUserPassword(db, admin.user.handle)
    const newPassword = strongPassword()
    await consumeReset(db, result.token, newPassword, 'test')

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'cf-connecting-ip': '10.99.0.3' },
      payload: { handle: admin.user.handle, password: newPassword },
    })
    expect(res.statusCode).toBe(200)
  })

  it('revokes every session the target held', async () => {
    const member = await createUserFixture(db, { password: strongPassword() })
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'cf-connecting-ip': '10.99.0.4' },
      payload: { handle: member.user.handle, password: member.password },
    })
    const cookie = signIn.cookies.find((c) => c.name === SESSION_COOKIE)!.value

    await resetUserPassword(db, member.user.handle)

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [SESSION_COOKIE]: cookie },
    })
    expect(me.statusCode).toBe(401)
  })

  it('fails loudly on an unknown handle', async () => {
    await expect(resetUserPassword(db, 'nobody-here')).rejects.toThrow(/No user with handle/)
  })
})

describe('admin:promote / demote', () => {
  it('promotes a member to admin and back, revoking sessions on demotion', async () => {
    const member = await createUserFixture(db, { password: strongPassword() })

    const promoted = await promote(db, member.user.handle)
    expect(promoted.role).toBe('admin')

    const signIn = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'cf-connecting-ip': '10.99.0.5' },
      payload: { handle: member.user.handle, password: member.password },
    })
    const cookie = signIn.cookies.find((c) => c.name === SESSION_COOKIE)!.value
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/admin/ping',
          cookies: { [SESSION_COOKIE]: cookie },
        })
      ).statusCode,
    ).toBe(200)

    const demoted = await demote(db, member.user.handle)
    expect(demoted.role).toBe('member')

    // A demotion that only takes effect at the end of a 30-day session is not a demotion.
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/admin/ping',
          cookies: { [SESSION_COOKIE]: cookie },
        })
      ).statusCode,
    ).toBe(401)
  })

  it('refuses to re-role the super-admin principal', async () => {
    await ensureSuperAdmin(db)
    await expect(demote(db, SUPER_ADMIN_HANDLE)).rejects.toThrow(/cannot be re-roled/)
    await expect(promote(db, SUPER_ADMIN_HANDLE)).rejects.toThrow(/cannot be re-roled/)
  })

  it('refuses a no-op', async () => {
    const member = await createUserFixture(db)
    await expect(demote(db, member.user.handle)).rejects.toThrow(/already member/)
  })

  it('writes an audit row for each role change', async () => {
    const member = await createUserFixture(db)
    await promote(db, member.user.handle)

    const row = await latestAudit('user.promoted', member.user.id)
    expect(row!.actorRole).toBe('super_admin')
    expect(row!.metadata).toMatchObject({ to: 'admin' })
  })
})

describe('admin:deactivate', () => {
  it('deactivates anyone but the super-admin, and keeps the row', async () => {
    const admin = await createUserFixture(db, { role: 'admin' })

    const result = await deactivateUser(db, admin.user.handle)
    expect(result.deactivatedAt).not.toBeNull()
    expect(result.displayName).toBe(admin.user.displayName)

    await ensureSuperAdmin(db)
    await expect(deactivateUser(db, SUPER_ADMIN_HANDLE)).rejects.toThrow(/cannot be deactivated/)
  })
})
