import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import {
  channelLabel,
  channelListResponseSchema,
  channelResponseSchema,
  messagePageSchema,
  messageResponseSchema,
} from '@scromble/shared'
import { buildApp } from '../../app.js'
import { testEnv } from '../../testing.js'
import { createUserFixture, signedInFixture, type AuthedFixture } from '../auth/fixtures.js'
import { dmKeyFor } from './service.js'

let app: FastifyInstance

beforeAll(async () => {
  app = buildApp(testEnv())
  await app.ready()
})
afterAll(async () => await app.close())

let keys = 0
const key = () => `dm${Date.now().toString(36)}-${keys++}`

const openDm = (who: AuthedFixture, ...handles: string[]) =>
  app.inject({ method: 'POST', url: '/api/dms', ...who.auth, payload: { handles } })

async function opened(who: AuthedFixture, ...handles: string[]) {
  const res = await openDm(who, ...handles)
  expect(res.statusCode, res.body).toBe(200)
  return channelResponseSchema.parse(res.json()).channel
}

const send = (who: AuthedFixture, channelId: string, body: string) =>
  app.inject({
    method: 'POST',
    url: `/api/channels/${channelId}/messages`,
    ...who.auth,
    payload: { body, clientMsgId: key() },
  })

describe('the DM key', () => {
  /** "Ada and Grace" and "Grace and Ada" are one conversation; the key has to say so. */
  it('does not depend on the order the people were named', () => {
    expect(dmKeyFor(['b', 'a'])).toBe(dmKeyFor(['a', 'b']))
    expect(dmKeyFor(['c', 'a', 'b'])).toBe(dmKeyFor(['a', 'b', 'c']))
  })

  it('ignores a repeat', () => {
    expect(dmKeyFor(['a', 'b', 'a'])).toBe(dmKeyFor(['a', 'b']))
  })

  it('tells different groups apart', () => {
    expect(dmKeyFor(['a', 'b'])).not.toBe(dmKeyFor(['a', 'b', 'c']))
  })
})

describe('opening a DM', () => {
  it('creates a two-person conversation with both people in it', async () => {
    const ada = await signedInFixture(app, { displayName: 'Ada' })
    const grace = await signedInFixture(app, { displayName: 'Grace' })

    const dm = await opened(ada, grace.user.handle)

    expect(dm.kind).toBe('dm')
    expect(dm.joined).toBe(true)
    expect(dm.memberCount).toBe(2)
    expect(dm.dmMembers?.map((m) => m.displayName).sort()).toEqual(['Ada', 'Grace'])
  })

  /**
   * The property the unique index exists for. Opening the same conversation twice must
   * land in the same place, or its history splits and each half looks like the whole.
   */
  it('returns the same conversation however many times it is opened', async () => {
    const ada = await signedInFixture(app)
    const grace = await signedInFixture(app)

    const first = await opened(ada, grace.user.handle)
    const again = await opened(ada, grace.user.handle)
    // And from the other side, which is the same conversation seen from elsewhere.
    const fromGrace = await opened(grace, ada.user.handle)

    expect(again.id).toBe(first.id)
    expect(fromGrace.id).toBe(first.id)
  })

  it('holds when two people open it at the same moment', async () => {
    const ada = await signedInFixture(app)
    const grace = await signedInFixture(app)

    const results = await Promise.all([
      openDm(ada, grace.user.handle),
      openDm(grace, ada.user.handle),
      openDm(ada, grace.user.handle),
    ])
    for (const res of results) expect(res.statusCode, res.body).toBe(200)

    const ids = results.map((r) => channelResponseSchema.parse(r.json()).channel.id)
    expect(new Set(ids).size).toBe(1)
  })

  it('creates a group DM for three or more, and keeps it distinct from the pair', async () => {
    const ada = await signedInFixture(app)
    const grace = await signedInFixture(app)
    const alan = await signedInFixture(app)

    const pair = await opened(ada, grace.user.handle)
    const group = await opened(ada, grace.user.handle, alan.user.handle)

    expect(group.kind).toBe('group_dm')
    expect(group.memberCount).toBe(3)
    expect(group.id).not.toBe(pair.id)
  })

  it('lets you open one with yourself, for notes', async () => {
    const ada = await signedInFixture(app)
    const dm = await opened(ada, ada.user.handle)

    expect(dm.memberCount).toBe(1)
    expect(channelLabel(dm, ada.user.id)).toBe('you')
  })

  it('refuses an unknown handle without saying which', async () => {
    const ada = await signedInFixture(app)
    const res = await openDm(ada, `nobody${Date.now().toString(36)}`)

    expect(res.statusCode).toBe(404)
    expect(res.json().error.message).toBe('No such user')
  })

  it('refuses a deactivated account', async () => {
    const ada = await signedInFixture(app)
    const gone = await createUserFixture(app.db, { deactivated: true })

    expect((await openDm(ada, gone.user.handle)).statusCode).toBe(404)
  })

  it('refuses more people than a group DM holds', async () => {
    const ada = await signedInFixture(app)
    const res = await openDm(ada, ...Array.from({ length: 12 }, (_, i) => `someone${i}`))
    expect(res.statusCode).toBe(400)
  })
})

/**
 * A DM is a channel, so it goes through the Phase 3 pipeline unchanged. That is the point
 * of `kind='dm'` rather than a parallel set of tables — the message ordering, the
 * backfill, threads, reactions and attachments all already work here.
 */
describe('a DM is a channel', () => {
  it('carries messages through the same pipeline, numbered the same way', async () => {
    const ada = await signedInFixture(app)
    const grace = await signedInFixture(app)
    const dm = await opened(ada, grace.user.handle)

    const first = await send(ada, dm.id, 'hello')
    expect(first.statusCode, first.body).toBe(200)
    expect(messageResponseSchema.parse(first.json()).message.seq).toBe(1)

    await send(grace, dm.id, 'hello back')

    const page = messagePageSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/channels/${dm.id}/messages`,
          ...grace.auth,
        })
      ).json(),
    )
    expect(page.messages.map((m) => m.body)).toEqual(['hello', 'hello back'])
  })

  it('appears in the channel list of everyone in it, and nobody else', async () => {
    const ada = await signedInFixture(app)
    const grace = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const dm = await opened(ada, grace.user.handle)

    const listFor = async (who: AuthedFixture) =>
      channelListResponseSchema
        .parse((await app.inject({ method: 'GET', url: '/api/channels', ...who.auth })).json())
        .channels.map((c) => c.id)

    expect(await listFor(ada)).toContain(dm.id)
    expect(await listFor(grace)).toContain(dm.id)
    expect(await listFor(stranger)).not.toContain(dm.id)
  })

  it('is invisible to somebody who is not in it', async () => {
    const ada = await signedInFixture(app)
    const grace = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const dm = await opened(ada, grace.user.handle)

    const res = await app.inject({
      method: 'GET',
      url: `/api/channels/${dm.id}`,
      ...stranger.auth,
    })
    expect(res.statusCode).toBe(404)
    expect((await send(stranger, dm.id, 'let me in')).statusCode).toBe(404)
  })
})

/** Its membership is its identity, so none of the channel verbs apply to it. */
describe('what a DM refuses', () => {
  it('cannot be joined, left, renamed, archived, or added to', async () => {
    const ada = await signedInFixture(app)
    const grace = await signedInFixture(app)
    const alan = await signedInFixture(app)
    const dm = await opened(ada, grace.user.handle)

    const attempts = [
      app.inject({ method: 'POST', url: `/api/channels/${dm.id}/join`, ...ada.auth }),
      app.inject({ method: 'POST', url: `/api/channels/${dm.id}/leave`, ...ada.auth }),
      app.inject({
        method: 'PATCH',
        url: `/api/channels/${dm.id}`,
        ...ada.auth,
        payload: { name: 'Renamed' },
      }),
      app.inject({ method: 'POST', url: `/api/channels/${dm.id}/archive`, ...ada.auth }),
      app.inject({
        method: 'POST',
        url: `/api/channels/${dm.id}/members`,
        ...ada.auth,
        payload: { handle: alan.user.handle },
      }),
    ]

    for (const res of await Promise.all(attempts)) {
      expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400)
    }
  })

  it('can still be muted, like any channel', async () => {
    const ada = await signedInFixture(app)
    const grace = await signedInFixture(app)
    const dm = await opened(ada, grace.user.handle)

    const res = await app.inject({
      method: 'POST',
      url: `/api/channels/${dm.id}/mute`,
      ...ada.auth,
      payload: { muted: true },
    })

    expect(res.statusCode).toBe(200)
    expect(channelResponseSchema.parse(res.json()).channel.muted).toBe(true)
  })
})

/**
 * The race, hammered. A DM's slug is derived from its key, so a losing insert conflicts on
 * two unique indexes at once — and a conflict clause that names only one of them turns
 * "somebody else got there first" into a 500.
 */
describe('opening a DM under contention', () => {
  it('lands on one conversation however many requests race', async () => {
    for (let round = 0; round < 4; round++) {
      const ada = await signedInFixture(app)
      const grace = await signedInFixture(app)

      const results = await Promise.all([
        openDm(ada, grace.user.handle),
        openDm(grace, ada.user.handle),
        openDm(ada, grace.user.handle),
        openDm(grace, ada.user.handle),
        openDm(ada, grace.user.handle),
      ])

      for (const res of results) expect(res.statusCode, res.body).toBe(200)
      const ids = results.map((r) => channelResponseSchema.parse(r.json()).channel.id)
      expect(new Set(ids).size, `round ${round}`).toBe(1)
    }
  })
})
