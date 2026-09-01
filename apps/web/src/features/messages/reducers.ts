import type { Message, MessageChanges, MessagePage } from '@scromble/shared'

/** A message this client has sent but not yet seen come back from the server. */
export type PendingMessage = {
  clientMsgId: string
  body: string
  authorId: string
  authorHandle: string
  authorDisplayName: string
  createdAt: string
  failed: boolean
}

export type ChannelState = {
  messages: Record<string, Message>
  pending: Record<string, PendingMessage>
  /**
   * The highest `rev` below which nothing is missing — the cursor a backfill resumes
   * from. It only ever advances over a contiguous run, which is what makes it safe to
   * resume from: everything at or under it is known to have been applied.
   */
  cursor: number
  /** Set when a live event arrived above the cursor with a hole under it. */
  gap: boolean
  /** Lowest `seq` held, i.e. where the next page of scrollback starts from. */
  oldestSeq: number | null
  hasMore: boolean
  loaded: boolean
}

export const emptyChannel = (): ChannelState => ({
  messages: {},
  pending: {},
  cursor: 0,
  gap: false,
  oldestSeq: null,
  hasMore: false,
  loaded: false,
})

/**
 * Upsert by id, and retire the optimistic copy the sender is looking at. Doing both in
 * one step is what stops a sender briefly seeing their own message twice — once as the
 * pending copy and once as the echo that came back over the socket.
 */
function absorb(state: ChannelState, incoming: Message[]): ChannelState {
  if (incoming.length === 0) return state

  const messages = { ...state.messages }
  const pending = { ...state.pending }

  for (const message of incoming) {
    messages[message.id] = message
    const mine = pending[message.clientMsgId]
    if (mine && mine.authorId === message.authorId) delete pending[message.clientMsgId]
  }

  return { ...state, messages, pending }
}

/**
 * One live event.
 *
 * The three cases are the whole of "no gaps, no duplicates". A rev one above the cursor
 * is the next thing that happened, so the cursor follows it. A rev at or below the
 * cursor is something already applied — absorbed again, harmlessly, because absorbing
 * is keyed on id. Anything higher means an event went missing in between: the message
 * is kept, but the cursor stays put and a backfill is owed, so the missing ones get
 * fetched rather than silently skipped.
 *
 * The numbers are dense (the server allocates them under a per-channel row lock), so
 * "one above" is an exact test rather than a guess about timing.
 */
export function applyLiveMessage(state: ChannelState, message: Message): ChannelState {
  const absorbed = absorb(state, [message])

  if (message.rev === state.cursor + 1) return { ...absorbed, cursor: message.rev }
  if (message.rev <= state.cursor) return absorbed
  return { ...absorbed, gap: true }
}

/** A backfill page. `latestRev` is the server's own conservative cursor — trust it. */
export function applyChanges(state: ChannelState, page: MessageChanges): ChannelState {
  return {
    ...absorb(state, page.messages),
    cursor: Math.max(state.cursor, page.latestRev),
    // More waiting means the client still owes itself another round.
    gap: page.hasMore,
  }
}

/** The first page of a cold load: it establishes the cursor everything else builds on. */
export function seedScrollback(state: ChannelState, page: MessagePage): ChannelState {
  return {
    ...absorb(state, page.messages),
    cursor: Math.max(state.cursor, page.latestRev),
    gap: false,
    oldestSeq: page.messages[0]?.seq ?? null,
    hasMore: page.hasMore,
    loaded: true,
  }
}

/**
 * An older page. Deliberately leaves the cursor alone: reaching further back says
 * nothing about whether everything newer has been applied, and moving the cursor on the
 * strength of it would skip whatever arrived in the meantime.
 */
export function prependScrollback(state: ChannelState, page: MessagePage): ChannelState {
  const oldest = page.messages[0]?.seq ?? null
  return {
    ...absorb(state, page.messages),
    oldestSeq:
      oldest === null ? state.oldestSeq : Math.min(oldest, state.oldestSeq ?? Number.MAX_SAFE_INTEGER),
    hasMore: page.hasMore,
  }
}

export function addPending(state: ChannelState, message: PendingMessage): ChannelState {
  return { ...state, pending: { ...state.pending, [message.clientMsgId]: message } }
}

export function markPendingFailed(state: ChannelState, clientMsgId: string): ChannelState {
  const mine = state.pending[clientMsgId]
  if (!mine) return state
  return { ...state, pending: { ...state.pending, [clientMsgId]: { ...mine, failed: true } } }
}

export function dropPending(state: ChannelState, clientMsgId: string): ChannelState {
  if (!state.pending[clientMsgId]) return state
  const pending = { ...state.pending }
  delete pending[clientMsgId]
  return { ...state, pending }
}

export type Rendered =
  | { kind: 'sent'; key: string; message: Message }
  | { kind: 'pending'; key: string; message: PendingMessage }

/**
 * What the channel actually shows: confirmed messages in channel order, then this
 * client's own unconfirmed ones at the bottom, which is where the sender expects them.
 */
export function renderable(state: ChannelState): Rendered[] {
  const sent = Object.values(state.messages)
    .sort((a, b) => a.seq - b.seq)
    .map((message): Rendered => ({ kind: 'sent', key: message.id, message }))

  const pending = Object.values(state.pending)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((message): Rendered => ({ kind: 'pending', key: message.clientMsgId, message }))

  return [...sent, ...pending]
}
