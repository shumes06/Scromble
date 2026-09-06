import { create } from 'zustand'
import { MESSAGE_PAGE_SIZE, type Attachment, type Message, type SessionUser } from '@scromble/shared'
import * as api from '../../lib/api.js'
import {
  addPending,
  applyChanges,
  applyLiveMessage,
  dropPending,
  emptyChannel,
  markPendingFailed,
  prependScrollback,
  seedScrollback,
  type ChannelState,
} from './reducers.js'

type Store = {
  channels: Record<string, ChannelState>
  loading: Record<string, boolean>
}

export const useMessageStore = create<Store>(() => ({ channels: {}, loading: {} }))

const stateOf = (channelId: string): ChannelState =>
  useMessageStore.getState().channels[channelId] ?? emptyChannel()

function update(channelId: string, next: (prev: ChannelState) => ChannelState): void {
  useMessageStore.setState((store) => ({
    channels: { ...store.channels, [channelId]: next(store.channels[channelId] ?? emptyChannel()) },
  }))
}

const setLoading = (channelId: string, value: boolean): void =>
  useMessageStore.setState((store) => ({ loading: { ...store.loading, [channelId]: value } }))

/** Cold load. Works with no socket at all, which is the point of the REST twin. */
export async function loadChannel(channelId: string): Promise<void> {
  setLoading(channelId, true)
  try {
    const page = await api.fetchMessages(channelId, { limit: MESSAGE_PAGE_SIZE })
    update(channelId, (prev) => seedScrollback(prev, page))
  } finally {
    setLoading(channelId, false)
  }
}

/**
 * A thread's replies, folded into the same channel state everything else lives in.
 *
 * They are keyed by id alongside the channel's own messages, so a reply that arrives
 * over the socket and a reply that arrives from this fetch are the same upsert — and
 * the thread view is a filter over the store rather than a second copy of it.
 */
export async function loadThread(channelId: string, parentId: string): Promise<void> {
  const { parent, replies } = await api.fetchThread(parentId)
  update(channelId, (prev) => absorbMessages(prev, [parent, ...replies]))
}

export async function loadOlder(channelId: string): Promise<void> {
  const state = stateOf(channelId)
  if (!state.hasMore || state.oldestSeq === null) return

  const page = await api.fetchMessages(channelId, {
    before: state.oldestSeq,
    limit: MESSAGE_PAGE_SIZE,
  })
  update(channelId, (prev) => prependScrollback(prev, page))
}

/**
 * Catch-up. Loops until the server says there is nothing above the cursor, so a client
 * that was away for a long time converges rather than settling one page short.
 */
export async function backfill(channelId: string): Promise<void> {
  const start = stateOf(channelId)
  if (!start.loaded) return

  for (let round = 0; round < 50; round++) {
    const cursor = stateOf(channelId).cursor
    const page = await api.fetchChanges(channelId, cursor)
    update(channelId, (prev) => applyChanges(prev, page))
    if (!page.hasMore) return
  }
}

/** Every channel this session has open — a reconnect leaves all of them behind. */
export async function backfillAll(): Promise<void> {
  const ids = Object.entries(useMessageStore.getState().channels)
    .filter(([, state]) => state.loaded)
    .map(([id]) => id)

  await Promise.all(ids.map((id) => backfill(id).catch(() => undefined)))
}

/** Upsert without touching the cursor: these arrived by request, not in rev order. */
function absorbMessages(state: ChannelState, incoming: Message[]): ChannelState {
  return incoming.reduce(
    (acc, message) => ({ ...acc, messages: { ...acc.messages, [message.id]: message } }),
    state,
  )
}

export function receiveLive(message: Message): void {
  const before = stateOf(message.channelId)
  // Nothing has been loaded for this channel yet, so there is no cursor to reason
  // against; the cold load will fetch it in order.
  if (!before.loaded) return

  update(message.channelId, (prev) => applyLiveMessage(prev, message))

  // The event arrived above a hole. Close it from the REST twin rather than hoping.
  if (stateOf(message.channelId).gap) void backfill(message.channelId)
}

async function deliver(
  channelId: string,
  clientMsgId: string,
  body: string,
  opts: { attachments?: Attachment[]; parentId?: string; alsoSendToChannel?: boolean } = {},
): Promise<void> {
  try {
    const message = await api.sendMessage(channelId, {
      body,
      clientMsgId,
      ...(opts.attachments?.length ? { attachmentIds: opts.attachments.map((a) => a.id) } : {}),
      ...(opts.parentId ? { parentId: opts.parentId } : {}),
      ...(opts.alsoSendToChannel ? { alsoSendToChannel: true } : {}),
    })
    // The socket echo usually retires the pending copy first; doing it here as well
    // means a client with no socket at all still sees its own message land.
    update(channelId, (prev) => applyLiveMessage(prev, message))
  } catch {
    update(channelId, (prev) => markPendingFailed(prev, clientMsgId))
  }
}

/** Optimistic send: the message is on screen before the server has heard about it. */
export async function send(
  channelId: string,
  body: string,
  user: SessionUser,
  opts: { attachments?: Attachment[]; parentId?: string; alsoSendToChannel?: boolean } = {},
): Promise<void> {
  const clientMsgId = crypto.randomUUID()

  update(channelId, (prev) =>
    addPending(prev, {
      clientMsgId,
      body,
      authorId: user.id,
      authorHandle: user.handle,
      authorDisplayName: user.displayName,
      createdAt: new Date().toISOString(),
      failed: false,
      parentId: opts.parentId ?? null,
      // Already uploaded by the time this runs, so the optimistic copy shows the real
      // image rather than a placeholder that swaps out a moment later.
      attachments: opts.attachments ?? [],
    }),
  )

  await deliver(channelId, clientMsgId, body, opts)
}

/**
 * Retry keeps the original key. A send that appeared to fail may well have reached the
 * server — the response is what went missing, not necessarily the request — so a fresh
 * key here is precisely how you get two copies of one message. Reusing it means the
 * server recognises the retry and hands back the message it already stored.
 */
export async function retry(channelId: string, clientMsgId: string): Promise<void> {
  const pending = stateOf(channelId).pending[clientMsgId]
  if (!pending) return

  update(channelId, (prev) => addPending(prev, { ...pending, failed: false }))
  await deliver(channelId, clientMsgId, pending.body, {
    attachments: pending.attachments,
    ...(pending.parentId ? { parentId: pending.parentId } : {}),
  })
}

/** Toggling is idempotent per person, so a double tap cannot leave two reactions. */
export async function react(channelId: string, messageId: string, emoji: string): Promise<void> {
  const message = await api.toggleReaction(messageId, emoji)
  // The socket echo usually arrives first; applying it here as well means a client with
  // no socket still sees its own reaction land.
  update(channelId, (prev) => applyLiveMessage(prev, message))
}

export function discardPending(channelId: string, clientMsgId: string): void {
  update(channelId, (prev) => dropPending(prev, clientMsgId))
}

/** Signing out must not leave the next person's session looking at these. */
export function clearMessages(): void {
  useMessageStore.setState({ channels: {}, loading: {} })
}


/**
 * Moves the read cursor to the newest message this client holds for a channel.
 *
 * The server refuses to move it backwards, so this is safe to call as often as it is
 * convenient — two tabs cannot un-read each other's progress. Sent by id rather than by
 * seq because the cursor is a foreign key: the column names a message, which is what makes
 * it survive a renumbering that never happens and a deletion that does.
 */
export async function markReadUpTo(channelId: string): Promise<void> {
  const state = stateOf(channelId)
  const newest = Object.values(state.messages).reduce<Message | null>(
    (best, message) => (best === null || message.seq > best.seq ? message : best),
    null,
  )
  if (!newest) return

  await api.markRead(channelId, { messageId: newest.id }).catch(() => undefined)
}
