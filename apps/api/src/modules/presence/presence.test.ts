import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { io as connect, type Socket } from 'socket.io-client'
import {
  CLIENT_EVENTS,
  SOCKET_EVENTS,
  channelResponseSchema,
  directoryResponseSchema,
  presenceListResponseSchema,
  type Channel,
  type PresenceChangedEvent,
  type TypingChangedEvent,
} from '@scromble/shared'
import { buildApp } from '../../app.js'
import { testEnv } from '../../testing.js'
import { SESSION_COOKIE } from '../../lib/session.js'
import { signedInFixture, type AuthedFixture } from '../auth/fixtures.js'

let app: FastifyInstance
let origin: string
const open: Socket[] = []

beforeAll(async () => {
  app = buildApp(testEnv({ APP_BASE_URL: 'http://127.0.0.1:5173' }))
  await app.listen({ host: '127.0.0.1', port: 0 })
  origin = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
})

afterAll(async () => {
  for (const socket of open) socket.disconnect()
  await app.close()
})

function socketFor(who: AuthedFixture): Promise<Socket> {
  const socket = connect(origin, {
    extraHeaders: {
      Cookie: `${SESSION_COOKIE}=${who.auth.cookies[SESSION_COOKIE]}`,
      Origin: 'http://127.0.0.1:5173',
    },
    reconnection: false,
    transports: ['polling'],
  })
  open.push(socket)
  return new Promise((resolve, reject) => {
    socket.on('connect', () => resolve(socket))
    socket.on('connect_error', reject)
  })
}

function nextEvent<T>(socket: Socket, name: string, timeoutMs = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${name} within ${timeoutMs}ms`)), timeoutMs)
    socket.once(name, (payload: T) => {
      clearTimeout(timer)
      resolve(payload)
    })
  })
}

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

let keys = 0
const key = () => `pr${Date.now().toString(36)}-${keys++}`
const slug = () => `p-${Math.random().toString(36).slice(2, 10)}`

async function channelWith(...people: AuthedFixture[]): Promise<Channel> {
  const [owner, ...rest] = people
  if (!owner) throw new Error('need an owner')
  const res = await app.inject({
    method: 'POST',
    url: '/api/channels',
    ...owner.auth,
    payload: { slug: slug(), name: 'Presence', kind: 'public' },
  })
  const channel = channelResponseSchema.parse(res.json()).channel
  for (const person of rest) {
    await app.inject({ method: 'POST', url: `/api/channels/${channel.id}/join`, ...person.auth })
  }
  return channel
}

describe('presence over the socket', () => {
  it('makes someone online just by connecting, and tells the workspace', async () => {
    const watcher = await signedInFixture(app)
    const arriving = await signedInFixture(app)
    const watching = await socketFor(watcher)

    const announced = nextEvent<PresenceChangedEvent>(watching, SOCKET_EVENTS.presenceChanged)
    await socketFor(arriving)

    expect(await announced).toEqual({ userId: arriving.user.id, state: 'online' })
    expect(app.presence.stateOf(arriving.user.id)).toBe('online')
  })

  /**
   * The acceptance criterion. A closed tab is the common case and is noticed at once
   * rather than waiting out the TTL, which is the backstop for connections that die
   * without saying so.
   */
  it('makes someone offline the moment their tab closes', async () => {
    const watcher = await signedInFixture(app)
    const leaving = await signedInFixture(app)
    const watching = await socketFor(watcher)
    const going = await socketFor(leaving)

    await new Promise((r) => setTimeout(r, 100))
    expect(app.presence.stateOf(leaving.user.id)).toBe('online')

    const announced = nextEvent<PresenceChangedEvent>(watching, SOCKET_EVENTS.presenceChanged)
    going.disconnect()

    expect(await announced).toEqual({ userId: leaving.user.id, state: null })
    expect(app.presence.stateOf(leaving.user.id)).toBeNull()
  })

  it('stays online while another tab of theirs is still open', async () => {
    const who = await signedInFixture(app)
    const laptop = await socketFor(who)
    await socketFor(who)
    await new Promise((r) => setTimeout(r, 100))

    laptop.disconnect()
    await new Promise((r) => setTimeout(r, 200))

    expect(app.presence.stateOf(who.user.id)).toBe('online')
  })

  it('follows a client that says it has gone away, and come back', async () => {
    const who = await signedInFixture(app)
    const socket = await socketFor(who)

    socket.emit(CLIENT_EVENTS.heartbeat, { state: 'away' })
    await new Promise((r) => setTimeout(r, 150))
    expect(app.presence.stateOf(who.user.id)).toBe('away')

    socket.emit(CLIENT_EVENTS.heartbeat, { state: 'online' })
    await new Promise((r) => setTimeout(r, 150))
    expect(app.presence.stateOf(who.user.id)).toBe('online')
  })

  /** A connection that is alive is online, whatever the client last managed to say. */
  it('keeps a live socket present across a sweep', async () => {
    const who = await signedInFixture(app)
    await socketFor(who)

    await app.gateway.sweepPresence()

    expect(app.presence.stateOf(who.user.id)).toBe('online')
  })

  it('answers a cold load over REST, with no socket involved', async () => {
    const who = await signedInFixture(app)
    const online = await signedInFixture(app)
    await socketFor(online)
    await new Promise((r) => setTimeout(r, 100))

    const res = await app.inject({ method: 'GET', url: '/api/presence', ...who.auth })
    const body = presenceListResponseSchema.parse(res.json())

    expect(body.present.some((p) => p.userId === online.user.id)).toBe(true)
  })

  it('lets a client with no socket at all say it is here', async () => {
    const who = await signedInFixture(app)

    const res = await app.inject({
      method: 'POST',
      url: '/api/presence/heartbeat',
      ...who.auth,
      payload: { state: 'online' },
    })

    expect(res.statusCode).toBe(204)
    expect(app.presence.stateOf(who.user.id)).toBe('online')
  })
})

describe('typing', () => {
  it('reaches the channel, and carries the whole list rather than a start', async () => {
    const author = await signedInFixture(app)
    const watcher = await signedInFixture(app)
    const channel = await channelWith(author, watcher)
    const watching = await socketFor(watcher)
    const typing = await socketFor(author)
    await new Promise((r) => setTimeout(r, 100))

    const announced = nextEvent<TypingChangedEvent>(watching, SOCKET_EVENTS.typingChanged)
    typing.emit(CLIENT_EVENTS.typing, { channelId: channel.id })

    expect(await announced).toEqual({ channelId: channel.id, userIds: [author.user.id] })
  })

  /** Otherwise a client could announce itself typing into rooms it cannot read. */
  it('is ignored for a channel the socket is not in', async () => {
    const owner = await signedInFixture(app)
    const outsider = await signedInFixture(app)
    const res = await app.inject({
      method: 'POST',
      url: '/api/channels',
      ...owner.auth,
      payload: { slug: slug(), name: 'Secret', kind: 'private' },
    })
    const channel = channelResponseSchema.parse(res.json()).channel

    const inside = await socketFor(owner)
    const outside = await socketFor(outsider)
    await new Promise((r) => setTimeout(r, 100))

    outside.emit(CLIENT_EVENTS.typing, { channelId: channel.id })
    await noEvent(inside, SOCKET_EVENTS.typingChanged)
    expect(app.presence.typingIn(channel.id)).toEqual([])
  })

  it('keeps a private channel’s typing away from an outsider', async () => {
    const owner = await signedInFixture(app)
    const outsider = await signedInFixture(app)
    const res = await app.inject({
      method: 'POST',
      url: '/api/channels',
      ...owner.auth,
      payload: { slug: slug(), name: 'Secret', kind: 'private' },
    })
    const channel = channelResponseSchema.parse(res.json()).channel

    const inside = await socketFor(owner)
    const outside = await socketFor(outsider)
    await new Promise((r) => setTimeout(r, 100))

    inside.emit(CLIENT_EVENTS.typing, { channelId: channel.id })
    await noEvent(outside, SOCKET_EVENTS.typingChanged)
  })

  /** Sending is the end of typing, whatever the timer would have said. */
  it('stops when the message is sent', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)
    const socket = await socketFor(author)
    await new Promise((r) => setTimeout(r, 100))

    socket.emit(CLIENT_EVENTS.typing, { channelId: channel.id })
    await new Promise((r) => setTimeout(r, 150))
    expect(app.presence.typingIn(channel.id)).toEqual([author.user.id])

    await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/messages`,
      ...author.auth,
      payload: { body: 'there it is', clientMsgId: key() },
    })

    expect(app.presence.typingIn(channel.id)).toEqual([])
  })

  it('expires on its own, and says so', async () => {
    const author = await signedInFixture(app)
    const watcher = await signedInFixture(app)
    const channel = await channelWith(author, watcher)
    const watching = await socketFor(watcher)
    await socketFor(author)
    await new Promise((r) => setTimeout(r, 100))

    // Marked in the past, so the next sweep finds it already stale — the TTL itself is
    // covered by the store's own tests, which do not have to wait for a clock either.
    app.presence.markTyping(channel.id, author.user.id, Date.now() - 60_000)

    const announced = nextEvent<TypingChangedEvent>(watching, SOCKET_EVENTS.typingChanged)
    await app.gateway.sweepPresence()

    expect(await announced).toEqual({ channelId: channel.id, userIds: [] })
  })

  it('has a REST twin, for a client with no socket', async () => {
    const author = await signedInFixture(app)
    const channel = await channelWith(author)

    const posted = await app.inject({
      method: 'POST',
      url: `/api/channels/${channel.id}/typing`,
      ...author.auth,
    })
    expect(posted.statusCode).toBe(204)

    const listed = await app.inject({
      method: 'GET',
      url: `/api/channels/${channel.id}/typing`,
      ...author.auth,
    })
    expect(listed.json()).toEqual({ channelId: channel.id, userIds: [author.user.id] })
  })
})

describe('custom status', () => {
  it('is set, read back from the directory, and announced', async () => {
    const who = await signedInFixture(app, { displayName: 'Ada' })
    const watcher = await signedInFixture(app)
    const watching = await socketFor(watcher)

    const announced = nextEvent<PresenceChangedEvent>(watching, SOCKET_EVENTS.presenceChanged)
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/me/status',
      ...who.auth,
      payload: { statusText: 'on holiday', statusEmoji: '🏖️' },
    })
    expect(res.statusCode).toBe(200)
    expect((await announced).userId).toBe(who.user.id)

    const directory = directoryResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/directory', ...watcher.auth })).json(),
    )
    const found = directory.users.find((u) => u.id === who.user.id)
    expect(found?.statusText).toBe('on holiday')
    expect(found?.statusEmoji).toBe('🏖️')
  })

  it('is cleared by sending nothing', async () => {
    const who = await signedInFixture(app)
    const patch = (payload: Record<string, unknown>) =>
      app.inject({ method: 'PATCH', url: '/api/me/status', ...who.auth, payload })

    await patch({ statusText: 'busy', statusEmoji: '🔴' })
    await patch({ statusText: null, statusEmoji: null })

    const directory = directoryResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/directory', ...who.auth })).json(),
    )
    const found = directory.users.find((u) => u.id === who.user.id)
    expect(found?.statusText).toBeNull()
    expect(found?.statusEmoji).toBeNull()
  })

  it('refuses a status longer than the column', async () => {
    const who = await signedInFixture(app)
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/me/status',
      ...who.auth,
      payload: { statusText: 'x'.repeat(200), statusEmoji: null },
    })
    expect(res.statusCode).toBe(400)
  })

  /** The super-admin is a principal for the audit log, not somebody to message. */
  it('leaves the super-admin out of the directory', async () => {
    const who = await signedInFixture(app)
    await signedInFixture(app, { role: 'admin' })

    const directory = directoryResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/directory', ...who.auth })).json(),
    )
    expect(directory.users.every((u) => u.handle !== 'super-admin')).toBe(true)
  })
})
