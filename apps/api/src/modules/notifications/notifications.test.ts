import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import {
  channelResponseSchema,
  messageResponseSchema,
  type Channel,
  type PushPayload,
} from '@scromble/shared'
import { buildApp } from '../../app.js'
import { testEnv } from '../../testing.js'
import { signedInFixture, type AuthedFixture } from '../auth/fixtures.js'
import type { PushResult, PushSender, PushTarget } from '../../lib/push.js'

/**
 * Records what would have been sent. Whether a notification *should* go out is the
 * interesting part, and it is decided by mute, mentions and presence — none of which
 * needs a real push service. Encryption and delivery are web-push's problem.
 */
class RecordingPushSender implements PushSender {
  readonly publicKey = 'test-public-key'
  sent: Array<{ endpoint: string; payload: PushPayload }> = []
  gone = new Set<string>()

  async send(target: PushTarget, payload: PushPayload): Promise<PushResult> {
    if (this.gone.has(target.endpoint)) return { ok: false, gone: true, error: 'gone' }
    this.sent.push({ endpoint: target.endpoint, payload })
    return { ok: true }
  }
}

let app: FastifyInstance
let push: RecordingPushSender

beforeAll(async () => {
  push = new RecordingPushSender()
  app = buildApp(testEnv(), { push })
  await app.ready()
})
afterAll(async () => await app.close())
beforeEach(() => {
  push.sent = []
})

let keys = 0
const key = () => `nt${Date.now().toString(36)}-${keys++}`
const slug = () => `n-${Math.random().toString(36).slice(2, 10)}`

async function channelWith(...people: AuthedFixture[]): Promise<Channel> {
  const [owner, ...rest] = people
  if (!owner) throw new Error('need an owner')
  const res = await app.inject({
    method: 'POST',
    url: '/api/channels',
    ...owner.auth,
    payload: { slug: slug(), name: 'Notifications', kind: 'public' },
  })
  const channel = channelResponseSchema.parse(res.json()).channel
  for (const person of rest) {
    await app.inject({ method: 'POST', url: `/api/channels/${channel.id}/join`, ...person.auth })
  }
  return channel
}

async function subscribe(who: AuthedFixture): Promise<string> {
  const endpoint = `https://push.example.com/${key()}`
  const res = await app.inject({
    method: 'POST',
    url: '/api/push/subscribe',
    ...who.auth,
    payload: { endpoint, keys: { p256dh: 'a-public-key', auth: 'an-auth-secret' } },
  })
  expect(res.statusCode).toBe(204)
  return endpoint
}

/**
 * Sends through the real route and then waits for the dispatch it started. Notifying is
 * deliberately not awaited by the request, so the test waits on the same thing a
 * shutdown does rather than reaching past the route and dispatching a second time.
 */
async function say(who: AuthedFixture, channelId: string, body: string) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/channels/${channelId}/messages`,
    ...who.auth,
    payload: { body, clientMsgId: key() },
  })
  expect(res.statusCode, res.body).toBe(200)
  await app.background.drain()
  return messageResponseSchema.parse(res.json()).message
}

const channelFor = async (who: AuthedFixture, id: string): Promise<Channel> =>
  channelResponseSchema.parse(
    (await app.inject({ method: 'GET', url: `/api/channels/${id}`, ...who.auth })).json(),
  ).channel

const mute = (who: AuthedFixture, id: string, muted: boolean) =>
  app.inject({ method: 'POST', url: `/api/channels/${id}/mute`, ...who.auth, payload: { muted } })


describe('push subscriptions', () => {
  it('offers its public key so the client knows push is available', async () => {
    const who = await signedInFixture(app)
    const res = await app.inject({ method: 'GET', url: '/api/push/config', ...who.auth })

    expect(res.statusCode).toBe(200)
    expect(res.json().publicKey).toBe('test-public-key')
  })

  /** The endpoint is the identity: re-subscribing must not accumulate dead addresses. */
  it('replaces a subscription for the same endpoint rather than adding one', async () => {
    const who = await signedInFixture(app)
    const author = await signedInFixture(app)
    const channel = await channelWith(author, who)
    const endpoint = `https://push.example.com/${key()}`

    for (const auth of ['first-secret', 'second-secret']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/push/subscribe',
        ...who.auth,
        payload: { endpoint, keys: { p256dh: 'a-public-key', auth } },
      })
      expect(res.statusCode).toBe(204)
    }

    await say(author, channel.id, `@${who.user.handle} hello`)

    expect(push.sent.filter((s) => s.endpoint === endpoint)).toHaveLength(1)
  })

  it('stops pushing once unsubscribed', async () => {
    const author = await signedInFixture(app)
    const who = await signedInFixture(app)
    const channel = await channelWith(author, who)
    const endpoint = await subscribe(who)

    await app.inject({
      method: 'POST',
      url: '/api/push/unsubscribe',
      ...who.auth,
      payload: { endpoint },
    })
    await say(author, channel.id, `@${who.user.handle} still there?`)

    expect(push.sent).toHaveLength(0)
  })

  /** An endpoint the browser has thrown away must not be pushed to forever. */
  it('forgets an endpoint the push service says is gone', async () => {
    const author = await signedInFixture(app)
    const who = await signedInFixture(app)
    const channel = await channelWith(author, who)
    const endpoint = await subscribe(who)
    push.gone.add(endpoint)

    await say(author, channel.id, `@${who.user.handle} first`)
    push.gone.delete(endpoint)
    push.sent = []

    // The row is gone, so a later message finds nothing to push to.
    await say(author, channel.id, `@${who.user.handle} second`)
    expect(push.sent).toHaveLength(0)
  })
})

/**
 * The phase's acceptance criterion, stated as a test: an @mention in a muted channel
 * still produces a badge and a push.
 */
describe('a mention in a muted channel', () => {
  it('still badges and still pushes', async () => {
    const author = await signedInFixture(app)
    const target = await signedInFixture(app)
    const channel = await channelWith(author, target)
    await subscribe(target)

    const muted = await mute(target, channel.id, true)
    expect(muted.statusCode).toBe(200)
    expect(channelResponseSchema.parse(muted.json()).channel.muted).toBe(true)

    // An ordinary message is silenced by the mute, and badges nothing they must act on.
    await say(author, channel.id, 'just chatting')
    expect(push.sent).toHaveLength(0)
    expect((await channelFor(target, channel.id)).mentionCount).toBe(0)

    // Being named is a different thing, and the mute does not cover it.
    await say(author, channel.id, `@${target.user.handle} could you look at this?`)

    const after = await channelFor(target, channel.id)
    expect(after.muted, 'still muted').toBe(true)
    expect(after.mentionCount, 'the badge').toBe(1)

    expect(push.sent, 'the push').toHaveLength(1)
    expect(push.sent[0]?.payload.body).toContain('could you look at this?')
    expect(push.sent[0]?.payload.title).toContain('mentioned you')
    expect(push.sent[0]?.payload.channelSlug).toBe(channel.slug)
  })

  it('badges and pushes for @channel and @here too', async () => {
    for (const mention of ['@channel', '@here'] as const) {
      const author = await signedInFixture(app)
      const target = await signedInFixture(app)
      const channel = await channelWith(author, target)
      await subscribe(target)
      await mute(target, channel.id, true)
      push.sent = []

      // @here resolves against who is online, so this one has to be present for it.
      app.presence.heartbeat(target.user.id, `test:${target.user.id}`, 'online')

      await say(author, channel.id, `${mention} everyone look`)

      expect((await channelFor(target, channel.id)).mentionCount, mention).toBe(1)
      expect(push.sent, mention).toHaveLength(1)

      app.presence.dropSocket(`test:${target.user.id}`)
    }
  })

  it('leaves an unmuted channel notifying normally', async () => {
    const author = await signedInFixture(app)
    const target = await signedInFixture(app)
    const channel = await channelWith(author, target)
    await subscribe(target)

    await say(author, channel.id, 'just chatting')

    expect(push.sent).toHaveLength(1)
    expect(push.sent[0]?.payload.title).not.toContain('mentioned')
  })
})

describe('who a push reaches', () => {
  it('never the author', async () => {
    const author = await signedInFixture(app)
    const other = await signedInFixture(app)
    const channel = await channelWith(author, other)
    await subscribe(author)

    await say(author, channel.id, `@${author.user.handle} note to self`)
    expect(push.sent).toHaveLength(0)
  })

  it('not somebody who is already looking at it', async () => {
    const author = await signedInFixture(app)
    const watcher = await signedInFixture(app)
    const channel = await channelWith(author, watcher)
    await subscribe(watcher)
    app.presence.heartbeat(watcher.user.id, `test:${watcher.user.id}`, 'online')

    await say(author, channel.id, 'ordinary traffic')
    expect(push.sent).toHaveLength(0)

    // But being named interrupts them anyway.
    await say(author, channel.id, `@${watcher.user.handle} this one is for you`)
    expect(push.sent).toHaveLength(1)

    app.presence.dropSocket(`test:${watcher.user.id}`)
  })

  it('reaches a DM recipient without anybody having to be named', async () => {
    const author = await signedInFixture(app)
    const other = await signedInFixture(app)
    await subscribe(other)

    const dm = channelResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/dms',
          ...author.auth,
          payload: { handles: [other.user.handle] },
        })
      ).json(),
    ).channel

    await say(author, dm.id, 'a quiet word')

    expect(push.sent).toHaveLength(1)
    expect(push.sent[0]?.payload.title).toBe(author.user.displayName)
  })

  it('not somebody who was never in the channel', async () => {
    const author = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const channel = await channelWith(author)
    await subscribe(stranger)

    // Naming somebody who cannot see the channel notifies nobody: the mention resolves
    // only against members.
    await say(author, channel.id, `@${stranger.user.handle} hello?`)
    expect(push.sent).toHaveLength(0)
  })

  it('nobody at all when the deployment has no keys', async () => {
    const quiet = buildApp(testEnv())
    await quiet.ready()
    try {
      const res = await quiet.inject({
        method: 'GET',
        url: '/api/push/config',
        ...(await signedInFixture(quiet)).auth,
      })
      expect(res.json().publicKey).toBeNull()
    } finally {
      await quiet.close()
    }
  })
})
