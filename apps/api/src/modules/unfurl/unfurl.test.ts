import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { channelResponseSchema, messageResponseSchema } from '@scromble/shared'
import { buildApp } from '../../app.js'
import { testEnv } from '../../testing.js'
import { messageUnfurls } from '../../db/schema.js'
import { signedInFixture, type AuthedFixture } from '../auth/fixtures.js'
import { loadMessage } from '../messages/service.js'
import { extractMetadata, firstLinkIn } from './metadata.js'
import { unfurlMessage } from './service.js'

let app: FastifyInstance
let site: http.Server
let siteUrl: string

beforeAll(async () => {
  app = buildApp(testEnv())
  await app.ready()

  site = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    if (req.url === '/bare') return res.end('<html><body>nothing to see</body></html>')
    res.end(`<html><head>
      <title>Fallback Title</title>
      <meta property="og:title" content="The Open Graph Title" />
      <meta property="og:description" content="A description &amp; an ampersand" />
      <meta property="og:image" content="/preview.png" />
      <meta property="og:site_name" content="Example" />
    </head><body>hello</body></html>`)
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r))
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
})

afterAll(async () => {
  await app.close()
  await new Promise<void>((r) => site.close(() => r()))
})

let keys = 0
const key = () => `un${Date.now().toString(36)}-${keys++}`

/**
 * Bodies here deliberately carry no link. Sending one through the route kicks off the
 * automatic unfurl, which claims the row — correctly, since a message is fetched at
 * most once — and would then make the explicit call below a no-op.
 */
async function messageWith(body: string): Promise<{ id: string; channelId: string; who: AuthedFixture }> {
  const who = await signedInFixture(app)
  const created = await app.inject({
    method: 'POST',
    url: '/api/channels',
    ...who.auth,
    payload: { slug: `un-${Math.random().toString(36).slice(2, 10)}`, name: 'Links', kind: 'public' },
  })
  const channel = channelResponseSchema.parse(created.json()).channel

  const res = await app.inject({
    method: 'POST',
    url: `/api/channels/${channel.id}/messages`,
    ...who.auth,
    payload: { body, clientMsgId: key() },
  })
  const message = messageResponseSchema.parse(res.json()).message
  return { id: message.id, channelId: channel.id, who }
}

describe('finding the link', () => {
  it('takes the first http(s) URL and leaves punctuation behind', () => {
    expect(firstLinkIn('see https://example.com/a for more')).toBe('https://example.com/a')
    expect(firstLinkIn('go to https://example.com.')).toBe('https://example.com/')
    expect(firstLinkIn('[the docs](https://example.com/x)')).toBe('https://example.com/x')
  })

  it('finds nothing where there is nothing to find', () => {
    expect(firstLinkIn('no links here')).toBeNull()
    expect(firstLinkIn('ftp://example.com/file')).toBeNull()
    expect(firstLinkIn('')).toBeNull()
  })
})

describe('reading a page', () => {
  it('prefers Open Graph, decodes entities and resolves a relative image', () => {
    const meta = extractMetadata({
      url: 'https://example.com/article',
      contentType: 'text/html',
      truncated: false,
      body: `<head>
        <title>Fallback</title>
        <meta property="og:title" content="Real Title">
        <meta property="og:description" content="Tom &amp; Jerry">
        <meta property="og:image" content="/img/hero.png">
      </head>`,
    })

    expect(meta.title).toBe('Real Title')
    expect(meta.description).toBe('Tom & Jerry')
    expect(meta.imageUrl).toBe('https://example.com/img/hero.png')
  })

  it('falls back to the title tag when there is no Open Graph', () => {
    const meta = extractMetadata({
      url: 'https://example.com/',
      contentType: 'text/html',
      truncated: false,
      body: '<head><title>  Just   A Title </title></head>',
    })
    expect(meta.title).toBe('Just A Title')
  })

  /** The preview image is loaded by the viewer's browser, so its scheme matters. */
  it('refuses a preview image that is not plain http(s)', () => {
    for (const image of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>']) {
      const meta = extractMetadata({
        url: 'https://example.com/',
        contentType: 'text/html',
        truncated: false,
        body: `<head><meta property="og:image" content="${image}"></head>`,
      })
      expect(meta.imageUrl, image).toBeNull()
    }
  })
})

describe('unfurling a message', () => {
  it('stores the preview and re-stamps the message so everyone sees it', async () => {
    const { id, channelId } = await messageWith('a message with the link elsewhere')
    const before = await loadMessage(app.db, id)

    // The address policy is stood down because a test can only bind loopback, which is
    // exactly what the real policy exists to refuse. The tests in ssrf.test.ts prove
    // that policy is the one in force when nobody passes this.
    await unfurlMessage(app.db, app.bus, id, `${siteUrl}/`, { isAddressBlocked: () => false })

    const after = await loadMessage(app.db, id)
    expect(after?.unfurl?.title).toBe('The Open Graph Title')
    expect(after?.unfurl?.description).toBe('A description & an ampersand')
    expect(after?.unfurl?.siteName).toBe('Example')

    // Re-stamped, so a client that was away learns about it from the ordinary backfill.
    expect(after!.rev).toBeGreaterThan(before!.rev)
    expect(after?.channelId).toBe(channelId)
  })

  it('does not unfurl a page with nothing worth showing', async () => {
    const { id } = await messageWith('a message whose page says nothing')

    await unfurlMessage(app.db, app.bus, id, `${siteUrl}/bare`, { isAddressBlocked: () => false })

    const after = await loadMessage(app.db, id)
    expect(after?.unfurl).toBeNull()
    // The attempt is recorded so it is not made again on every restart.
    const [row] = await app.db
      .select()
      .from(messageUnfurls)
      .where(eq(messageUnfurls.messageId, id))
    expect(row?.failedAt).not.toBeNull()
  })

  it('fetches a given message at most once', async () => {
    const { id } = await messageWith('a message unfurled twice on purpose')
    const permissive = { isAddressBlocked: () => false }

    await unfurlMessage(app.db, app.bus, id, `${siteUrl}/`, permissive)
    const first = await loadMessage(app.db, id)

    // The second call finds the row already claimed and does nothing at all.
    await unfurlMessage(app.db, app.bus, id, `${siteUrl}/`, permissive)
    const second = await loadMessage(app.db, id)

    expect(second!.rev).toBe(first!.rev)
  })

  /**
   * Security invariant 9, end to end: with the real policy in force, a link that points
   * inside the network produces no preview and leaves a recorded failure.
   */
  it('refuses a link that points into the network, and says nothing about it', async () => {
    const { id } = await messageWith('a message pointing somewhere it should not')

    await expect(
      unfurlMessage(app.db, app.bus, id, 'http://169.254.169.254/latest/meta-data/'),
    ).rejects.toThrow()

    const after = await loadMessage(app.db, id)
    expect(after?.unfurl).toBeNull()
  })

  it('leaves a message with no link alone', async () => {
    const { id } = await messageWith('just some words')
    const before = await loadMessage(app.db, id)

    const [row] = await app.db
      .select()
      .from(messageUnfurls)
      .where(eq(messageUnfurls.messageId, id))

    expect(row).toBeUndefined()
    expect(before?.unfurl).toBeNull()
  })
})
