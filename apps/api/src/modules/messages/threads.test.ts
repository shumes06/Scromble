import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import {
  channelResponseSchema,
  messageChangesSchema,
  messagePageSchema,
  messageResponseSchema,
  threadResponseSchema,
  type Channel,
} from '@scromble/shared'
import { buildApp } from '../../app.js'
import { testEnv } from '../../testing.js'
import { signedInFixture, type AuthedFixture } from '../auth/fixtures.js'

let app: FastifyInstance

beforeAll(async () => {
  app = buildApp(testEnv())
  await app.ready()
})
afterAll(async () => await app.close())

let keys = 0
const key = () => `th${Date.now().toString(36)}-${keys++}`
const slug = () => `t-${Math.random().toString(36).slice(2, 10)}`

async function channelWith(...people: AuthedFixture[]): Promise<Channel> {
  const [owner, ...rest] = people
  if (!owner) throw new Error('need an owner')
  const res = await app.inject({
    method: 'POST',
    url: '/api/channels',
    ...owner.auth,
    payload: { slug: slug(), name: 'Threads', kind: 'public' },
  })
  const channel = channelResponseSchema.parse(res.json()).channel
  for (const person of rest) {
    await app.inject({ method: 'POST', url: `/api/channels/${channel.id}/join`, ...person.auth })
  }
  return channel
}

async function send(
  who: AuthedFixture,
  channelId: string,
  body: string,
  extra: Record<string, unknown> = {},
) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/channels/${channelId}/messages`,
    ...who.auth,
    payload: { body, clientMsgId: key(), ...extra },
  })
  expect(res.statusCode, res.body).toBe(200)
  return messageResponseSchema.parse(res.json()).message
}

const scrollback = async (who: AuthedFixture, channelId: string) =>
  messagePageSchema.parse(
    (
      await app.inject({
        method: 'GET',
        url: `/api/channels/${channelId}/messages?limit=100`,
        ...who.auth,
      })
    ).json(),
  )

const thread = async (who: AuthedFixture, parentId: string) =>
  app.inject({ method: 'GET', url: `/api/messages/${parentId}/thread`, ...who.auth })

describe('thread replies', () => {
  it('hangs off the parent and does not appear in the channel', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const parent = await send(author, channel.id, 'the original message')
    const reply = await send(author, channel.id, 'a reply', { parentId: parent.id })

    expect(reply.parentId).toBe(parent.id)
    expect(reply.alsoSendToChannel).toBe(false)

    // The channel shows the parent only; the reply belongs to the thread.
    const page = await scrollback(author, channel.id)
    expect(page.messages.map((m) => m.id)).toEqual([parent.id])
    expect(page.messages[0]?.replyCount).toBe(1)
  })

  it('appears in the channel too when the author asks for it', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const parent = await send(author, channel.id, 'the original')
    const echoed = await send(author, channel.id, 'everyone should see this', {
      parentId: parent.id,
      alsoSendToChannel: true,
    })

    const page = await scrollback(author, channel.id)
    expect(page.messages.map((m) => m.id)).toEqual([parent.id, echoed.id])
    expect(page.messages[1]?.parentId).toBe(parent.id)
  })

  it('is listed by the thread route, oldest first', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const parent = await send(author, channel.id, 'question?')
    await send(author, channel.id, 'first', { parentId: parent.id })
    await send(author, channel.id, 'second', { parentId: parent.id })

    const res = await thread(author, parent.id)
    expect(res.statusCode).toBe(200)
    const body = threadResponseSchema.parse(res.json())

    expect(body.parent.id).toBe(parent.id)
    expect(body.replies.map((m) => m.body)).toEqual(['first', 'second'])
    expect(body.parent.replyCount).toBe(2)
  })

  /**
   * The property the whole phase leans on: a reply changes how the parent renders, so
   * the parent is re-stamped and a client that was away learns the count changed from
   * exactly the same query it already used for edits and deletions.
   */
  it('re-stamps the parent so a backfill carries the new count', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const parent = await send(author, channel.id, 'the original')

    const cursor = messageChangesSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/channels/${channel.id}/changes?since=0`,
          ...author.auth,
        })
      ).json(),
    ).latestRev

    await send(author, channel.id, 'a reply', { parentId: parent.id })

    const caught = messageChangesSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/channels/${channel.id}/changes?since=${cursor}`,
          ...author.auth,
        })
      ).json(),
    )

    const refreshed = caught.messages.find((m) => m.id === parent.id)
    expect(refreshed, 'the parent should have been re-sent').toBeDefined()
    expect(refreshed?.replyCount).toBe(1)
    // And the reply itself travels, even though it is not in the channel view.
    expect(caught.messages.some((m) => m.parentId === parent.id)).toBe(true)
  })

  it('counts only the replies that are still there', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const parent = await send(author, channel.id, 'the original')
    const reply = await send(author, channel.id, 'oops', { parentId: parent.id })

    await app.inject({ method: 'DELETE', url: `/api/messages/${reply.id}`, ...author.auth })

    const body = threadResponseSchema.parse((await thread(author, parent.id)).json())
    expect(body.parent.replyCount).toBe(0)
    // The reply is still in the thread, showing as deleted — history keeps its shape.
    expect(body.replies).toHaveLength(1)
    expect(body.replies[0]?.body).toBeNull()
  })

  /** One level. A tree would make every reply count a traversal. */
  it('refuses a reply to a reply', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const parent = await send(author, channel.id, 'the original')
    const reply = await send(author, channel.id, 'a reply', { parentId: parent.id })

    const res = await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/messages`,
      ...author.auth,
      payload: { body: 'nested', clientMsgId: key(), parentId: reply.id },
    })

    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('not_a_thread_parent')
  })

  it('refuses a parent in another channel', async () => {
    const author = await signedInFixture(app)
    const here = await channelWith(author)
    const there = await channelWith(author)
    const parent = await send(author, there.id, 'over there')

    const res = await app.inject({
      method: 'POST',
      url: `/api/channels/${here.id}/messages`,
      ...author.auth,
      payload: { body: 'confused', clientMsgId: key(), parentId: parent.id },
    })
    expect(res.statusCode).toBe(404)
  })

  it('refuses "also send to channel" without a thread to send from', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)

    const res = await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/messages`,
      ...author.auth,
      payload: { body: 'nowhere to echo', clientMsgId: key(), alsoSendToChannel: true },
    })
    expect(res.statusCode).toBe(400)
  })

  it('refuses a thread in a channel the caller cannot read', async () => {
    const author = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const res = await app.inject({
      method: 'POST',
      url: '/api/channels',
      ...author.auth,
      payload: { slug: slug(), name: 'Secret', kind: 'private' },
    })
    const channel = channelResponseSchema.parse(res.json()).channel
    const parent = await send(author, channel.id, 'private thought')

    expect((await thread(stranger, parent.id)).statusCode).toBe(404)
  })

  it('refuses an empty message with nothing attached', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)

    const res = await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/messages`,
      ...author.auth,
      payload: { body: '   ', clientMsgId: key() },
    })
    expect(res.statusCode).toBe(400)
  })
})
