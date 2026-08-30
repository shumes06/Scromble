import { expect, test, type APIRequestContext } from '@playwright/test'

/**
 * The login limiter is keyed on CF-Connecting-IP, so every test claims its own address.
 * Without that they would share the socket peer and interfere — a success on one IP
 * clears that IP's failures, which would quietly defuse the limiter test. That the
 * isolation works at all is a live demonstration that the limiter reads the header.
 *
 * Derived from the test title rather than a counter: tests run in parallel workers and
 * a per-worker counter hands the same address to two different tests.
 */
function ipFor(seed: string): string {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const n = Math.abs(h)
  return `10.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${(n & 253) + 1}`
}

const ADMIN = { handle: 'dev-admin', password: 'dev-admin-pw' }
const MEMBER = { handle: 'dev-member', password: 'dev-member-pw' }

const signIn = (
  request: APIRequestContext,
  creds: { handle: string; password: string },
  ip: string,
) => request.post('/api/auth/login', { data: creds, headers: { 'CF-Connecting-IP': ip } })

test.describe('signing in through the UI', () => {
  test.use({ extraHTTPHeaders: { 'CF-Connecting-IP': '198.51.100.251' } })

  test('a member signs in, sees who they are, and signs out', async ({ page }) => {
    await page.goto('/')

    await page.getByLabel('Handle').fill(MEMBER.handle)
    await page.getByLabel('Password').fill(MEMBER.password)
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByTestId('signed-in-as')).toContainText('Dev Member')
    await expect(page.getByTestId('signed-in-as')).toContainText('member')

    // The session survives a reload, so it is a real cookie and not React state.
    await page.reload()
    await expect(page.getByTestId('signed-in-as')).toContainText('Dev Member')

    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()

    await page.reload()
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  })
})

test.describe('a rejected sign-in', () => {
  test.use({ extraHTTPHeaders: { 'CF-Connecting-IP': '198.51.100.252' } })

  test('shows an error and stays signed out', async ({ page }) => {
    await page.goto('/')

    await page.getByLabel('Handle').fill(MEMBER.handle)
    await page.getByLabel('Password').fill('definitely-not-the-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByTestId('login-error')).toContainText('Invalid handle or password')
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  })
})

test('the session cookie is HttpOnly, Secure, SameSite=Lax and host-only', async ({ request }) => {
  const res = await signIn(request, MEMBER, ipFor(test.info().title))
  expect(res.status()).toBe(200)

  const setCookies = res
    .headersArray()
    .filter((h) => h.name.toLowerCase() === 'set-cookie')
    .map((h) => h.value)

  const session = setCookies.find((c) => c.startsWith('scromble_session='))
  expect(session).toBeDefined()
  expect(session!.toLowerCase()).toContain('httponly')
  expect(session!.toLowerCase()).toContain('secure')
  expect(session!.toLowerCase()).toContain('samesite=lax')

  /**
   * Security invariant 6. A Domain attribute would widen the cookie from `chat.` to the
   * apex, and therefore to `pages.` — the origin that serves untrusted member HTML from
   * Phase 7. Its absence is the whole boundary.
   */
  for (const cookie of setCookies) {
    expect(cookie.toLowerCase(), cookie).not.toContain('domain=')
  }
})

test('ten bad passwords trip the limiter for that client IP', async ({ request }) => {
  const ip = ipFor(test.info().title)

  for (let attempt = 1; attempt <= 10; attempt++) {
    const res = await signIn(request, { ...MEMBER, password: 'wrong' }, ip)
    expect(res.status(), `attempt ${attempt}`).toBe(401)
  }

  const tripped = await signIn(request, { ...MEMBER, password: 'wrong' }, ip)
  expect(tripped.status()).toBe(429)
  expect(tripped.headers()['retry-after']).toBeDefined()

  // Still locked out with the right password, or the limiter is decoration.
  expect((await signIn(request, MEMBER, ip)).status()).toBe(429)

  // A different client is untouched.
  expect((await signIn(request, MEMBER, ipFor(`${test.info().title}:bystander`))).status()).toBe(
    200,
  )
})

test('the role gate lets an admin through and refuses a member', async ({ request }) => {
  await signIn(request, ADMIN, ipFor(test.info().title))
  const allowed = await request.get('/api/admin/ping')
  expect(allowed.status()).toBe(200)
  expect(await allowed.json()).toEqual({ ok: true, role: 'admin' })

  await request.post('/api/auth/logout', {
    headers: { 'X-CSRF-Token': await csrfCookie(request) },
  })

  await signIn(request, MEMBER, ipFor(`${test.info().title}:member`))
  const refused = await request.get('/api/admin/ping')
  expect(refused.status()).toBe(403)
})

test('an authenticated POST without the CSRF header is refused', async ({ request }) => {
  await signIn(request, MEMBER, ipFor(test.info().title))

  const res = await request.post('/api/auth/logout')

  expect(res.status()).toBe(403)
  expect((await res.json()).error.code).toBe('csrf_failed')
})

async function csrfCookie(request: APIRequestContext): Promise<string> {
  const state = await request.storageState()
  const cookie = state.cookies.find((c) => c.name === 'scromble_csrf')
  if (!cookie) throw new Error('no CSRF cookie in storage state')
  return cookie.value
}
