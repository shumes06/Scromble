import { expect, test, type Page } from '@playwright/test'

/**
 * The login limiter is keyed on CF-Connecting-IP, so each browser context claims its
 * own address and tests cannot interfere with each other's failure counts.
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

const unique = (prefix: string) =>
  `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`

/**
 * Phase 3 moved the admin controls into a disclosure in the workspace header — the
 * screen is a chat client now, not a single stacked panel. Same controls, one click
 * further in.
 */
async function openAdmin(page: Page) {
  await page.getByTestId('admin-toggle').click()
}

async function signIn(page: Page, handle: string, password: string) {
  await page.goto('/')
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByTestId('signed-in-as')).toBeVisible()
}

test.describe('the invite chain', () => {
  test.use({ extraHTTPHeaders: { 'CF-Connecting-IP': ipFor('invite-chain') } })

  test('an admin invites a member, who claims the link and lands signed in', async ({
    page,
    browser,
  }) => {
    await signIn(page, ADMIN.handle, ADMIN.password)
    await openAdmin(page)

    await page.getByRole('button', { name: 'Create member invite' }).click()
    const url = await page.getByTestId('issued-url').innerText()
    expect(url).toContain('/invite/')

    // A second, entirely separate browser context: the invited person.
    const context = await browser.newContext({
      extraHTTPHeaders: { 'CF-Connecting-IP': ipFor('invite-chain-claimer') },
    })
    const claimer = await context.newPage()
    const handle = unique('friend')

    await claimer.goto(new URL(url).pathname)
    await claimer.getByLabel('Handle').fill(handle)
    await claimer.getByLabel('Display name').fill('A Friend')
    await claimer.getByLabel('Password', { exact: true }).fill('a-long-enough-password')
    await claimer.getByRole('button', { name: 'Create account' }).click()

    await expect(claimer.getByTestId('signed-in-as')).toContainText('A Friend')
    await expect(claimer.getByTestId('signed-in-as')).toContainText('member')
    // A member sees no admin controls.
    await expect(claimer.getByRole('button', { name: 'Create member invite' })).toHaveCount(0)

    // The link is single-use: a third person gets no form at all.
    const second = await browser.newContext()
    const reuser = await second.newPage()
    await reuser.goto(new URL(url).pathname)
    await expect(reuser.getByTestId('invite-invalid')).toBeVisible()
    await expect(reuser.getByLabel('Handle')).toHaveCount(0)

    await context.close()
    await second.close()
  })
})

test.describe('an admin resets a member password', () => {
  test.use({ extraHTTPHeaders: { 'CF-Connecting-IP': ipFor('admin-reset') } })

  test('the member is locked out until they choose a new one, and is told who reset them', async ({
    page,
    browser,
  }) => {
    // Make a member to reset, via the real invite flow.
    await signIn(page, ADMIN.handle, ADMIN.password)
    await openAdmin(page)
    await page.getByRole('button', { name: 'Create member invite' }).click()
    const inviteUrl = await page.getByTestId('issued-url').innerText()

    const memberContext = await browser.newContext({
      extraHTTPHeaders: { 'CF-Connecting-IP': ipFor('admin-reset-member') },
    })
    const member = await memberContext.newPage()
    const handle = unique('resetme')
    const originalPassword = 'original-password-1'

    await member.goto(new URL(inviteUrl).pathname)
    await member.getByLabel('Handle').fill(handle)
    await member.getByLabel('Display name').fill('Reset Me')
    await member.getByLabel('Password', { exact: true }).fill(originalPassword)
    await member.getByRole('button', { name: 'Create account' }).click()
    await expect(member.getByTestId('signed-in-as')).toBeVisible()

    // The admin resets them.
    await page.reload()
    await openAdmin(page)
    await page.getByLabel('Member handle').fill(handle)
    await page.getByRole('button', { name: 'Reset password' }).click()
    const resetUrl = await page.getByTestId('issued-url').innerText()
    expect(resetUrl).toContain('/set-password/')

    // Signed out everywhere, immediately.
    await member.reload()
    await expect(member.getByRole('button', { name: 'Sign in' })).toBeVisible()

    // Even the password they still remember only gets them to the change screen, which
    // names the admin who did it.
    await signIn(member, handle, originalPassword)
    await expect(member.getByTestId('reset-notice')).toContainText('Dev Admin')
    await expect(member.getByRole('button', { name: 'Change password' })).toBeVisible()

    // Following the link sets a password the admin never saw.
    const newPassword = 'a-brand-new-password'
    await member.goto(new URL(resetUrl).pathname)
    await member.getByLabel('New password').fill(newPassword)
    await member.getByRole('button', { name: 'Set password' }).click()
    await expect(member.getByTestId('signed-in-as')).toContainText('Reset Me')
    await expect(member.getByTestId('reset-notice')).toHaveCount(0)

    // The link does not work twice.
    await member.goto(new URL(resetUrl).pathname)
    await member.getByLabel('New password').fill('yet-another-password')
    await member.getByRole('button', { name: 'Set password' }).click()
    await expect(member.getByTestId('set-password-error')).toBeVisible()

    await memberContext.close()
  })
})

test.describe('self-service password change', () => {
  test.use({ extraHTTPHeaders: { 'CF-Connecting-IP': ipFor('self-change') } })

  test('needs the current password', async ({ page, browser }) => {
    await signIn(page, ADMIN.handle, ADMIN.password)
    await openAdmin(page)
    await page.getByRole('button', { name: 'Create member invite' }).click()
    const inviteUrl = await page.getByTestId('issued-url').innerText()

    const context = await browser.newContext({
      extraHTTPHeaders: { 'CF-Connecting-IP': ipFor('self-change-member') },
    })
    const member = await context.newPage()
    const handle = unique('changer')

    await member.goto(new URL(inviteUrl).pathname)
    await member.getByLabel('Handle').fill(handle)
    await member.getByLabel('Display name').fill('Changer')
    await member.getByLabel('Password', { exact: true }).fill('first-password-here')
    await member.getByRole('button', { name: 'Create account' }).click()
    await expect(member.getByTestId('signed-in-as')).toBeVisible()

    await member.getByTestId('change-password-toggle').click()
    await member.getByLabel('Current password').fill('not-the-right-one')
    await member.getByLabel('New password').fill('second-password-here')
    await member.getByRole('button', { name: 'Change password' }).click()
    await expect(member.getByTestId('change-password-error')).toContainText('Current password')

    await member.getByLabel('Current password').fill('first-password-here')
    await member.getByRole('button', { name: 'Change password' }).click()
    await expect(member.getByTestId('change-password-ok')).toBeVisible()

    await context.close()
  })
})

test('there is no signup route', async ({ request }) => {
  // Security invariant 1: not a form, not an error page. A 404 from the API, because
  // both nginx and the dev proxy send /signup there rather than to the SPA.
  const res = await request.get('/signup')

  expect(res.status()).toBe(404)
  expect(await res.text()).not.toContain('<html')
})
