import { describe, expect, it } from 'vitest'
import { decideNotifications, shouldPush } from './decide.js'
import type { ResolvedMention } from '../mentions/service.js'

const AUTHOR = 'author'
const ADA = 'ada'
const GRACE = 'grace'

const decide = (over: {
  channelKind?: 'public' | 'private' | 'dm' | 'group_dm'
  mentions?: ResolvedMention[]
  recipients?: Array<{ userId: string; muted: boolean }>
  online?: string[]
}) =>
  decideNotifications({
    authorId: AUTHOR,
    channelKind: over.channelKind ?? 'public',
    mentions: over.mentions ?? [],
    recipients: over.recipients ?? [
      { userId: AUTHOR, muted: false },
      { userId: ADA, muted: false },
    ],
    onlineUserIds: new Set(over.online ?? []),
  })

const reasonFor = (
  notifications: ReturnType<typeof decide>,
  userId: string,
): string | undefined => notifications.find((n) => n.userId === userId)?.reason

describe('who hears about a message', () => {
  it('tells the other members and never the author', () => {
    const out = decide({})

    expect(out.map((n) => n.userId)).toEqual([ADA])
    expect(reasonFor(out, ADA)).toBe('message')
  })

  it('calls a DM direct rather than ordinary traffic', () => {
    expect(reasonFor(decide({ channelKind: 'dm' }), ADA)).toBe('direct')
    expect(reasonFor(decide({ channelKind: 'group_dm' }), ADA)).toBe('direct')
  })

  it('calls it a mention when somebody was named', () => {
    const out = decide({ mentions: [{ kind: 'user', userId: ADA }] })
    expect(reasonFor(out, ADA)).toBe('mention')
  })

  it('mentions everyone for @channel', () => {
    const out = decide({
      mentions: [{ kind: 'channel', userId: null }],
      recipients: [
        { userId: AUTHOR, muted: false },
        { userId: ADA, muted: false },
        { userId: GRACE, muted: false },
      ],
    })

    expect(out.map((n) => n.reason)).toEqual(['mention', 'mention'])
  })

  /**
   * The distinction between @here and @channel is entirely about when it was sent, which
   * is why presence has to be an input to this decision rather than looked up later.
   */
  it('mentions only the people online for @here', () => {
    const out = decide({
      mentions: [{ kind: 'here', userId: null }],
      recipients: [
        { userId: ADA, muted: false },
        { userId: GRACE, muted: false },
      ],
      online: [ADA],
    })

    expect(reasonFor(out, ADA)).toBe('mention')
    expect(reasonFor(out, GRACE)).toBe('message')
  })

  it('does not notify the author even when the author is named', () => {
    const out = decide({ mentions: [{ kind: 'user', userId: AUTHOR }] })
    expect(out.map((n) => n.userId)).toEqual([ADA])
  })
})

/**
 * The rule the phase is judged on: a mute means "I am not reading this room", not
 * "do not contact me".
 */
describe('what a mute silences', () => {
  const muted = [
    { userId: AUTHOR, muted: false },
    { userId: ADA, muted: true },
  ]

  it('silences ordinary channel traffic', () => {
    expect(decide({ recipients: muted })).toEqual([])
  })

  it('does not silence a mention', () => {
    const out = decide({ recipients: muted, mentions: [{ kind: 'user', userId: ADA }] })
    expect(reasonFor(out, ADA)).toBe('mention')
  })

  it('does not silence @channel or @here', () => {
    expect(reasonFor(decide({ recipients: muted, mentions: [{ kind: 'channel', userId: null }] }), ADA)).toBe(
      'mention',
    )
    expect(
      reasonFor(
        decide({ recipients: muted, mentions: [{ kind: 'here', userId: null }], online: [ADA] }),
        ADA,
      ),
    ).toBe('mention')
  })

  it('does not silence a DM', () => {
    expect(reasonFor(decide({ recipients: muted, channelKind: 'dm' }), ADA)).toBe('direct')
  })
})

describe('when a push is worth spending', () => {
  /** Being named is worth interrupting someone for, wherever they are. */
  it('always pushes a mention, even to somebody watching', () => {
    expect(shouldPush({ userId: ADA, reason: 'mention' }, true)).toBe(true)
    expect(shouldPush({ userId: ADA, reason: 'mention' }, false)).toBe(true)
  })

  /** Pushing a message to somebody who is watching it arrive is noise. */
  it('holds back everything else while they are online', () => {
    expect(shouldPush({ userId: ADA, reason: 'message' }, true)).toBe(false)
    expect(shouldPush({ userId: ADA, reason: 'direct' }, true)).toBe(false)

    expect(shouldPush({ userId: ADA, reason: 'message' }, false)).toBe(true)
    expect(shouldPush({ userId: ADA, reason: 'direct' }, false)).toBe(true)
  })
})
