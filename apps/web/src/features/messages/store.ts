import { create } from 'zustand'
import { MESSAGE_PAGE_SIZE, type Message, type SessionUser } from '@scromble/shared'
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

export function receiveLive(message: Message): void {
  const before = stateOf(message.channelId)
  // Nothing has been loaded for this channel yet, so there is no cursor to reason
  // against; the cold load will fetch it in order.
  if (!before.loaded) return

  update(message.channelId, (prev) => applyLiveMessage(prev, message))

  // The event arrived above a hole. Close it from the REST twin rather than hoping.
  if (stateOf(message.channelId).gap) void backfill(message.channelId)
}

async function deliver(channelId: string, clientMsgId: string, body: string): Promise<void> {
  try {
    const message = await api.sendMessage(channelId, { body, clientMsgId })
    // The socket echo usually retires the pending copy first; doing it here as well
    // means a client with no socket at all still sees its own message land.
    update(channelId, (prev) => applyLiveMessage(prev, message))
  } catch {
    update(channelId, (prev) => markPendingFailed(prev, clientMsgId))
  }
}

/** Optimistic send: the message is on screen before the server has heard about it. */
export async function send(channelId: string, body: string, user: SessionUser): Promise<void> {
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
    }),
  )

  await deliver(channelId, clientMsgId, body)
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

  update(channelId, (prev) =>
    addPending(prev, { ...pending, failed: false }),
  )
  await deliver(channelId, clientMsgId, pending.body)
}

export function discardPending(channelId: string, clientMsgId: string): void {
  update(channelId, (prev) => dropPending(prev, clientMsgId))
}

/** Signing out must not leave the next person's session looking at these. */
export function clearMessages(): void {
  useMessageStore.setState({ channels: {}, loading: {} })
}
