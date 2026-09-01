import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { io as connect, type Socket } from 'socket.io-client'
import {
  HEARTBEAT_INTERVAL_MS,
  SOCKET_EVENTS,
  channelResponseSchema,
  messageEventSchema,
  type Channel,
  type Message,
} from '@scromble/shared'
import { buildApp } from '../../app.js'
import { testEnv } from '../../testing.js'
import { SESSION_COOKIE } from '../../lib/session.js'
import { signedInFixture, type AuthedFixture } from '../auth/fixtures.js'
import { revokeAllSessions } from '../auth/service.js'

let app: FastifyInstance
let origin: string
const open: Socket[] = []

beforeAll(async () => {
  // A real listening socket, not app.inject: this is the one part of the API that
  // cannot be exercised through an injected request.
  app = buildApp(testEnv({ APP_BASE_URL: 'http://127.0.0.1:5173' }))
  await app.listen({ host: '127.0.0.1', port: 0 })
  const address = app.server.address() as AddressInfo
  origin = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  for (const socket of open) socket.disconnect()
  await app.close()
})

/** Resolves when the socket is up, rejects with the server's reason when it is refused. */
function socketFor(
  who: AuthedFixture,
  opts: { origin?: string; cookie?: string } = {},
): Promise<Socket> {
  const cookie = opts.cookie ?? `${SESSION_COOKIE}=${who.auth.cookies[SESSION_COOKIE]}`
  const socket = connect(origin, {
    extraHeaders: { Cookie: cookie, Origin: opts.origin ?? 'http://127.0.0.1:5173' },
    reconnection: false,
    transports: ['polling'],
  })
  open.push(socket)

  return new Promise((resolve, reject) => {
    socket.on('connect', () => resolve(socket))
    socket.on('connect_error', (err) => reject(err))
  })
}

/** Waits for one event, or gives up — a missed event must fail, not hang the suite. */
function nextEvent<T>(socket: Socket, name: string, timeoutMs = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${name} within ${timeoutMs}ms`)), timeoutMs)
    socket.once(name, (payload: T) => {
      clearTimeout(timer)
      resolve(payload)
    })
  })
}

/** Asserts an event does NOT arrive. Used where delivery would be a privacy failure. */
async function noEvent(socket: Socket, name: string, windowMs = 400): Promise<void> {
  let seen = false
  const mark = () => {
    seen = true
  }
  socket.on(name, mark)
  await new Promise((r) => setTimeout(r, windowMs))
  socket.off(name, mark)
  expect(seen, `expected no ${name}`).toBe(false)
}

const slug = () => `rt-${Math.random().toString(36).slice(2, 10)}`
let keyCounter = 0
const key = () => `rt${Date.now().toString(36)}-${keyCounter++}`

async function makeChannel(owner: AuthedFixture, kind: 'public' | 'private'): Promise<Channel> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/channels',
    ...owner.auth,
    payload: { slug: slug(), name: 'Realtime', kind },
  })
  return channelResponseSchema.parse(res.json()).channel
}

const join = (who: AuthedFixture, channelId: string) =>
  app.inject({ method: 'POST', url: `/api/channels/${channelId}/join`, ...who.auth })

const send = (who: AuthedFixture, channelId: string, body: string) =>
  app.inject({
    method: 'POST',
    url: `/api/channels/${channelId}/messages`,
    ...who.auth,
    payload: { body, clientMsgId: key() },
  })

describe('the socket handshake', () => {
  it('refuses a connection with no session cookie', async () => {
    const who = await signedInFixture(app)
    await expect(socketFor(who, { cookie: 'nothing=here' })).rejects.toThrow(/unauthenticated/)
  })

  it('refuses a forged session token', async () => {
    const who = await signedInFixture(app)
    await expect(socketFor(who, { cookie: `${SESSION_COOKIE}=not-a-real-token` })).rejects.toThrow(
      /unauthenticated/,
    )
  })

  /**
   * From Phase 7, `pages.example.com` serves member-authored HTML and is same-site with
   * the app, so SameSite=Lax stops separating them — and a WebSocket handshake is not a
   * CORS request, so nothing else refuses it either. This check is the boundary.
   */
  it('refuses a handshake from another origin', async () => {
    const who = await signedInFixture(app)
    await expect(socketFor(who, { origin: 'http://pages.example.com' })).rejects.toThrow(
      /forbidden_origin/,
    )
  })

  it('refuses an account that has been told to change its password', async () => {
    const who = await signedInFixture(app)
    await app.db.execute(
      // Flagged after the session was minted, exactly as an admin reset would.
      `update users set must_change_pw = true where id = '${who.user.id}'`,
    )
    await expect(socketFor(who)).rejects.toThrow(/password_change_required/)
  })

  it('sends heartbeats well inside the tunnel’s idle window', () => {
    expect(app.gateway.io.engine.opts.pingInterval).toBe(HEARTBEAT_INTERVAL_MS)
    expect(HEARTBEAT_INTERVAL_MS).toBeLessThan(60_000)
  })
})

describe('fan-out', () => {
  it('delivers a message to another member’s socket', async () => {
    const author = await signedInFixture(app)
    const listener = await signedInFixture(app)
    const channel = await makeChannel(author, 'public')
    await join(listener, channel.id)

    const socket = await socketFor(listener)
    const arrived = nextEvent(socket, SOCKET_EVENTS.messageCreated)
    await send(author, channel.id, 'hello over the wire')

    const event = messageEventSchema.parse(await arrived)
    expect(event.message.body).toBe('hello over the wire')
    expect(event.message.channelId).toBe(channel.id)
  })

  it('carries edits and deletions too, so a live client never shows stale text', async () => {
    const author = await signedInFixture(app)
    const listener = await signedInFixture(app)
    const channel = await makeChannel(author, 'public')
    await join(listener, channel.id)
    const socket = await socketFor(listener)

    const created = nextEvent<{ message: Message }>(socket, SOCKET_EVENTS.messageCreated)
    await send(author, channel.id, 'first draft')
    const { message } = await created

    const updated = nextEvent<{ message: Message }>(socket, SOCKET_EVENTS.messageUpdated)
    await app.inject({
      method: 'PATCH',
      url: `/api/messages/${message.id}`,
      ...author.auth,
      payload: { body: 'second draft' },
    })
    expect((await updated).message.body).toBe('second draft')

    const deleted = nextEvent<{ message: Message }>(socket, SOCKET_EVENTS.messageDeleted)
    await app.inject({ method: 'DELETE', url: `/api/messages/${message.id}`, ...author.auth })
    expect((await deleted).message.body).toBeNull()
  })

  it('numbers live events densely, so a client can tell a gap from a lull', async () => {
    const author = await signedInFixture(app)
    const listener = await signedInFixture(app)
    const channel = await makeChannel(author, 'public')
    await join(listener, channel.id)
    const socket = await socketFor(listener)

    const revs: number[] = []
    socket.on(SOCKET_EVENTS.messageCreated, (e: { message: Message }) => revs.push(e.message.rev))

    for (let i = 0; i < 5; i++) await send(author, channel.id, `line ${i}`)
    await new Promise((r) => setTimeout(r, 300))

    expect(revs).toEqual([1, 2, 3, 4, 5])
  })
})

describe('who receives what', () => {
  it('keeps a private channel’s traffic away from an outsider', async () => {
    const owner = await signedInFixture(app)
    const outsider = await signedInFixture(app)
    const channel = await makeChannel(owner, 'private')

    const socket = await socketFor(outsider)
    await send(owner, channel.id, 'members only')
    await noEvent(socket, SOCKET_EVENTS.messageCreated)
  })

  it('starts delivering as soon as someone is added to a private channel', async () => {
    const owner = await signedInFixture(app)
    const friend = await signedInFixture(app)
    const channel = await makeChannel(owner, 'private')

    // Connected before being added: the gateway has to move this live socket into the
    // room, or the client would see nothing until it reconnected.
    const socket = await socketFor(friend)
    await noEvent(socket, SOCKET_EVENTS.messageCreated, 200)

    const told = nextEvent(socket, SOCKET_EVENTS.membershipChanged)
    await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/members`,
      ...owner.auth,
      payload: { handle: friend.user.handle },
    })
    expect(await told).toEqual({ channelId: channel.id, joined: true })

    const arrived = nextEvent<{ message: Message }>(socket, SOCKET_EVENTS.messageCreated)
    await send(owner, channel.id, 'welcome in')
    expect((await arrived).message.body).toBe('welcome in')
  })

  it('stops delivering the moment someone leaves', async () => {
    const owner = await signedInFixture(app)
    const leaver = await signedInFixture(app)
    const channel = await makeChannel(owner, 'private')
    await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/members`,
      ...owner.auth,
      payload: { handle: leaver.user.handle },
    })

    const socket = await socketFor(leaver)
    await app.inject({ method: 'POST', url: `/api/channels/${channel.id}/leave`, ...leaver.auth })
    await new Promise((r) => setTimeout(r, 100))

    await send(owner, channel.id, 'not for you any more')
    await noEvent(socket, SOCKET_EVENTS.messageCreated)
  })

  it('puts a socket into a public channel created after it connected', async () => {
    const author = await signedInFixture(app)
    const listener = await signedInFixture(app)

    const socket = await socketFor(listener)
    const channel = await makeChannel(author, 'public')
    await new Promise((r) => setTimeout(r, 100))

    const arrived = nextEvent<{ message: Message }>(socket, SOCKET_EVENTS.messageCreated)
    await send(author, channel.id, 'brand new room')
    expect((await arrived).message.body).toBe('brand new room')
  })
})

/**
 * Phase 2 promises that consuming a reset invalidates every session the target holds.
 * A socket authenticated once at connect time would go on streaming past that, quietly
 * undoing the promise — so the gateway re-checks, and this is the test that fails if
 * that re-check is removed.
 */
describe('a revoked session', () => {
  it('loses its socket at the next sweep', async () => {
    const who = await signedInFixture(app)
    const socket = await socketFor(who)
    expect(socket.connected).toBe(true)

    await revokeAllSessions(app.db, who.user.id)
    const dropped = new Promise<void>((resolve) => socket.once('disconnect', () => resolve()))
    await app.gateway.sweepSessions()

    await dropped
    expect(socket.connected).toBe(false)
  })

  it('leaves a live session alone', async () => {
    const who = await signedInFixture(app)
    const socket = await socketFor(who)

    await app.gateway.sweepSessions()
    await new Promise((r) => setTimeout(r, 100))

    expect(socket.connected).toBe(true)
  })
})
