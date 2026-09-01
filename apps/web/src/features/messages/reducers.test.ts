import { describe, expect, it } from 'vitest'
import type { Message } from '@scromble/shared'
import {
  addPending,
  applyChanges,
  applyLiveMessage,
  emptyChannel,
  prependScrollback,
  renderable,
  seedScrollback,
  threadReplies,
  type ChannelState,
} from './reducers.js'

const CHANNEL = '11111111-1111-1111-1111-111111111111'
const AUTHOR = '22222222-2222-2222-2222-222222222222'

function message(over: Partial<Message> & { seq: number }): Message {
  return {
    id: `msg-${over.seq}`,
    channelId: CHANNEL,
    authorId: AUTHOR,
    authorHandle: 'ada',
    authorDisplayName: 'Ada',
    body: `line ${over.seq}`,
    rev: over.seq,
    clientMsgId: `c-${over.seq}`,
    createdAt: new Date(2026, 0, 1, 0, 0, over.seq).toISOString(),
    editedAt: null,
    deletedAt: null,
    parentId: null,
    alsoSendToChannel: false,
    replyCount: 0,
    reactions: [],
    attachments: [],
    unfurl: null,
    ...over,
  }
}

const bodies = (state: ChannelState) =>
  renderable(state).map((r) => (r.kind === 'sent' ? r.message.body : `${r.message.body}…`))

const live = (state: ChannelState, ...messages: Message[]) =>
  messages.reduce(applyLiveMessage, state)

describe('applying live events', () => {
  it('follows the cursor up one at a time', () => {
    const state = live(emptyChannel(), message({ seq: 1 }), message({ seq: 2 }))

    expect(state.cursor).toBe(2)
    expect(state.gap).toBe(false)
    expect(bodies(state)).toEqual(['line 1', 'line 2'])
  })

  /**
   * The test that would have caught the bug this phase exists to avoid: an event goes
   * missing, the client must not quietly carry on as though nothing had.
   */
  it('notices a hole and refuses to advance the cursor over it', () => {
    const state = live(emptyChannel(), message({ seq: 1 }), message({ seq: 4 }))

    expect(state.gap).toBe(true)
    // Held at 1, so a backfill from here re-fetches 2, 3 and 4.
    expect(state.cursor).toBe(1)
  })

  it('closes the hole when the backfill arrives, without duplicating anything', () => {
    const withGap = live(emptyChannel(), message({ seq: 1 }), message({ seq: 4 }))

    const healed = applyChanges(withGap, {
      // The backfill re-sends 4 as well; absorbing is keyed on id, so it lands once.
      messages: [message({ seq: 2 }), message({ seq: 3 }), message({ seq: 4 })],
      hasMore: false,
      latestRev: 4,
    })

    expect(healed.gap).toBe(false)
    expect(healed.cursor).toBe(4)
    expect(bodies(healed)).toEqual(['line 1', 'line 2', 'line 3', 'line 4'])
  })

  it('absorbs a re-delivered event without showing it twice', () => {
    const once = live(emptyChannel(), message({ seq: 1 }), message({ seq: 2 }))
    const again = live(once, message({ seq: 2 }), message({ seq: 1 }))

    expect(bodies(again)).toEqual(['line 1', 'line 2'])
    expect(again.cursor).toBe(2)
    expect(again.gap).toBe(false)
  })

  it('keeps a backfill in progress marked until its last page lands', () => {
    const partial = applyChanges(emptyChannel(), {
      messages: [message({ seq: 1 })],
      hasMore: true,
      latestRev: 1,
    })
    expect(partial.gap).toBe(true)

    const rest = applyChanges(partial, {
      messages: [message({ seq: 2 })],
      hasMore: false,
      latestRev: 2,
    })
    expect(rest.gap).toBe(false)
    expect(rest.cursor).toBe(2)
  })

  it('never lets the cursor go backwards', () => {
    const ahead = applyChanges(emptyChannel(), { messages: [], hasMore: false, latestRev: 9 })
    const behind = applyChanges(ahead, { messages: [], hasMore: false, latestRev: 4 })

    expect(behind.cursor).toBe(9)
  })
})

describe('edits and deletions', () => {
  it('replaces the body in place, leaving the message where it was', () => {
    const state = live(emptyChannel(), message({ seq: 1 }), message({ seq: 2 }))

    const edited = applyLiveMessage(
      state,
      message({ seq: 1, rev: 3, body: 'line 1, corrected', editedAt: '2026-01-01T00:00:05.000Z' }),
    )

    expect(bodies(edited)).toEqual(['line 1, corrected', 'line 2'])
    expect(edited.cursor).toBe(3)
  })

  it('keeps a deleted message in place with no body, so the list does not jump', () => {
    const state = live(emptyChannel(), message({ seq: 1 }), message({ seq: 2 }))

    const deleted = applyLiveMessage(
      state,
      message({ seq: 1, rev: 3, body: null, deletedAt: '2026-01-01T00:00:05.000Z' }),
    )

    const rendered = renderable(deleted)
    expect(rendered).toHaveLength(2)
    expect(rendered[0]?.kind === 'sent' && rendered[0].message.body).toBeNull()
  })
})

describe('optimistic sends', () => {
  const pending = {
    clientMsgId: 'c-1',
    body: 'line 1',
    authorId: AUTHOR,
    authorHandle: 'ada',
    authorDisplayName: 'Ada',
    createdAt: new Date(2026, 0, 1, 0, 0, 1).toISOString(),
    failed: false,
    parentId: null,
    attachments: [],
  }

  it('shows the message immediately, at the bottom', () => {
    const state = addPending(live(emptyChannel(), message({ seq: 1 })), {
      ...pending,
      clientMsgId: 'c-99',
      body: 'just typed',
    })

    expect(bodies(state)).toEqual(['line 1', 'just typed…'])
  })

  /** The sender must never see their own message twice as the echo overtakes it. */
  it('retires the pending copy when the real one arrives', () => {
    const optimistic = addPending(emptyChannel(), pending)
    const confirmed = applyLiveMessage(optimistic, message({ seq: 1 }))

    expect(bodies(confirmed)).toEqual(['line 1'])
    expect(Object.keys(confirmed.pending)).toEqual([])
  })

  /** Two clients can mint the same key; only the author's own copy may be retired. */
  it('leaves a pending copy alone when someone else used the same key', () => {
    const optimistic = addPending(emptyChannel(), pending)
    const other = applyLiveMessage(
      optimistic,
      message({ seq: 1, authorId: 'someone-else', clientMsgId: 'c-1' }),
    )

    expect(Object.keys(other.pending)).toEqual(['c-1'])
  })

  it('retires it just the same when it comes back over REST after a retry', () => {
    const optimistic = addPending(emptyChannel(), pending)
    const confirmed = applyChanges(optimistic, {
      messages: [message({ seq: 1 })],
      hasMore: false,
      latestRev: 1,
    })

    expect(Object.keys(confirmed.pending)).toEqual([])
    expect(bodies(confirmed)).toEqual(['line 1'])
  })
})

describe('scrollback', () => {
  it('establishes the cursor from the first page', () => {
    const state = seedScrollback(emptyChannel(), {
      messages: [message({ seq: 4 }), message({ seq: 5 })],
      hasMore: true,
      latestRev: 5,
    })

    expect(state.cursor).toBe(5)
    expect(state.oldestSeq).toBe(4)
    expect(state.hasMore).toBe(true)
    expect(state.loaded).toBe(true)
  })

  /**
   * Reaching backwards says nothing about whether everything newer has arrived, so an
   * older page must not touch the cursor — moving it here would skip whatever landed
   * while the page was in flight.
   */
  it('does not move the cursor when an older page is prepended', () => {
    const seeded = seedScrollback(emptyChannel(), {
      messages: [message({ seq: 4 }), message({ seq: 5 })],
      hasMore: true,
      latestRev: 5,
    })

    const older = prependScrollback(seeded, {
      messages: [message({ seq: 1 }), message({ seq: 2 }), message({ seq: 3 })],
      hasMore: false,
      latestRev: 3,
    })

    expect(older.cursor).toBe(5)
    expect(older.oldestSeq).toBe(1)
    expect(older.hasMore).toBe(false)
    expect(bodies(older)).toEqual(['line 1', 'line 2', 'line 3', 'line 4', 'line 5'])
  })
})

/**
 * The acceptance criterion for the phase, played out on the reducer: a client goes away
 * mid-conversation, things happen without it, and it comes back. Every message exactly
 * once, in order, with the edit and the deletion applied.
 */
describe('a client that was disconnected mid-conversation', () => {
  it('comes back with no gaps and no duplicates', () => {
    let state = seedScrollback(emptyChannel(), {
      messages: [message({ seq: 1 }), message({ seq: 2 })],
      hasMore: false,
      latestRev: 2,
    })

    // Offline: revs 3 (new), 4 (edit of 1), 5 (delete of 2), 6 (new) are all missed.

    // Back online. One live event arrives before the backfill lands.
    state = applyLiveMessage(state, message({ seq: 6 }))
    expect(state.gap).toBe(true)

    state = applyChanges(state, {
      messages: [
        message({ seq: 3 }),
        message({ seq: 1, rev: 4, body: 'line 1, corrected' }),
        message({ seq: 2, rev: 5, body: null, deletedAt: '2026-01-01T00:01:00.000Z' }),
        message({ seq: 6 }),
      ],
      hasMore: false,
      latestRev: 6,
    })

    expect(state.gap).toBe(false)
    expect(state.cursor).toBe(6)

    const rendered = renderable(state)
    expect(rendered.map((r) => (r.kind === 'sent' ? r.message.seq : null))).toEqual([1, 2, 3, 6])
    expect(rendered.map((r) => (r.kind === 'sent' ? r.message.body : null))).toEqual([
      'line 1, corrected',
      // Deleted while it was away, and it learned that from the same one request.
      null,
      'line 3',
      'line 6',
    ])
  })
})

/**
 * Thread replies travel in the same backfill as everything else and live in the same
 * store, so the separation between "in the channel" and "in a thread" is made here, at
 * render time, rather than by keeping two copies of the truth.
 */
describe('threads and the channel view', () => {
  const reply = (seq: number, parentId: string, over: Partial<Message> = {}) =>
    message({ seq, parentId, ...over })

  it('keeps a reply out of the channel', () => {
    const state = live(emptyChannel(), message({ seq: 1 }), reply(2, 'msg-1'))

    expect(renderable(state).map((r) => r.key)).toEqual(['msg-1'])
    expect(threadReplies(state, 'msg-1').map((r) => r.key)).toEqual(['msg-2'])
  })

  it('shows a reply in both places when it was also sent to the channel', () => {
    const state = live(
      emptyChannel(),
      message({ seq: 1 }),
      reply(2, 'msg-1', { alsoSendToChannel: true }),
    )

    expect(renderable(state).map((r) => r.key)).toEqual(['msg-1', 'msg-2'])
    expect(threadReplies(state, 'msg-1').map((r) => r.key)).toEqual(['msg-2'])
  })

  it('puts an optimistic reply in its thread rather than in the channel', () => {
    const state = addPending(live(emptyChannel(), message({ seq: 1 })), {
      clientMsgId: 'pending-reply',
      body: 'answering',
      authorId: AUTHOR,
      authorHandle: 'ada',
      authorDisplayName: 'Ada',
      createdAt: new Date(2026, 0, 1, 0, 1).toISOString(),
      failed: false,
      parentId: 'msg-1',
      attachments: [],
    })

    expect(renderable(state).map((r) => r.key)).toEqual(['msg-1'])
    expect(threadReplies(state, 'msg-1').map((r) => r.key)).toEqual(['pending-reply'])
  })

  /** A reply count is a property of the parent, so it arrives as an updated parent. */
  it('updates the parent in place when its reply count changes', () => {
    let state = live(emptyChannel(), message({ seq: 1, replyCount: 0 }))
    state = applyLiveMessage(state, message({ seq: 1, rev: 2, replyCount: 1 }))

    const parent = renderable(state)[0]
    expect(parent?.kind === 'sent' && parent.message.replyCount).toBe(1)
    expect(state.cursor).toBe(2)
  })
})
