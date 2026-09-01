import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  channelResponseSchema,
  messageChangesSchema,
  messageResponseSchema,
  reactedBy,
  reactionSchema,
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
const key = () => `rx${Date.now().toString(36)}-${keys++}`
const slug = () => `r-${Math.random().toString(36).slice(2, 10)}`

async function channelWith(...people: AuthedFixture[]): Promise<Channel> {
  const [owner, ...rest] = people
  if (!owner) throw new Error('need an owner')
  const res = await app.inject({
    method: 'POST',
    url: '/api/channels',
    ...owner.auth,
    payload: { slug: slug(), name: 'Reactions', kind: 'public' },
  })
  const channel = channelResponseSchema.parse(res.json()).channel
  for (const person of rest) {
    await app.inject({ method: 'POST', url: `/api/channels/${channel.id}/join`, ...person.auth })
  }
  return channel
}

async function send(who: AuthedFixture, channelId: string, body = 'react to me') {
  const res = await app.inject({
    method: 'POST',
    url: `/api/channels/${channelId}/messages`,
    ...who.auth,
    payload: { body, clientMsgId: key() },
  })
  expect(res.statusCode, res.body).toBe(200)
  return messageResponseSchema.parse(res.json()).message
}

const react = (who: AuthedFixture, messageId: string, emoji: string) =>
  app.inject({
    method: 'POST',
    url: `/api/messages/${messageId}/reactions`,
    ...who.auth,
    payload: { emoji },
  })

async function reacted(who: AuthedFixture, messageId: string, emoji: string) {
  const res = await react(who, messageId, emoji)
  expect(res.statusCode, res.body).toBe(200)
  return messageResponseSchema.parse(res.json()).message
}

describe('toggling a reaction', () => {
  it('adds it, and reacting again takes it back', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await send(author, channel.id)

    const added = await reacted(author, message.id, '👍')
    expect(added.reactions).toHaveLength(1)
    expect(added.reactions[0]?.emoji).toBe('👍')
    expect(added.reactions[0]?.count).toBe(1)

    const removed = await reacted(author, message.id, '👍')
    expect(removed.reactions).toHaveLength(0)
  })

  it('carries the reactor list, not just a count', async () => {
    const a = await signedInFixture(app, { displayName: 'Ada' })
    const b = await signedInFixture(app, { displayName: 'Grace' })
    const channel = await channelWith(a, b)
    const message = await send(a, channel.id)

    await reacted(a, message.id, '🎉')
    const both = await reacted(b, message.id, '🎉')

    expect(both.reactions[0]?.count).toBe(2)
    expect(both.reactions[0]?.reactors.map((r) => r.displayName)).toEqual(['Ada', 'Grace'])
  })

  /**
   * "Did you react" is answered by each client from the reactor list, because a message
   * event goes to everyone and cannot carry a different answer for each of them.
   */
  it('lets each viewer work out their own state from the list', async () => {
    const a = await signedInFixture(app)
    const b = await signedInFixture(app)
    const channel = await channelWith(a, b)
    const message = await send(a, channel.id)
    const withReaction = await reacted(a, message.id, '🔥')

    const reaction = withReaction.reactions[0]!
    expect(reactedBy(reaction, a.user.id)).toBe(true)
    expect(reactedBy(reaction, b.user.id)).toBe(false)
    // Nothing viewer-specific is on the wire at all.
    expect(JSON.stringify(reaction)).not.toContain('mine')
  })

  it('keeps different emoji apart', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await send(author, channel.id)

    await reacted(author, message.id, '👍')
    const two = await reacted(author, message.id, '🎉')

    expect(two.reactions.map((r) => r.emoji)).toEqual(['👍', '🎉'])
  })

  /**
   * Two taps racing may land as on or as off — whichever transaction reads the other's
   * row decides that, and either is a defensible answer to "toggle twice". What must
   * never happen is one person counted twice for one emoji, which is what the primary
   * key is for.
   */
  it('never counts one person twice, however the taps race', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await send(author, channel.id)

    const results = await Promise.all([
      react(author, message.id, '👍'),
      react(author, message.id, '👍'),
      react(author, message.id, '👍'),
    ])
    for (const res of results) expect(res.statusCode, res.body).toBe(200)

    const listed = await app.inject({
      method: 'GET',
      url: `/api/messages/${message.id}/reactions`,
      ...author.auth,
    })
    const reactions = z
      .object({ reactions: z.array(reactionSchema) })
      .parse(listed.json()).reactions

    const thumbs = reactions.find((r) => r.emoji === '👍')
    expect(thumbs?.count ?? 0).toBeLessThanOrEqual(1)
    const ids = thumbs?.reactors.map((r) => r.userId) ?? []
    expect(new Set(ids).size).toBe(ids.length)
  })
})

/**
 * The reason reactions needed no delivery mechanism of their own: they re-stamp the
 * message, so the query Phase 3 already had carries them.
 */
describe('how a reaction reaches everyone', () => {
  it('re-stamps the message so a backfill carries it', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await send(author, channel.id)

    const cursor = messageChangesSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/channels/${channel.id}/changes?since=0`,
          ...author.auth,
        })
      ).json(),
    ).latestRev

    await reacted(author, message.id, '👍')

    const caught = messageChangesSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/channels/${channel.id}/changes?since=${cursor}`,
          ...author.auth,
        })
      ).json(),
    )

    expect(caught.messages).toHaveLength(1)
    expect(caught.messages[0]?.id).toBe(message.id)
    expect(caught.messages[0]?.reactions[0]?.emoji).toBe('👍')
  })
})

describe('who may react', () => {
  it('refuses someone who has not joined the channel', async () => {
    const author = await signedInFixture(app)
    const lurker = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await send(author, channel.id)

    expect((await react(lurker, message.id, '👍')).statusCode).toBe(403)
  })

  it('refuses a message in a channel the caller cannot see, with 404', async () => {
    const author = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const res = await app.inject({
      method: 'POST',
      url: '/api/channels',
      ...author.auth,
      payload: { slug: slug(), name: 'Secret', kind: 'private' },
    })
    const channel = channelResponseSchema.parse(res.json()).channel
    const message = await send(author, channel.id)

    expect((await react(stranger, message.id, '👍')).statusCode).toBe(404)
  })

  it('refuses an archived channel', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await send(author, channel.id)
    await app.inject({ method: 'POST', url: `/api/channels/${channel.id}/archive`, ...author.auth })

    const res = await react(author, message.id, '👍')
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('channel_archived')
  })

  it('refuses a deleted message', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await send(author, channel.id)
    await app.inject({ method: 'DELETE', url: `/api/messages/${message.id}`, ...author.auth })

    expect((await react(author, message.id, '👍')).statusCode).toBe(409)
  })

  it('refuses a custom emoji that does not exist', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await send(author, channel.id)

    expect((await react(author, message.id, ':nonexistent:')).statusCode).toBe(404)
  })

  it('rejects something that is neither an emoji nor a name', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await send(author, channel.id)

    for (const bad of ['', 'x'.repeat(40), ':bad name:', 'not:an:emoji']) {
      const res = await react(author, message.id, bad)
      expect(res.statusCode, bad).toBe(400)
    }
  })
})
