import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import {
  channelResponseSchema,
  messageChangesSchema,
  messagePageSchema,
  messageResponseSchema,
  type Channel,
  type Message,
} from '@scromble/shared'
import { buildApp } from '../../app.js'
import { testEnv } from '../../testing.js'
import { signedInFixture, type AuthedFixture } from '../auth/fixtures.js'

let app: FastifyInstance

beforeAll(async () => {
  app = buildApp(testEnv())
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

const slug = () => `m-${Math.random().toString(36).slice(2, 10)}`
let keyCounter = 0
const key = () => `k${Date.now().toString(36)}-${keyCounter++}-${Math.random().toString(36).slice(2, 8)}`

async function channelWith(...people: AuthedFixture[]): Promise<Channel> {
  const [owner, ...rest] = people
  if (!owner) throw new Error('need at least one person')

  const res = await app.inject({
    method: 'POST',
    url: '/api/channels',
    ...owner.auth,
    payload: { slug: slug(), name: 'Test', kind: 'public' },
  })
  const channel = channelResponseSchema.parse(res.json()).channel

  for (const person of rest) {
    await app.inject({ method: 'POST', url: `/api/channels/${channel.id}/join`, ...person.auth })
  }
  return channel
}

const send = (who: AuthedFixture, channelId: string, body: string, clientMsgId = key()) =>
  app.inject({
    method: 'POST',
    url: `/api/channels/${channelId}/messages`,
    ...who.auth,
    payload: { body, clientMsgId },
  })

async function sent(who: AuthedFixture, channelId: string, body: string, id?: string) {
  const res = await send(who, channelId, body, id)
  expect(res.statusCode, res.body).toBe(200)
  return messageResponseSchema.parse(res.json()).message
}

const scrollback = async (who: AuthedFixture, channelId: string, query = '') =>
  messagePageSchema.parse(
    (
      await app.inject({
        method: 'GET',
        url: `/api/channels/${channelId}/messages${query}`,
        ...who.auth,
      })
    ).json(),
  )

const changes = async (who: AuthedFixture, channelId: string, since: number, limit?: number) =>
  messageChangesSchema.parse(
    (
      await app.inject({
        method: 'GET',
        url: `/api/channels/${channelId}/changes?since=${since}${limit ? `&limit=${limit}` : ''}`,
        ...who.auth,
      })
    ).json(),
  )

// --- Sending -----------------------------------------------------------------

describe('POST /api/channels/:ref/messages', () => {
  it('numbers the first message 1 and hands back the shared payload shape', async () => {
    const author = await signedInFixture(app, { displayName: 'Ada' })
    const channel = await channelWith(author)

    const message = await sent(author, channel.id, 'first!')

    expect(message.seq).toBe(1)
    expect(message.rev).toBe(1)
    expect(message.body).toBe('first!')
    expect(message.authorDisplayName).toBe('Ada')
    expect(message.editedAt).toBeNull()
    expect(message.deletedAt).toBeNull()
  })

  /** `seq` and `rev` are bigint columns; a driver handing back strings would be silent. */
  it('returns the ordering numbers as numbers, not strings', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await sent(author, channel.id, 'typed')

    expect(typeof message.seq).toBe('number')
    expect(typeof message.rev).toBe('number')
  })

  it('refuses someone who can read the channel but has not joined it', async () => {
    const owner = await signedInFixture(app)
    const lurker = await signedInFixture(app)
    const channel = await channelWith(owner)

    // Readable...
    expect(
      (await app.inject({ method: 'GET', url: `/api/channels/${channel.id}`, ...lurker.auth }))
        .statusCode,
    ).toBe(200)
    // ...but not writable.
    expect((await send(lurker, channel.id, 'hello')).statusCode).toBe(403)
  })

  it('answers 404 for a private channel the sender cannot see', async () => {
    const owner = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const res = await app.inject({
      method: 'POST',
      url: '/api/channels',
      ...owner.auth,
      payload: { slug: slug(), name: 'Secret', kind: 'private' },
    })
    const channel = channelResponseSchema.parse(res.json()).channel

    expect((await send(stranger, channel.id, 'knock knock')).statusCode).toBe(404)
  })

  it('rejects an empty body and one over the length cap', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)

    expect((await send(author, channel.id, '   ')).statusCode).toBe(400)
    expect((await send(author, channel.id, 'x'.repeat(4001))).statusCode).toBe(400)
  })
})

// --- Idempotency -------------------------------------------------------------

describe('the client-generated idempotency key', () => {
  it('turns a retried send into the same message, not a second one', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const id = key()

    const first = await sent(author, channel.id, 'only once', id)
    const retry = await sent(author, channel.id, 'only once', id)

    expect(retry.id).toBe(first.id)
    expect(retry.seq).toBe(first.seq)
    expect((await scrollback(author, channel.id)).messages).toHaveLength(1)
  })

  /**
   * The lookup before the insert is only an optimisation; the unique index is what makes
   * this true. Both of these get past the lookup, so one of them takes the rollback path.
   */
  it('holds when two identical sends race each other', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const id = key()

    const results = await Promise.all([
      send(author, channel.id, 'racing', id),
      send(author, channel.id, 'racing', id),
    ])

    for (const res of results) expect(res.statusCode, res.body).toBe(200)
    const ids = results.map((r) => messageResponseSchema.parse(r.json()).message.id)
    expect(new Set(ids).size).toBe(1)
    expect((await scrollback(author, channel.id)).messages).toHaveLength(1)
  })

  /**
   * The losing send rolls back, and its counter bump rolls back with it. If it did not,
   * the sequence would have a hole in it — and a client that follows the numbers would
   * wait forever for a message that was never written.
   */
  it('leaves no hole in the sequence when a racing send loses', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const id = key()

    await Promise.all([
      send(author, channel.id, 'racing', id),
      send(author, channel.id, 'racing', id),
    ])
    const next = await sent(author, channel.id, 'after the race')

    expect(next.seq).toBe(2)
  })

  it('scopes the key to the author, so two people may pick the same one', async () => {
    const a = await signedInFixture(app)
    const b = await signedInFixture(app)
    const channel = await channelWith(a, b)
    const id = key()

    const first = await sent(a, channel.id, 'from a', id)
    const second = await sent(b, channel.id, 'from b', id)

    expect(second.id).not.toBe(first.id)
    expect((await scrollback(a, channel.id)).messages).toHaveLength(2)
  })
})

// --- The ordering numbers ----------------------------------------------------

describe('the per-channel sequence', () => {
  it('is dense and gap-free under concurrent sends from several people', async () => {
    const people = await Promise.all([
      signedInFixture(app),
      signedInFixture(app),
      signedInFixture(app),
    ])
    const channel = await channelWith(...people)

    const sends = Array.from({ length: 24 }, (_, i) => {
      const person = people[i % people.length]
      if (!person) throw new Error('unreachable')
      return send(person, channel.id, `message ${i}`)
    })
    const results = await Promise.all(sends)
    for (const res of results) expect(res.statusCode, res.body).toBe(200)

    const page = await scrollback(people[0]!, channel.id, '?limit=200')
    const seqs = page.messages.map((m) => m.seq)

    expect(seqs).toHaveLength(24)
    expect(seqs).toEqual(Array.from({ length: 24 }, (_, i) => i + 1))
  })

  it('leaves seq alone on an edit and moves rev instead', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const first = await sent(author, channel.id, 'one')
    await sent(author, channel.id, 'two')

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/messages/${first.id}`,
      ...author.auth,
      payload: { body: 'one, corrected' },
    })
    const edited = messageResponseSchema.parse(res.json()).message

    expect(edited.seq).toBe(first.seq)
    expect(edited.rev).toBe(3)
    // Position is unchanged, so an edit does not reorder the channel.
    const page = await scrollback(author, channel.id)
    expect(page.messages.map((m) => m.body)).toEqual(['one, corrected', 'two'])
  })
})

// --- Editing and deleting ----------------------------------------------------

describe('editing', () => {
  const edit = (who: AuthedFixture, id: string, body: string) =>
    app.inject({ method: 'PATCH', url: `/api/messages/${id}`, ...who.auth, payload: { body } })

  it('stamps edited_at and keeps the author', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await sent(author, channel.id, 'typo heer')

    const res = await edit(author, message.id, 'typo here')
    const edited = messageResponseSchema.parse(res.json()).message

    expect(edited.body).toBe('typo here')
    expect(edited.editedAt).not.toBeNull()
    expect(edited.authorId).toBe(message.authorId)
  })

  it('refuses someone else, even a workspace admin', async () => {
    const author = await signedInFixture(app)
    const admin = await signedInFixture(app, { role: 'admin' })
    const channel = await channelWith(author, admin)
    const message = await sent(author, channel.id, 'mine')

    expect((await edit(admin, message.id, 'not yours')).statusCode).toBe(403)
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
    const message = await sent(author, channel.id, 'private thought')

    expect((await edit(stranger, message.id, 'hijacked')).statusCode).toBe(404)
  })
})

describe('deleting', () => {
  const remove = (who: AuthedFixture, id: string) =>
    app.inject({ method: 'DELETE', url: `/api/messages/${id}`, ...who.auth })

  it('is soft: the message stays in the channel and stops carrying its text', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await sent(author, channel.id, 'regrettable')

    const res = await remove(author, message.id)
    expect(res.statusCode).toBe(200)
    expect(messageResponseSchema.parse(res.json()).message.body).toBeNull()

    const page = await scrollback(author, channel.id)
    expect(page.messages).toHaveLength(1)
    expect(page.messages[0]?.body).toBeNull()
    expect(page.messages[0]?.deletedAt).not.toBeNull()
    // The body is gone from the wire, not from the row.
    expect(JSON.stringify(page)).not.toContain('regrettable')
  })

  it('is idempotent and does not burn a second rev', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await sent(author, channel.id, 'gone')

    const first = messageResponseSchema.parse((await remove(author, message.id)).json()).message
    const second = messageResponseSchema.parse((await remove(author, message.id)).json()).message

    expect(second.rev).toBe(first.rev)
  })

  it('refuses to be edited once deleted', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const message = await sent(author, channel.id, 'gone')
    await remove(author, message.id)

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/messages/${message.id}`,
      ...author.auth,
      payload: { body: 'back again' },
    })
    expect(res.statusCode).toBe(409)
  })
})

// --- Scrollback --------------------------------------------------------------

describe('GET /api/channels/:ref/messages', () => {
  it('pages backwards through history with no gaps and no repeats', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    for (let i = 1; i <= 25; i++) await sent(author, channel.id, `line ${i}`)

    const collected: Message[] = []
    let before: number | undefined
    let hasMore = true
    let pages = 0

    while (hasMore && pages < 10) {
      const page = await scrollback(
        author,
        channel.id,
        `?limit=10${before === undefined ? '' : `&before=${before}`}`,
      )
      collected.unshift(...page.messages)
      hasMore = page.hasMore
      before = page.messages[0]?.seq
      pages++
    }

    expect(collected.map((m) => m.seq)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1))
    expect(new Set(collected.map((m) => m.id)).size).toBe(25)
  })

  it('hands a page back oldest-first, and says when there is more', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    for (let i = 1; i <= 5; i++) await sent(author, channel.id, `line ${i}`)

    const page = await scrollback(author, channel.id, '?limit=3')

    expect(page.messages.map((m) => m.body)).toEqual(['line 3', 'line 4', 'line 5'])
    expect(page.hasMore).toBe(true)
  })

  it('is empty, not an error, for a channel nobody has spoken in', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)

    const page = await scrollback(author, channel.id)
    expect(page).toEqual({ messages: [], hasMore: false, latestRev: 0 })
  })
})

// --- Backfill: the REST twin of every message event --------------------------

describe('GET /api/channels/:ref/changes', () => {
  it('returns everything from the beginning when asked from zero', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    for (let i = 1; i <= 4; i++) await sent(author, channel.id, `line ${i}`)

    const caught = await changes(author, channel.id, 0)

    expect(caught.messages.map((m) => m.body)).toEqual(['line 1', 'line 2', 'line 3', 'line 4'])
    expect(caught.hasMore).toBe(false)
  })

  /**
   * The point of a second number. A client that went away at rev 2 has to learn about
   * the new message, the edit to an old one and the deletion of another — all three, in
   * one answer, without replaying the whole channel.
   */
  it('carries new messages, edits and deletions alike', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const one = await sent(author, channel.id, 'one')
    const two = await sent(author, channel.id, 'two')

    const cursor = (await changes(author, channel.id, 0)).latestRev

    await app.inject({
      method: 'PATCH',
      url: `/api/messages/${one.id}`,
      ...author.auth,
      payload: { body: 'one, edited' },
    })
    await app.inject({ method: 'DELETE', url: `/api/messages/${two.id}`, ...author.auth })
    const three = await sent(author, channel.id, 'three')

    const caught = await changes(author, channel.id, cursor)

    expect(caught.messages).toHaveLength(3)
    const byId = new Map(caught.messages.map((m) => [m.id, m]))
    expect(byId.get(one.id)?.body).toBe('one, edited')
    expect(byId.get(two.id)?.body).toBeNull()
    expect(byId.get(two.id)?.deletedAt).not.toBeNull()
    expect(byId.get(three.id)?.body).toBe('three')
  })

  it('returns nothing when the client is already up to date', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    await sent(author, channel.id, 'only')

    const cursor = (await changes(author, channel.id, 0)).latestRev
    const again = await changes(author, channel.id, cursor)

    expect(again.messages).toEqual([])
    expect(again.latestRev).toBe(cursor)
  })

  /**
   * A cursor that ran ahead of what was actually delivered would skip a change and the
   * client would never learn it had. Following `latestRev` across pages has to land on
   * exactly the set of messages, once each.
   */
  it('never advances its cursor past what it handed over', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    for (let i = 1; i <= 12; i++) await sent(author, channel.id, `line ${i}`)

    const seen = new Map<string, Message>()
    let cursor = 0
    let hasMore = true
    let rounds = 0

    while (hasMore && rounds < 20) {
      const page = await changes(author, channel.id, cursor, 5)
      for (const message of page.messages) {
        expect(message.rev).toBeGreaterThan(cursor)
        seen.set(message.id, message)
      }
      cursor = page.latestRev
      hasMore = page.hasMore
      rounds++
    }

    expect(seen.size).toBe(12)
    expect(hasMore).toBe(false)
  })

  it('refuses a channel the caller cannot read', async () => {
    const author = await signedInFixture(app)
    const stranger = await signedInFixture(app)
    const res = await app.inject({
      method: 'POST',
      url: '/api/channels',
      ...author.auth,
      payload: { slug: slug(), name: 'Secret', kind: 'private' },
    })
    const channel = channelResponseSchema.parse(res.json()).channel

    const denied = await app.inject({
      method: 'GET',
      url: `/api/channels/${channel.id}/changes?since=0`,
      ...stranger.auth,
    })
    expect(denied.statusCode).toBe(404)
  })
})
