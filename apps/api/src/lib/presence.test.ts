import { describe, expect, it } from 'vitest'
import { PRESENCE_TTL_MS, TYPING_TTL_MS } from '@scromble/shared'
import { InMemoryPresenceStore } from './presence.js'

/** Every test passes its own `now`, so none of them waits for a real clock. */
const T0 = 1_000_000

describe('presence', () => {
  it('is online while a socket keeps saying so', () => {
    const store = new InMemoryPresenceStore()
    store.heartbeat('ada', 'socket-1', 'online', T0)

    expect(store.stateOf('ada')).toBe('online')
    expect(store.present()).toEqual([{ userId: 'ada', state: 'online' }])
  })

  it('is nothing at all for someone who never connected', () => {
    expect(new InMemoryPresenceStore().stateOf('nobody')).toBeNull()
  })

  /** A closed tab is the common case and must not wait for a timer. */
  it('goes offline the moment the last socket closes', () => {
    const store = new InMemoryPresenceStore()
    store.heartbeat('ada', 'socket-1', 'online', T0)
    store.dropSocket('socket-1')

    expect(store.stateOf('ada')).toBeNull()
  })

  it('stays online while another tab is still open', () => {
    const store = new InMemoryPresenceStore()
    store.heartbeat('ada', 'laptop', 'online', T0)
    store.heartbeat('ada', 'phone', 'online', T0)

    store.dropSocket('laptop')
    expect(store.stateOf('ada')).toBe('online')

    store.dropSocket('phone')
    expect(store.stateOf('ada')).toBeNull()
  })

  /**
   * The backstop for a connection that died without saying so. This is the window the
   * roadmap's acceptance criterion names.
   */
  it('expires a heartbeat that stopped arriving', () => {
    const store = new InMemoryPresenceStore()
    store.heartbeat('ada', 'socket-1', 'online', T0)

    // Still inside the window.
    expect(store.sweep(T0 + PRESENCE_TTL_MS - 1).offline).toEqual([])
    expect(store.stateOf('ada')).toBe('online')

    const swept = store.sweep(T0 + PRESENCE_TTL_MS + 1)
    expect(swept.offline).toEqual(['ada'])
    expect(store.stateOf('ada')).toBeNull()
  })

  it('does not report someone offline twice', () => {
    const store = new InMemoryPresenceStore()
    store.heartbeat('ada', 'socket-1', 'online', T0)

    expect(store.sweep(T0 + PRESENCE_TTL_MS + 1).offline).toEqual(['ada'])
    expect(store.sweep(T0 + PRESENCE_TTL_MS + 2).offline).toEqual([])
  })

  it('keeps someone online whose heartbeat kept coming', () => {
    const store = new InMemoryPresenceStore()
    store.heartbeat('ada', 'socket-1', 'online', T0)
    store.heartbeat('ada', 'socket-1', 'online', T0 + PRESENCE_TTL_MS - 1)

    expect(store.sweep(T0 + PRESENCE_TTL_MS + 1).offline).toEqual([])
    expect(store.stateOf('ada')).toBe('online')
  })

  /** A laptop in front of you outranks a phone in your pocket. */
  it('reports the most present of several connections', () => {
    const store = new InMemoryPresenceStore()
    store.heartbeat('ada', 'phone', 'away', T0)
    expect(store.stateOf('ada')).toBe('away')

    store.heartbeat('ada', 'laptop', 'online', T0)
    expect(store.stateOf('ada')).toBe('online')
    expect(store.present()).toEqual([{ userId: 'ada', state: 'online' }])

    store.dropSocket('laptop')
    expect(store.stateOf('ada')).toBe('away')
  })
})

describe('typing', () => {
  it('lists whoever is typing right now', () => {
    const store = new InMemoryPresenceStore()
    store.markTyping('general', 'ada', T0)
    store.markTyping('general', 'grace', T0)

    expect(store.typingIn('general', T0).sort()).toEqual(['ada', 'grace'])
    expect(store.typingIn('random', T0)).toEqual([])
  })

  it('expires on its own, without anyone saying stop', () => {
    const store = new InMemoryPresenceStore()
    store.markTyping('general', 'ada', T0)

    expect(store.typingIn('general', T0 + TYPING_TTL_MS - 1)).toEqual(['ada'])
    expect(store.typingIn('general', T0 + TYPING_TTL_MS + 1)).toEqual([])
  })

  it('reports which channels changed when it expires', () => {
    const store = new InMemoryPresenceStore()
    store.markTyping('general', 'ada', T0)
    store.markTyping('random', 'grace', T0)

    expect(store.sweep(T0 + 1).typingChanged).toEqual([])

    const swept = store.sweep(T0 + TYPING_TTL_MS + 1)
    expect(swept.typingChanged.sort()).toEqual(['general', 'random'])
    // And having reported it once, it has nothing left to report.
    expect(store.sweep(T0 + TYPING_TTL_MS + 2).typingChanged).toEqual([])
  })

  /** Posting is the end of typing, whatever the timer says. */
  it('is cleared by sending the message', () => {
    const store = new InMemoryPresenceStore()
    store.markTyping('general', 'ada', T0)
    store.clearTyping('general', 'ada')

    expect(store.typingIn('general', T0)).toEqual([])
  })

  it('keeps channels apart', () => {
    const store = new InMemoryPresenceStore()
    store.markTyping('general', 'ada', T0)
    store.clearTyping('random', 'ada')

    expect(store.typingIn('general', T0)).toEqual(['ada'])
  })
})
