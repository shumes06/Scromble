import { deflateSync } from 'node:zlib'
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test'

/**
 * Shared by the Phase 3 and Phase 4 specs.
 *
 * Note what is absent: any spoofing of `CF-Connecting-IP`. Cloudflare owns that header
 * and refuses a request that already carries one, so a spec that sets it cannot run
 * through the tunnel — and these are the specs that have to.
 */

export const throughTunnel = !!process.env.E2E_BASE_URL

/**
 * Stretches a timeout when the suite is pointed at a real tunnel.
 *
 * Only for assertions about *what* the app does, never about how fast. A page load that
 * takes four seconds through Cloudflare and one on loopback is the same correct page load,
 * and failing it over the difference would be measuring the network. The assertions that
 * are genuinely about timing — sub-second fan-out, the idle-socket window — keep their own
 * numbers and are the reason this runs through a tunnel at all.
 */
export const overNetwork = (ms: number): number => (throughTunnel ? ms * 5 : ms)

export const ADMIN = { handle: 'dev-admin', password: 'dev-admin-pw' }
export const MEMBER = { handle: 'dev-member', password: 'dev-member-pw' }

export const unique = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`

export async function signIn(page: Page, creds: { handle: string; password: string }) {
  await page.goto('/')
  await page.getByLabel('Handle').fill(creds.handle)
  await page.getByLabel('Password', { exact: true }).fill(creds.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByTestId('signed-in-as')).toBeVisible()
}

/** The socket has to be up before a fan-out assertion means anything. */
export async function waitForLive(page: Page) {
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
 * same CSRF header, same resolver.
 */
export async function apiCall<T>(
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

export async function createChannel(page: Page, name: string): Promise<{ id: string; slug: string }> {
  const res = await apiCall<ChannelBody>(page, '/api/channels', {
    method: 'POST',
    body: { slug: name, name, kind: 'public' },
  })
  expect(res.status, JSON.stringify(res.body)).toBe(201)
  return { id: res.body.channel.id, slug: res.body.channel.slug }
}

export async function joinChannel(page: Page, id: string) {
  const res = await apiCall(page, `/api/channels/${id}/join`, { method: 'POST' })
  expect(res.status).toBe(200)
}

export async function sendVia(page: Page, id: string, body: string, extra: Record<string, unknown> = {}) {
  const res = await apiCall<MessageBody>(page, `/api/channels/${id}/messages`, {
    method: 'POST',
    body: { body, clientMsgId: unique('e2e'), ...extra },
  })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body.message
}

export const editVia = (page: Page, id: string, body: string) =>
  apiCall(page, `/api/messages/${id}`, { method: 'PATCH', body: { body } })

export const deleteVia = (page: Page, id: string) =>
  apiCall(page, `/api/messages/${id}`, { method: 'DELETE' })

export async function say(page: Page, text: string) {
  await page.getByTestId('composer').fill(text)
  await page.getByTestId('composer').press('Enter')
}

export const shownMessages = (page: Page) =>
  page.getByTestId('messages').getByTestId('message-body').allInnerTexts()

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

const crc32 = (buf: Buffer): number => {
  let c = 0xffffffff
  for (const byte of buf) c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

/**
 * A genuinely decodable PNG of the given size.
 *
 * A valid header alone is enough for the server — it reads the dimensions out of IHDR
 * and never decodes anything — but the browser will not render one, and a test that
 * asserts an image is showing has to use an image that can show. So this writes real
 * IDAT and IEND chunks with real CRCs.
 */
export function pngBytes(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // truecolour RGB
  // compression, filter and interlace are all 0, which Buffer.alloc already gave us.

  // One filter byte per scanline, then three bytes a pixel.
  const raw = Buffer.alloc(height * (1 + width * 3))
  for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}


/**
 * A brand-new account, created through the only path that exists: an admin issues an
 * invite and it is claimed.
 *
 * Needed wherever a test asserts something about one person across all their tabs —
 * presence, most obviously. The two seeded accounts are shared by every test in every
 * worker, so "dev-member closed their tab" is never true while another test is signed in
 * as them, and asserting it would be asserting a race.
 */
export async function createMember(
  adminPage: Page,
  browser: Browser,
): Promise<{ page: Page; context: BrowserContext; handle: string; displayName: string }> {
  const invite = await apiCall<{ url: string }>(adminPage, '/api/admin/invites', {
    method: 'POST',
  })
  expect(invite.status, JSON.stringify(invite.body)).toBe(200)

  const handle = unique('e2euser').replace(/-/g, '')
  const displayName = `E2E ${handle.slice(-6)}`

  const context = await browser.newContext()
  const page = await context.newPage()

  await page.goto(new URL(invite.body.url).pathname)
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Display name').fill(displayName)
  await page.getByLabel('Password', { exact: true }).fill('a-long-enough-password')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByTestId('signed-in-as')).toContainText(displayName)

  return { page, context, handle, displayName }
}
