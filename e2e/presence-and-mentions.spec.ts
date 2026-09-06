import { expect, test, type Page } from '@playwright/test'
import {
  ADMIN,
  MEMBER,
  apiCall,
  createChannel,
  createMember,
  joinChannel,
  say,
  sendVia,
  signIn,
  unique,
  waitForLive,
} from './helpers.js'

const mute = (page: Page, id: string, muted: boolean) =>
  apiCall(page, `/api/channels/${id}/mute`, { method: 'POST', body: { muted } })

const sidebarLink = (page: Page, slug: string) => page.getByTestId(`channel-${slug}`)

/**
 * How long someone may take to show as offline.
 *
 * A clean tab close is immediate. A connection that stops without saying so waits for the
 * socket heartbeat to go unanswered — pingInterval plus pingTimeout, about 45s — which is
 * the same bound the presence TTL uses and the same one Phase 3's reconnect test lives
 * with. This has to cover the slower of the two.
 */
const OFFLINE_WINDOW_MS = 60_000

/**
 * The picker is a <details>, and the sidebar is not remounted by navigation — so clicking
 * the summary blindly is as likely to close it as to open it.
 */
async function openDmPicker(page: Page) {
  const picker = page.locator('details:has([data-testid="new-dm-toggle"])')
  const open = await picker.evaluate((el) => (el as HTMLDetailsElement).open)
  if (!open) await page.getByTestId('new-dm-toggle').click()
  await expect(page.getByTestId('directory')).toBeVisible()
}

/**
 * Phase 5's headline criterion: an @mention in a muted channel still produces a badge and
 * a push.
 *
 * The badge is the half a person sees, and it is asserted here. The push is asserted in
 * apps/api/src/modules/notifications/notifications.test.ts against a recording sender —
 * a browser can only receive a real Web Push from a real push service, so there is
 * nothing for Playwright to observe. What that test checks is the same decision this one
 * depends on, made in one place.
 */
test.describe('a mention in a muted channel', () => {
  test('still badges, while an ordinary message stays quiet', async ({ page, browser }) => {
    test.slow()

    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('muted'))

    const context = await browser.newContext()
    const target = await context.newPage()
    await signIn(target, MEMBER)
    await joinChannel(target, channel.id)

    // Sitting somewhere else, so nothing here is marked read by being looked at.
    await target.goto('/c/general')
    await waitForLive(target)
    await mute(target, channel.id, true)
    await expect(sidebarLink(target, channel.slug)).toHaveAttribute('data-muted', 'true')

    // Ordinary traffic in a muted channel counts, but does not shout.
    await sendVia(page, channel.id, unique('just-chatting'))
    await expect(sidebarLink(target, channel.slug)).toHaveAttribute('data-unread', '1', {
      timeout: 10_000,
    })
    await expect(sidebarLink(target, channel.slug).getByTestId('unread-badge')).toHaveCount(0)
    await expect(sidebarLink(target, channel.slug).getByTestId('mention-badge')).toHaveCount(0)

    // Being named is a different thing, and the mute does not cover it.
    await sendVia(page, channel.id, `@${MEMBER.handle} ${unique('for-you')}`)

    const badge = sidebarLink(target, channel.slug).getByTestId('mention-badge')
    await expect(badge).toBeVisible({ timeout: 10_000 })
    await expect(badge).toHaveText('1')
    // Still muted: the mute was not quietly undone to deliver this.
    await expect(sidebarLink(target, channel.slug)).toHaveAttribute('data-muted', 'true')

    await context.close()
  })

  test('badges for @channel as well', async ({ page, browser }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('everyone'))

    const context = await browser.newContext()
    const target = await context.newPage()
    await signIn(target, MEMBER)
    await joinChannel(target, channel.id)
    await target.goto('/c/general')
    await waitForLive(target)
    await mute(target, channel.id, true)

    await sendVia(page, channel.id, `@channel ${unique('listen-up')}`)

    await expect(
      sidebarLink(target, channel.slug).getByTestId('mention-badge'),
    ).toHaveText('1', { timeout: 10_000 })

    await context.close()
  })
})

/**
 * The other half of the criterion. A closed tab is noticed at once rather than waiting out
 * the TTL, which is the backstop for connections that die without a close.
 */
test.describe('presence', () => {
  /**
   * On a fresh account rather than a seeded one. The two seeded logins are shared by every
   * test in every worker, so "their last tab closed" is never true for them — and someone
   * with a tab still open is online, which is the right answer to the wrong question.
   *
   * The window is generous because there are two ways to go offline and only one of them
   * is instant. A tab that closes cleanly sends a close frame and the gateway drops it
   * immediately; a connection that simply stops — a killed process, a vanished network —
   * is noticed when the socket heartbeat goes unanswered, which is the same ~45s bound
   * Phase 3 documented. Both are "within the TTL window", and which one a browser gives
   * us on any given run is not ours to decide.
   */
  test('shows someone online, and offline once their last tab closes', async ({
    page,
    browser,
  }) => {
    test.slow()

    await signIn(page, ADMIN)
    await page.goto('/c/general')
    await waitForLive(page)

    const member = await createMember(page, browser)
    await member.page.goto('/c/general')
    await waitForLive(member.page)

    // The DM picker is where presence is visible per person.
    await openDmPicker(page)
    const dot = page.getByTestId(`person-${member.handle}`).getByTestId('presence-dot')
    await expect(dot).toHaveAttribute('data-state', 'online', { timeout: 20_000 })

    // A second tab of theirs, so closing one is not the same as going offline.
    const secondTab = await member.context.newPage()
    await secondTab.goto('/c/general')
    await waitForLive(secondTab)
    await member.page.close()
    await expect(dot).toHaveAttribute('data-state', 'online')

    // Now the last one.
    await member.context.close()
    await expect(dot).toHaveAttribute('data-state', 'offline', { timeout: OFFLINE_WINDOW_MS })
  })

  test('shows who is typing, and stops on its own', async ({ page, browser }) => {
    test.slow()

    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('typing'))

    const context = await browser.newContext()
    const watcher = await context.newPage()
    await signIn(watcher, MEMBER)
    await joinChannel(watcher, channel.id)
    await watcher.goto(`/c/${channel.slug}`)
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)
    await waitForLive(watcher)

    await page.getByTestId('composer').fill('most of a thought')

    const indicator = watcher.getByTestId('typing-indicator')
    await expect(indicator).toContainText('is typing', { timeout: 10_000 })

    // Nothing sends a stop: it expires. Well past the TTL in packages/shared.
    await expect(indicator).toHaveText('', { timeout: 20_000 })

    await context.close()
  })

  test('shows a custom status to everyone', async ({ page, browser }) => {
    await signIn(page, ADMIN)
    await page.getByTestId('preferences-toggle').click()
    await page.getByLabel('Status emoji').fill('🏖️')
    await page.getByLabel('Status', { exact: true }).fill('on holiday')
    await page.getByRole('button', { name: 'Save status' }).click()
    await expect(page.getByTestId('status-saved')).toBeVisible()

    const context = await browser.newContext()
    const other = await context.newPage()
    await signIn(other, MEMBER)
    await openDmPicker(other)

    await expect(other.getByTestId(`person-${ADMIN.handle}`)).toContainText('🏖️', {
      timeout: 10_000,
    })

    await context.close()
  })
})

test.describe('unread badges', () => {
  test('appear for a channel you are not looking at, and clear when you open it', async ({
    page,
    browser,
  }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('unread'))

    const context = await browser.newContext()
    const reader = await context.newPage()
    await signIn(reader, MEMBER)
    await joinChannel(reader, channel.id)
    await reader.goto('/c/general')
    await waitForLive(reader)

    await sendVia(page, channel.id, unique('first'))
    await sendVia(page, channel.id, unique('second'))

    const link = sidebarLink(reader, channel.slug)
    await expect(link.getByTestId('unread-badge')).toHaveText('2', { timeout: 10_000 })

    // Looking at it is what marks it read, and the only thing that does.
    await link.click()
    await expect(link.getByTestId('unread-badge')).toHaveCount(0, { timeout: 10_000 })
    await expect(link).toHaveAttribute('data-unread', '0')
  })

  test('never count your own messages', async ({ page }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('mine'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    await say(page, unique('talking-to-myself'))
    await expect(page.getByTestId('messages')).toContainText('talking-to-myself')

    await expect(sidebarLink(page, channel.slug)).toHaveAttribute('data-unread', '0')
  })
})

test.describe('mentions', () => {
  test('are highlighted differently for the person named', async ({ page, browser }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('highlight'))

    const context = await browser.newContext()
    const target = await context.newPage()
    await signIn(target, MEMBER)
    await joinChannel(target, channel.id)
    await target.goto(`/c/${channel.slug}`)
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)
    await waitForLive(target)

    await sendVia(page, channel.id, `@${MEMBER.handle} ${unique('over-to-you')}`)

    // Marked as "you" for the member, and merely a name for the admin who wrote it.
    const forTarget = target.getByTestId('mention').last()
    await expect(forTarget).toHaveAttribute('data-me', 'true', { timeout: 10_000 })
    await expect(page.getByTestId('mention').last()).toHaveAttribute('data-me', 'false')

    await context.close()
  })

  test('are not created by a name inside code', async ({ page }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('codemention'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    await sendVia(page, channel.id, `type \`@${MEMBER.handle}\` to reach them`)

    await expect(page.getByTestId('message-body').last().locator('code')).toContainText(
      `@${MEMBER.handle}`,
    )
    await expect(page.getByTestId('mention')).toHaveCount(0)
  })
})

/**
 * DMs are channels with `kind='dm'`, so everything from Phase 3 and 4 works in them
 * unchanged. What is worth testing here is what is new: that opening one is
 * find-or-create, and that nobody else can see it.
 */
test.describe('direct messages', () => {
  test('open from the directory, carry messages, and stay private', async ({ page, browser }) => {
    test.slow()

    await signIn(page, ADMIN)
    await page.goto('/c/general')
    await waitForLive(page)

    await openDmPicker(page)
    await page.getByTestId(`person-${MEMBER.handle}`).click()
    await page.getByTestId('open-dm').click()

    await expect(page.getByTestId('channel-name')).toContainText('Dev Member')
    const dmUrl = new URL(page.url()).pathname

    const text = unique('a-quiet-word')
    await say(page, text)

    // The other side sees it live, in the same conversation.
    const context = await browser.newContext()
    const other = await context.newPage()
    await signIn(other, MEMBER)
    await other.goto(dmUrl)
    await waitForLive(other)
    await expect(other.getByText(text, { exact: true })).toBeVisible({ timeout: 10_000 })

    const back = unique('and-a-reply')
    await say(other, back)
    await expect(page.getByText(back, { exact: true })).toBeVisible({ timeout: 5000 })

    // Opening it again is the same conversation, not a second one.
    await openDmPicker(page)
    await page.getByTestId(`person-${MEMBER.handle}`).click()
    await page.getByTestId('open-dm').click()
    expect(new URL(page.url()).pathname).toBe(dmUrl)
    await expect(page.getByText(text, { exact: true })).toBeVisible()

    await context.close()
  })

  test('appear under Direct messages for both people', async ({ page, browser }) => {
    await signIn(page, ADMIN)
    await page.goto('/c/general')
    await waitForLive(page)

    await openDmPicker(page)
    await page.getByTestId(`person-${MEMBER.handle}`).click()
    await page.getByTestId('open-dm').click()

    // Navigation happens when the request comes back, so the URL is only meaningful once
    // the view has actually changed.
    await expect(page.getByTestId('channel-name')).toContainText('Dev Member')
    const slug = new URL(page.url()).pathname.split('/').pop() ?? ''

    // Labelled by who is in it — a DM has no name of its own.
    await expect(sidebarLink(page, slug)).toContainText('Dev Member')

    const context = await browser.newContext()
    const other = await context.newPage()
    await signIn(other, MEMBER)
    await other.goto('/c/general')
    await waitForLive(other)

    // The same conversation, named from the other side.
    await expect(sidebarLink(other, slug)).toContainText('Dev Admin', { timeout: 10_000 })
    await expect(other.getByTestId('dm-channels')).toContainText('Dev Admin')

    await context.close()
  })
})
