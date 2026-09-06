import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { channelListResponseSchema, channelResponseSchema } from '@scromble/shared'
import { buildApp } from '../../app.js'
import { testEnv } from '../../testing.js'
import { createUserFixture, signedInFixture, type AuthedFixture } from '../auth/fixtures.js'
import {
  canAddMember,
  canAdminister,
  canJoin,
  canLeave,
  canPost,
  canRead,
  canSetPreferences,
  type ChannelFacts,
  type Viewer,
} from './policy.js'

let app: FastifyInstance

beforeAll(async () => {
  app = buildApp(testEnv())
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

const slug = () => `c-${Math.random().toString(36).slice(2, 10)}`

const create = (who: AuthedFixture, body: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/api/channels', ...who.auth, payload: body })

const get = (who: AuthedFixture, url: string) => app.inject({ method: 'GET', url, ...who.auth })

const post = (who: AuthedFixture, url: string, payload?: Record<string, unknown>) =>
  app.inject({ method: 'POST', url, ...who.auth, ...(payload ? { payload } : {}) })

async function publicChannel(who: AuthedFixture) {
  const res = await create(who, { slug: slug(), name: 'General', kind: 'public' })
  expect(res.statusCode).toBe(201)
  return channelResponseSchema.parse(res.json()).channel
}

async function privateChannel(who: AuthedFixture) {
  const res = await create(who, { slug: slug(), name: 'Secret', kind: 'private' })
  expect(res.statusCode).toBe(201)
  return channelResponseSchema.parse(res.json()).channel
}

// --- The rules, on their own -------------------------------------------------

describe('channel policy', () => {
  const member: Viewer = { id: 'u1', role: 'member' }
  const admin: Viewer = { id: 'u2', role: 'admin' }

  const facts = (over: Partial<ChannelFacts> = {}): ChannelFacts => ({
    id: 'c1',
    kind: 'public',
    archived: false,
    membership: null,
    ...over,
  })

  it('lets anyone read a public channel, joined or not', () => {
    expect(canRead(member, facts())).toBe(true)
    expect(canRead(member, facts({ membership: 'member' }))).toBe(true)
  })

  it('hides a private channel from outsiders and shows it to members', () => {
    expect(canRead(member, facts({ kind: 'private' }))).toBe(false)
    expect(canRead(member, facts({ kind: 'private', membership: 'member' }))).toBe(true)
  })

  it('requires membership to post, so reading a public channel is not talking in it', () => {
    expect(canPost(member, facts())).toBe(false)
    expect(canPost(member, facts({ membership: 'member' }))).toBe(true)
  })

  it('makes an archived channel read-only for everyone, owner included', () => {
    expect(canPost(member, facts({ membership: 'owner', archived: true }))).toBe(false)
    expect(canJoin(member, facts({ archived: true }))).toBe(false)
    expect(canAddMember(admin, facts({ kind: 'private', archived: true }))).toBe(false)
  })

  it('refuses self-service joining of a private channel', () => {
    expect(canJoin(member, facts({ kind: 'private' }))).toBe(false)
  })

  /** A channel whose owner has left would otherwise be unadministrable forever. */
  it('lets the owner or a workspace admin administer, and nobody else', () => {
    expect(canAdminister(member, facts({ membership: 'owner' }))).toBe(true)
    expect(canAdminister(admin, facts())).toBe(true)
    expect(canAdminister(member, facts({ membership: 'member' }))).toBe(false)
  })
})

// --- Through the routes ------------------------------------------------------

describe('POST /api/channels', () => {
  it('creates a channel with the creator as its owner and only member', async () => {
    const owner = await signedInFixture(app)
    const channel = await publicChannel(owner)

    expect(channel.joined).toBe(true)
    expect(channel.role).toBe('owner')
    expect(channel.memberCount).toBe(1)
  })

  it('refuses a duplicate slug with 409 rather than a 500', async () => {
    const owner = await signedInFixture(app)
    const taken = slug()

    expect((await create(owner, { slug: taken, name: 'One', kind: 'public' })).statusCode).toBe(201)
    const second = await create(owner, { slug: taken, name: 'Two', kind: 'public' })

    expect(second.statusCode).toBe(409)
    expect(second.json().error.code).toBe('slug_taken')
  })

  it('rejects a slug that is not a slug', async () => {
    const owner = await signedInFixture(app)
    const res = await create(owner, { slug: 'Not A Slug!', name: 'x', kind: 'public' })
    expect(res.statusCode).toBe(400)
  })

  it('refuses an anonymous caller', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/channels', payload: {} })
    expect(res.statusCode).toBe(401)
  })
})

describe('GET /api/channels', () => {
  it('lists public channels the caller has not joined', async () => {
    const owner = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const channel = await publicChannel(owner)

    const listed = channelListResponseSchema
      .parse((await get(stranger, '/api/channels')).json())
      .channels.find((c) => c.id === channel.id)

    expect(listed).toBeDefined()
    expect(listed?.joined).toBe(false)
    expect(listed?.role).toBeNull()
  })

  it('omits a private channel the caller is not in', async () => {
    const owner = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const channel = await privateChannel(owner)

    const ids = channelListResponseSchema
      .parse((await get(stranger, '/api/channels')).json())
      .channels.map((c) => c.id)

    expect(ids).not.toContain(channel.id)
    expect(channelListResponseSchema.parse((await get(owner, '/api/channels')).json()).channels.map((c) => c.id)).toContain(channel.id)
  })
})

describe('GET /api/channels/:ref', () => {
  it('resolves a channel by slug as well as by id', async () => {
    const owner = await signedInFixture(app)
    const channel = await publicChannel(owner)

    const bySlug = await get(owner, `/api/channels/${channel.slug}`)
    expect(bySlug.statusCode).toBe(200)
    expect(channelResponseSchema.parse(bySlug.json()).channel.id).toBe(channel.id)
  })

  /**
   * 404, not 403. A private channel's existence is part of what is private, and a 403
   * would confirm the slug names something.
   */
  it('answers 404 for a private channel the caller is not in', async () => {
    const owner = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const channel = await privateChannel(owner)

    const res = await get(stranger, `/api/channels/${channel.id}`)

    expect(res.statusCode).toBe(404)
    const missing = await get(stranger, `/api/channels/${slug()}`)
    expect(res.json()).toEqual(missing.json())
  })
})

describe('joining and leaving', () => {
  it('joins a public channel, and joining twice is not an error', async () => {
    const owner = await signedInFixture(app)
    const joiner = await signedInFixture(app)
    const channel = await publicChannel(owner)

    const first = await post(joiner, `/api/channels/${channel.id}/join`)
    expect(first.statusCode).toBe(200)
    expect(channelResponseSchema.parse(first.json()).channel.memberCount).toBe(2)

    const again = await post(joiner, `/api/channels/${channel.id}/join`)
    expect(again.statusCode).toBe(200)
    expect(channelResponseSchema.parse(again.json()).channel.memberCount).toBe(2)
  })

  it('refuses to let an outsider join a private channel, without admitting it exists', async () => {
    const owner = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const channel = await privateChannel(owner)

    expect((await post(stranger, `/api/channels/${channel.id}/join`)).statusCode).toBe(404)
  })

  it('leaves, and the messages the leaver wrote stay put', async () => {
    const owner = await signedInFixture(app)
    const joiner = await signedInFixture(app)
    const channel = await publicChannel(owner)
    await post(joiner, `/api/channels/${channel.id}/join`)

    await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/messages`,
      ...joiner.auth,
      payload: { body: 'still here', clientMsgId: 'leave-test-0001' },
    })

    expect((await post(joiner, `/api/channels/${channel.id}/leave`)).statusCode).toBe(204)

    const after = await get(owner, `/api/channels/${channel.id}/messages`)
    expect(after.json().messages.map((m: { body: string }) => m.body)).toContain('still here')
  })
})

describe('private channel membership', () => {
  it('is added by someone already inside, which then makes the channel visible', async () => {
    const owner = await signedInFixture(app)
    const friend = await signedInFixture(app)
    const channel = await privateChannel(owner)

    expect((await get(friend, `/api/channels/${channel.id}`)).statusCode).toBe(404)

    const added = await post(owner, `/api/channels/${channel.id}/members`, {
      handle: friend.user.handle,
    })
    expect(added.statusCode).toBe(200)
    expect((await get(friend, `/api/channels/${channel.id}`)).statusCode).toBe(200)
  })

  it('cannot be added to by an outsider', async () => {
    const owner = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const third = await signedInFixture(app)
    const channel = await privateChannel(owner)

    const res = await post(stranger, `/api/channels/${channel.id}/members`, {
      handle: third.user.handle,
    })
    expect(res.statusCode).toBe(404)
  })

  it('refuses a deactivated account, which is hidden from pickers', async () => {
    const owner = await signedInFixture(app)
    // Created rather than signed in: a deactivated account cannot hold a session.
    const gone = await createUserFixture(app.db, { deactivated: true })
    const channel = await privateChannel(owner)

    const res = await post(owner, `/api/channels/${channel.id}/members`, {
      handle: gone.user.handle,
    })
    expect(res.statusCode).toBe(404)
  })
})

describe('archiving', () => {
  it('is the only delete a channel has: it survives, read-only', async () => {
    const owner = await signedInFixture(app)
    const channel = await publicChannel(owner)
    await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/messages`,
      ...owner.auth,
      payload: { body: 'before the archive', clientMsgId: 'archive-test-0001' },
    })

    const archived = await post(owner, `/api/channels/${channel.id}/archive`)
    expect(archived.statusCode).toBe(200)
    expect(channelResponseSchema.parse(archived.json()).channel.archivedAt).not.toBeNull()

    // Still there, still readable.
    const messages = await get(owner, `/api/channels/${channel.id}/messages`)
    expect(messages.json().messages).toHaveLength(1)

    // But closed for writing.
    const write = await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/messages`,
      ...owner.auth,
      payload: { body: 'after', clientMsgId: 'archive-test-0002' },
    })
    expect(write.statusCode).toBe(409)
    expect(write.json().error.code).toBe('channel_archived')
  })

  it('refuses a member who is not the owner', async () => {
    const owner = await signedInFixture(app)
    const joiner = await signedInFixture(app)
    const channel = await publicChannel(owner)
    await post(joiner, `/api/channels/${channel.id}/join`)

    expect((await post(joiner, `/api/channels/${channel.id}/archive`)).statusCode).toBe(403)
  })

  it('allows a workspace admin, so an ownerless channel is not stranded', async () => {
    const owner = await signedInFixture(app)
    const admin = await signedInFixture(app, { role: 'admin' })
    const channel = await publicChannel(owner)

    expect((await post(admin, `/api/channels/${channel.id}/archive`)).statusCode).toBe(200)
  })
})

describe('PATCH /api/channels/:ref', () => {
  it('renames and re-topics a channel', async () => {
    const owner = await signedInFixture(app)
    const channel = await publicChannel(owner)

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${channel.id}`,
      ...owner.auth,
      payload: { name: 'Renamed', topic: 'now with a topic' },
    })

    expect(res.statusCode).toBe(200)
    const updated = channelResponseSchema.parse(res.json()).channel
    expect(updated.name).toBe('Renamed')
    expect(updated.topic).toBe('now with a topic')
  })

  it('rejects an empty patch rather than silently doing nothing', async () => {
    const owner = await signedInFixture(app)
    const channel = await publicChannel(owner)

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${channel.id}`,
      ...owner.auth,
      payload: {},
    })
    expect(res.statusCode).toBe(400)
  })
})

/**
 * A DM is identified by who is in it, so its membership is part of its identity rather
 * than a setting. None of the usual channel verbs apply.
 */
describe('direct message policy', () => {
  const member: Viewer = { id: 'u1', role: 'member' }
  const admin: Viewer = { id: 'u2', role: 'admin' }

  const dm = (over: Partial<ChannelFacts> = {}): ChannelFacts => ({
    id: 'c1',
    kind: 'dm',
    archived: false,
    membership: 'member',
    ...over,
  })

  it('is readable only from the inside, like a private channel', () => {
    expect(canRead(member, dm())).toBe(true)
    expect(canRead(member, dm({ membership: null }))).toBe(false)
  })

  it('cannot be joined, left, administered, or added to — by anyone', () => {
    for (const kind of ['dm', 'group_dm'] as const) {
      expect(canJoin(member, dm({ kind, membership: null })), kind).toBe(false)
      expect(canLeave(member, dm({ kind })), kind).toBe(false)
      expect(canAdminister(member, dm({ kind, membership: 'owner' })), kind).toBe(false)
      // Not even a workspace admin: there is nothing here to administer.
      expect(canAdminister(admin, dm({ kind })), kind).toBe(false)
      expect(canAddMember(member, dm({ kind })), kind).toBe(false)
      expect(canAddMember(admin, dm({ kind })), kind).toBe(false)
    }
  })

  it('can still be posted in and muted', () => {
    expect(canPost(member, dm())).toBe(true)
    expect(canSetPreferences(member, dm())).toBe(true)
    expect(canSetPreferences(member, dm({ membership: null }))).toBe(false)
  })
})
