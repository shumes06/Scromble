import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import {
  channelResponseSchema,
  hasUnread,
  messageResponseSchema,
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
const key = () => `ur${Date.now().toString(36)}-${keys++}`
const slug = () => `ur-${Math.random().toString(36).slice(2, 10)}`

async function channelWith(...people: AuthedFixture[]): Promise<Channel> {
  const [owner, ...rest] = people
  if (!owner) throw new Error('need an owner')
  const res = await app.inject({
    method: 'POST',
    url: '/api/channels',
    ...owner.auth,
    payload: { slug: slug(), name: 'Unread', kind: 'public' },
  })
  const channel = channelResponseSchema.parse(res.json()).channel
  for (const person of rest) {
    await app.inject({ method: 'POST', url: `/api/channels/${channel.id}/join`, ...person.auth })
  }
  return channel
}

async function send(who: AuthedFixture, channelId: string, body: string, extra = {}) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/channels/${channelId}/messages`,
    ...who.auth,
    payload: { body, clientMsgId: key(), ...extra },
  })
  expect(res.statusCode, res.body).toBe(200)
  return messageResponseSchema.parse(res.json()).message
}

const channelFor = async (who: AuthedFixture, id: string): Promise<Channel> =>
  channelResponseSchema.parse(
    (await app.inject({ method: 'GET', url: `/api/channels/${id}`, ...who.auth })).json(),
  ).channel

const markRead = (who: AuthedFixture, id: string, messageId: string) =>
  app.inject({
    method: 'POST',
    url: `/api/channels/${id}/read`,
    ...who.auth,
    payload: { messageId },
  })

/**
 * Every count here is derived from `channel_members.last_read_message_id` and nothing
 * else. There is no counter column to fall out of step, which is the one rule CLAUDE.md
 * states outright about unread state.
 */
describe('unread counts', () => {
  it('counts what somebody else said since you last read', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    expect((await channelFor(reader, channel.id)).unreadCount).toBe(0)

    await send(author, channel.id, 'one')
    await send(author, channel.id, 'two')

    expect((await channelFor(reader, channel.id)).unreadCount).toBe(2)
  })

  it('never counts your own messages', async () => {
    const reader = await signedInFixture(app)
    const channel = await channelWith(reader)

    await send(reader, channel.id, 'talking to myself')

    expect((await channelFor(reader, channel.id)).unreadCount).toBe(0)
  })

  it('clears when the cursor moves to the newest message', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    await send(author, channel.id, 'one')
    const latest = await send(author, channel.id, 'two')

    const res = await markRead(reader, channel.id, latest.id)
    expect(res.statusCode).toBe(200)
    expect(channelResponseSchema.parse(res.json()).channel.unreadCount).toBe(0)
  })

  it('leaves the newer ones counted when the cursor moves partway', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    const first = await send(author, channel.id, 'one')
    await send(author, channel.id, 'two')
    await send(author, channel.id, 'three')

    await markRead(reader, channel.id, first.id)
    expect((await channelFor(reader, channel.id)).unreadCount).toBe(2)
  })

  /**
   * Two tabs would otherwise fight, and the stale one would un-read messages the other
   * had already shown.
   */
  it('never moves the cursor backwards', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    const first = await send(author, channel.id, 'one')
    const second = await send(author, channel.id, 'two')

    await markRead(reader, channel.id, second.id)
    await markRead(reader, channel.id, first.id)

    expect((await channelFor(reader, channel.id)).unreadCount).toBe(0)
  })

  it('stops counting a message that was deleted', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    const message = await send(author, channel.id, 'never mind')
    expect((await channelFor(reader, channel.id)).unreadCount).toBe(1)

    await app.inject({ method: 'DELETE', url: `/api/messages/${message.id}`, ...author.auth })
    expect((await channelFor(reader, channel.id)).unreadCount).toBe(0)
  })

  /**
   * The cursor marks a position in the channel, so counting things it cannot advance past
   * would make a badge nobody could clear. A reply that lives only inside a thread does
   * not badge its channel; an echoed one does, because it is in the channel.
   */
  it('counts a thread reply only when it was echoed to the channel', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)
    const parent = await send(author, channel.id, 'the original')
    await markRead(reader, channel.id, parent.id)

    await send(author, channel.id, 'quiet reply', { parentId: parent.id })
    expect((await channelFor(reader, channel.id)).unreadCount).toBe(0)

    await send(author, channel.id, 'loud reply', { parentId: parent.id, alsoSendToChannel: true })
    expect((await channelFor(reader, channel.id)).unreadCount).toBe(1)
  })

  it('refuses a message from a different channel as a cursor', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const here = await channelWith(reader, author)
    const there = await channelWith(author)
    const elsewhere = await send(author, there.id, 'over there')

    expect((await markRead(reader, here.id, elsewhere.id)).statusCode).toBe(404)
  })

  it('refuses somebody who has not joined', async () => {
    const author = await signedInFixture(app)
    const lurker = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await send(author, channel.id, 'hello')

    expect((await markRead(lurker, channel.id, message.id)).statusCode).toBe(403)
  })
})

describe('mention counts', () => {
  it('counts only the unread messages that named you', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    await send(author, channel.id, 'ordinary')
    await send(author, channel.id, `@${reader.user.handle} look at this`)

    const channelState = await channelFor(reader, channel.id)
    expect(channelState.unreadCount).toBe(2)
    expect(channelState.mentionCount).toBe(1)
  })

  it('counts a message that names you twice only once', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    await send(author, channel.id, `@${reader.user.handle} and again @${reader.user.handle}`)
    expect((await channelFor(reader, channel.id)).mentionCount).toBe(1)
  })

  /** A message that says both must not count twice for the same person. */
  it('counts a message with both @channel and your handle only once', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    await send(author, channel.id, `@channel and especially @${reader.user.handle}`)
    expect((await channelFor(reader, channel.id)).mentionCount).toBe(1)
  })

  it('counts @channel for everyone but the author', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    await send(author, channel.id, '@channel listen up')

    expect((await channelFor(reader, channel.id)).mentionCount).toBe(1)
    expect((await channelFor(author, channel.id)).mentionCount).toBe(0)
  })

  it('does not count somebody else being named', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const other = await signedInFixture(app)
    const channel = await channelWith(reader, author, other)

    await send(author, channel.id, `@${other.user.handle} over to you`)
    expect((await channelFor(reader, channel.id)).mentionCount).toBe(0)
  })

  it('clears with the read cursor, like anything else unread', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    const message = await send(author, channel.id, `@${reader.user.handle} hello`)
    await markRead(reader, channel.id, message.id)

    expect((await channelFor(reader, channel.id)).mentionCount).toBe(0)
  })

  /** An edit that adds a name has to notify that person; one that removes it must stop. */
  it('follows an edit that adds or removes a name', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    const message = await send(author, channel.id, 'nothing to see')
    expect((await channelFor(reader, channel.id)).mentionCount).toBe(0)

    const edit = (body: string) =>
      app.inject({
        method: 'PATCH',
        url: `/api/messages/${message.id}`,
        ...author.auth,
        payload: { body },
      })

    await edit(`actually @${reader.user.handle} this is for you`)
    expect((await channelFor(reader, channel.id)).mentionCount).toBe(1)

    await edit('never mind')
    expect((await channelFor(reader, channel.id)).mentionCount).toBe(0)
  })

  it('does not count a mention inside code', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    await send(author, channel.id, `type \`@${reader.user.handle}\` to reach them`)
    expect((await channelFor(reader, channel.id)).mentionCount).toBe(0)
  })
})

/** Muting changes what is worth showing in bold, and never what the numbers are. */
describe('what a mute does to the badges', () => {
  it('leaves both counts alone', async () => {
    const reader = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(reader, author)

    await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/mute`,
      ...reader.auth,
      payload: { muted: true },
    })
    await send(author, channel.id, 'ordinary')
    await send(author, channel.id, `@${reader.user.handle} but this one is for you`)

    const muted = await channelFor(reader, channel.id)
    expect(muted.muted).toBe(true)
    expect(muted.unreadCount).toBe(2)
    expect(muted.mentionCount).toBe(1)
  })

  it('decides only whether the channel reads as unread', async () => {
    const ordinary = { unreadCount: 3, mentionCount: 0, muted: false } as Channel
    const muted = { unreadCount: 3, mentionCount: 0, muted: true } as Channel
    const mutedButNamed = { unreadCount: 3, mentionCount: 1, muted: true } as Channel

    expect(hasUnread(ordinary)).toBe(true)
    expect(hasUnread(muted)).toBe(false)
    // The case the acceptance criterion is about.
    expect(hasUnread(mutedButNamed)).toBe(true)
  })
})
