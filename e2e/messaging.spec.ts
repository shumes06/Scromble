import { expect, test, type BrowserContext, type Page } from '@playwright/test'

/**
 * Phase 3's acceptance criteria, driven through two real browsers.
 *
 * The reconnect tests matter most when this suite runs against the deployed tunnel
 * (`E2E_BASE_URL`): localhost never drops an idle socket, so a localhost-only pass says
 * nothing about the deployment these tests exist to protect.
 */

const ADMIN = { handle: 'dev-admin', password: 'dev-admin-pw' }
const MEMBER = { handle: 'dev-member', password: 'dev-member-pw' }

const throughTunnel = !!process.env.E2E_BASE_URL

/**
 * How long a client may take to notice its socket has died.
 *
 * Against loopback nothing tears the connection down, so this is bounded by the
 * heartbeat alone: up to one interval before a ping goes missing, then interval plus
 * timeout before the client gives up — about 70s with the settings in packages/shared.
 * Over a real network the transport reports the loss and this resolves in moments.
 */
const DROP_DETECTION_MS = 90_000

/**
 * Note what these tests deliberately do NOT do: spoof `CF-Connecting-IP`.
 *
 * The Phase 1 and 2 specs give each test its own client address that way, which is fine
 * against a bare local stack. Through a real tunnel it is worse than useless —
 * Cloudflare owns that header, and refuses any request that already carries one with
 * `error code: 1000` before it ever reaches the app. Nothing here tests rate limiting,
 * so nothing here needs an address of its own.
 */

const unique = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`

async function signIn(page: Page, creds: { handle: string; password: string }) {
  await page.goto('/')
  await page.getByLabel('Handle').fill(creds.handle)
  await page.getByLabel('Password', { exact: true }).fill(creds.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByTestId('signed-in-as')).toBeVisible()
}

/** The socket has to be up before a fan-out assertion means anything. */
async function waitForLive(page: Page) {
  await expect(page.getByTestId('connection')).toHaveAttribute('data-connected', 'true', {
    timeout: 15_000,
  })
}

/**
 * Setup calls go through the page's own `fetch`, not Playwright's request context.
 *
 * The request context runs in Node and resolves hostnames itself, which is a second
 * network path with its own DNS — and one the app never uses. Going through the page
 * means these calls take exactly the route the client takes: same origin, same cookies,
 * same CSRF header, same resolver. The UI paths get their own tests below.
 */
async function apiCall<T>(
  page: Page,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: T }> {
  return page.evaluate(
    async ({ path, method, body }) => {
      const csrf = document.cookie
        .split('; ')
        .find((c) => c.startsWith('scromble_csrf='))
        ?.slice('scromble_csrf='.length)

      const res = await fetch(path, {
        method: method ?? 'GET',
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
      })
      return {
        status: res.status,
        body: res.status === 204 ? null : await res.json().catch(() => null),
      }
    },
    { path, method: init.method, body: init.body },
  ) as Promise<{ status: number; body: T }>
}

type ChannelBody = { channel: { id: string; slug: string } }
type MessageBody = { message: { id: string } }

async function createChannel(page: Page, name: string): Promise<{ id: string; slug: string }> {
  const res = await apiCall<ChannelBody>(page, '/api/channels', {
    method: 'POST',
    body: { slug: name, name, kind: 'public' },
  })
  expect(res.status, JSON.stringify(res.body)).toBe(201)
  return { id: res.body.channel.id, slug: res.body.channel.slug }
}

async function joinChannel(page: Page, id: string) {
  const res = await apiCall(page, `/api/channels/${id}/join`, { method: 'POST' })
  expect(res.status).toBe(200)
}

async function sendVia(page: Page, id: string, body: string) {
  const res = await apiCall<MessageBody>(page, `/api/channels/${id}/messages`, {
    method: 'POST',
    body: { body, clientMsgId: unique('e2e') },
  })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body.message
}

const editVia = (page: Page, id: string, body: string) =>
  apiCall(page, `/api/messages/${id}`, { method: 'PATCH', body: { body } })

const deleteVia = (page: Page, id: string) =>
  apiCall(page, `/api/messages/${id}`, { method: 'DELETE' })

async function say(page: Page, text: string) {
  await page.getByTestId('composer').fill(text)
  await page.getByTestId('composer').press('Enter')
}

const shownMessages = (page: Page) =>
  page.getByTestId('messages').getByTestId('message-body').allInnerTexts()

/**
 * Two people, one channel, one browser each — the phase's headline criterion.
 */
test.describe('two browsers in one channel', () => {

  test('see each other’s messages in under a second', async ({ page, browser }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('fanout'))

    const context = await browser.newContext()
    const second = await context.newPage()
    await signIn(second, MEMBER)
    await joinChannel(second, channel.id)

    await page.goto(`/c/${channel.slug}`)
    await second.goto(`/c/${channel.slug}`)
    await waitForLive(page)
    await waitForLive(second)

    const outbound = unique('from-admin')
    await say(page, outbound)
    await expect(second.getByText(outbound, { exact: true })).toBeVisible({ timeout: 1000 })

    // And back the other way, so this is fan-out and not one lucky direction.
    const inbound = unique('from-member')
    await say(second, inbound)
    await expect(page.getByText(inbound, { exact: true })).toBeVisible({ timeout: 1000 })

    await context.close()
  })

  test('show an edit and a deletion live, not just new messages', async ({ page, browser }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('edits'))

    const context = await browser.newContext()
    const watcher = await context.newPage()
    await signIn(watcher, MEMBER)
    await watcher.goto(`/c/${channel.slug}`)
    await waitForLive(watcher)

    const original = unique('first-draft')
    const message = await sendVia(page, channel.id, original)
    await expect(watcher.getByText(original, { exact: true })).toBeVisible({ timeout: 2000 })

    const corrected = unique('second-draft')
    await editVia(page, message.id, corrected)
    await expect(watcher.getByText(corrected, { exact: true })).toBeVisible({ timeout: 2000 })

    await deleteVia(page, message.id)
    await expect(watcher.getByText('message deleted')).toBeVisible({ timeout: 2000 })
    await expect(watcher.getByText(corrected, { exact: true })).toHaveCount(0)

    await context.close()
  })
})

/**
 * The other half of the criterion: a client whose socket is dropped mid-conversation
 * comes back with no gaps and no duplicates.
 *
 * `setOffline` is a transport-level drop, so the socket really goes away and really
 * reconnects — through the tunnel, when this suite is pointed at one.
 *
 * The generous window on "did it notice" is not slack. Against loopback nothing tears
 * the established socket down, so the client only learns it is alone when the heartbeat
 * goes unanswered — pingInterval plus pingTimeout, about 45s. That is the same mechanism
 * that detects a tunnel dropping an idle connection, so waiting for it here is watching
 * the thing under test do its job, and it resolves far quicker over a real network.
 */
test.describe('a socket dropped mid-conversation', () => {

  test('reconnects with no gaps and no duplicates', async ({ page, browser }) => {
    test.slow()

    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('reconnect'))

    const context: BrowserContext = await browser.newContext()
    const listener = await context.newPage()
    await signIn(listener, MEMBER)
    await joinChannel(listener, channel.id)
    await listener.goto(`/c/${channel.slug}`)
    await waitForLive(listener)

    const before = unique('before')
    await sendVia(page, channel.id, before)
    await expect(listener.getByText(before, { exact: true })).toBeVisible({ timeout: 2000 })

    // --- The socket goes away -------------------------------------------------
    await context.setOffline(true)
    await expect(listener.getByTestId('connection')).toHaveAttribute('data-connected', 'false', {
      timeout: DROP_DETECTION_MS,
    })

    // A whole conversation happens without it: new messages, an edit, and a deletion.
    const missed = Array.from({ length: 8 }, (_, i) => `${unique('missed')}-${i}`)
    const sent = []
    for (const body of missed) sent.push(await sendVia(page, channel.id, body))

    const edited = unique('edited-while-away')
    await editVia(page, sent[0]!.id, edited)
    await deleteVia(page, sent[1]!.id)

    // --- And comes back -------------------------------------------------------
    await context.setOffline(false)
    await waitForLive(listener)

    // Everything it missed, including the two it has to learn about second-hand.
    await expect(listener.getByText(edited, { exact: true })).toBeVisible({ timeout: 15_000 })
    for (const body of missed.slice(2)) {
      await expect(listener.getByText(body, { exact: true })).toBeVisible({ timeout: 15_000 })
    }
    await expect(listener.getByText('message deleted')).toBeVisible()
    await expect(listener.getByText(missed[1]!, { exact: true })).toHaveCount(0)

    // No gaps: the first message, the edit, and the six untouched ones are all here.
    const bodies = await shownMessages(listener)
    expect(bodies).toContain(before)
    expect(bodies).toContain(edited)

    // No duplicates: nothing arrived twice, over the socket and again in the backfill.
    expect(new Set(bodies).size).toBe(bodies.length)

    // And the two views agree, which is the only end-state worth having.
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)
    await expect
      .poll(async () => (await shownMessages(page)).join('\n'), { timeout: 10_000 })
      .toBe(bodies.join('\n'))

    await context.close()
  })

  test('does not lose a channel it was not looking at', async ({ page, browser }) => {
    test.slow()

    await signIn(page, ADMIN)
    const watched = await createChannel(page, unique('watched'))
    const background = await createChannel(page, unique('background'))

    const context = await browser.newContext()
    const listener = await context.newPage()
    await signIn(listener, MEMBER)
    await joinChannel(listener, watched.id)
    await joinChannel(listener, background.id)

    // Open both so both are loaded, then sit in the first.
    await listener.goto(`/c/${background.slug}`)
    await waitForLive(listener)
    await expect(listener.getByTestId('channel-name')).toBeVisible()
    await listener.goto(`/c/${watched.slug}`)
    await waitForLive(listener)

    await context.setOffline(true)
    await expect(listener.getByTestId('connection')).toHaveAttribute('data-connected', 'false', {
      timeout: DROP_DETECTION_MS,
    })

    const missed = unique('into-the-background')
    await sendVia(page, background.id, missed)

    await context.setOffline(false)
    await waitForLive(listener)

    // Switching back must not reveal a hole: the backfill covers every open channel,
    // not just the one that happened to be on screen.
    await listener.getByTestId(`channel-${background.slug}`).click()
    await expect(listener.getByText(missed, { exact: true })).toBeVisible({ timeout: 15_000 })

    const bodies = await shownMessages(listener)
    expect(new Set(bodies).size).toBe(bodies.length)

    await context.close()
  })
})

/**
 * Every socket event has a REST twin, and this is what that buys: with the socket
 * blocked outright, the app still loads a channel and its history. Slower, not broken.
 */
test.describe('with no socket at all', () => {

  test('a cold load still shows the channel and its messages', async ({ page, browser }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('restonly'))
    const body = unique('rest-only-message')
    await sendVia(page, channel.id, body)

    const context = await browser.newContext()
    // Nothing reaches the socket endpoint in this context, at all.
    await context.route('**/socket.io/**', (route) => route.abort())

    const offline = await context.newPage()
    await signIn(offline, MEMBER)
    await offline.goto(`/c/${channel.slug}`)

    await expect(offline.getByTestId('channel-name')).toContainText(channel.slug)
    await expect(offline.getByText(body, { exact: true })).toBeVisible({ timeout: 10_000 })
    await expect(offline.getByTestId('connection')).toHaveAttribute('data-connected', 'false')

    await context.close()
  })
})

test.describe('sending', () => {

  test('shows the message immediately and keeps exactly one copy of it', async ({ page }) => {
    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('optimistic'))
    await page.goto(`/c/${channel.slug}`)
    await waitForLive(page)

    const body = unique('optimistic-send')
    await say(page, body)

    // On screen before the server has answered.
    await expect(page.getByText(body, { exact: true })).toBeVisible({ timeout: 500 })

    // And still exactly one copy once the echo has come back over the socket.
    await expect(page.locator('[data-testid="message"][data-pending="true"]')).toHaveCount(0, {
      timeout: 5000,
    })
    await expect(page.getByText(body, { exact: true })).toHaveCount(1)
  })

  test('pages back through history without gaps or repeats', async ({ page }) => {
    test.slow()

    await signIn(page, ADMIN)
    const channel = await createChannel(page, unique('scrollback'))
    for (let i = 1; i <= 60; i++) await sendVia(page, channel.id, `history line ${i}`)

    await page.goto(`/c/${channel.slug}`)
    await expect(page.getByText('history line 60', { exact: true })).toBeVisible({ timeout: 10_000 })

    // The first page stops short of the oldest, so there is something to load.
    await expect(page.getByTestId('load-older')).toBeVisible()
    await page.getByTestId('load-older').click()

    await expect(page.getByText('history line 1', { exact: true })).toBeVisible({ timeout: 10_000 })
    const bodies = await shownMessages(page)
    expect(bodies).toHaveLength(60)
    expect(new Set(bodies).size).toBe(60)
  })
})

test.describe('channels', () => {

  test('are created, joined, left and archived from the UI', async ({ page, browser }) => {
    await signIn(page, ADMIN)

    const name = unique('uichannel')
    await page.getByLabel('New channel name').fill(name)
    await page.getByRole('button', { name: 'Create channel' }).click()
    await expect(page.getByTestId('channel-name')).toContainText(name)

    // A second person can find it and join it.
    const context = await browser.newContext()
    const joiner = await context.newPage()
    await signIn(joiner, MEMBER)
    await joiner.goto(`/c/${name}`)

    await expect(joiner.getByTestId('composer')).toHaveCount(0)
    await joiner.getByTestId('join-channel').click()
    await expect(joiner.getByTestId('composer')).toBeVisible()

    await joiner.getByTestId('leave-channel').click()
    await expect(joiner.getByTestId('composer')).toHaveCount(0)

    // Archiving closes it for writing but leaves it readable.
    await page.getByTestId('archive-channel').click()
    await expect(page.getByTestId('archived-badge')).toBeVisible()
    await expect(page.getByTestId('composer')).toHaveCount(0)

    await context.close()
  })

  test('keep a private channel out of a non-member’s sight', async ({ page, browser }) => {
    await signIn(page, ADMIN)

    const name = unique('privatechannel')
    await page.getByLabel('New channel name').fill(name)
    await page.getByLabel('Private').check()
    await page.getByRole('button', { name: 'Create channel' }).click()
    await expect(page.getByTestId('channel-name')).toContainText(name)

    const context = await browser.newContext()
    const outsider = await context.newPage()
    await signIn(outsider, MEMBER)
    await outsider.goto(`/c/${name}`)

    await expect(outsider.getByTestId('no-such-channel')).toBeVisible()
    await expect(outsider.getByTestId(`channel-${name}`)).toHaveCount(0)

    // Added by someone already inside, it appears — live, without a reload.
    await page.getByLabel('Add member by handle').fill(MEMBER.handle)
    await page.getByRole('button', { name: 'Add member' }).click()

    await expect(outsider.getByTestId(`channel-${name}`)).toBeVisible({ timeout: 10_000 })

    await context.close()
  })
})

/**
 * The bug the roadmap names outright: Cloudflare closes a WebSocket that carries no
 * traffic, so an app with no heartbeat looks fine on localhost and dies quietly in
 * production. Only meaningful against a real tunnel, so it only runs against one.
 */
test.describe('through the tunnel', () => {
  test.skip(!throughTunnel, 'needs E2E_BASE_URL pointing at a deployed tunnel')

  test('an idle socket survives longer than the tunnel’s idle timeout', async ({ page }) => {
    test.setTimeout(4 * 60_000)

    await signIn(page, ADMIN)
    await page.goto('/c/general')
    await waitForLive(page)

    // Well past Cloudflare's ~100s idle window, with nothing sent by the app itself.
    await page.waitForTimeout(150_000)

    await expect(page.getByTestId('connection')).toHaveAttribute('data-connected', 'true')

    // Still a working socket, not just a hopeful dot.
    const body = unique('after-idling')
    await say(page, body)
    await expect(page.getByText(body, { exact: true })).toBeVisible({ timeout: 5000 })
    await expect(page.locator('[data-testid="message"][data-pending="true"]')).toHaveCount(0, {
      timeout: 5000,
    })
  })
})
