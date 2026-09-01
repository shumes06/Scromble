import { useEffect, useState } from 'react'
import type { Channel, SessionUser } from '@scromble/shared'
import * as api from '../../lib/api.js'
import { ApiError } from '../../lib/api.js'
import { emptyChannel } from './reducers.js'
import { discardPending, loadChannel, loadOlder, retry, send, useMessageStore } from './store.js'
import { MessageList } from './MessageList.js'
import {
  useAddChannelMember,
  useArchiveChannel,
  useJoinChannel,
  useLeaveChannel,
} from '../channels/useChannels.js'

function Composer({ channel, viewer }: { channel: Channel; viewer: SessionUser }) {
  const [body, setBody] = useState('')

  return (
    <form
      className="flex gap-2 border-t border-neutral-200 p-3"
      onSubmit={(e) => {
        e.preventDefault()
        const text = body.trim()
        if (!text) return
        // Cleared immediately: the optimistic copy is already in the list, so the box
        // being empty is the truthful state even before the server has answered.
        setBody('')
        void send(channel.id, text, viewer)
      }}
    >
      <input
        aria-label="Message"
        data-testid="composer"
        placeholder={`Message #${channel.name}`}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        className="flex-1 rounded border border-neutral-300 px-2 py-1.5 text-sm"
      />
      <button
        type="submit"
        disabled={!body.trim()}
        className="rounded bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
      >
        Send
      </button>
    </form>
  )
}

function Header({ channel, viewer }: { channel: Channel; viewer: SessionUser }) {
  const [handle, setHandle] = useState('')
  const join = useJoinChannel()
  const leave = useLeaveChannel()
  const archive = useArchiveChannel()
  const addMember = useAddChannelMember()

  const canAdminister = channel.role === 'owner' || viewer.role === 'admin'

  return (
    <header className="flex flex-wrap items-center gap-2 border-b border-neutral-200 p-3">
      <h1 className="text-sm font-semibold" data-testid="channel-name">
        {channel.kind === 'private' ? '🔒' : '#'} {channel.name}
      </h1>
      {channel.topic && <p className="text-xs text-neutral-500">{channel.topic}</p>}
      <span className="text-xs text-neutral-400">{channel.memberCount} members</span>
      {channel.archivedAt && (
        <span data-testid="archived-badge" className="text-xs text-amber-700">
          archived — read only
        </span>
      )}

      <div className="ml-auto flex items-center gap-2">
        {!channel.joined && !channel.archivedAt && channel.kind === 'public' && (
          <button
            type="button"
            data-testid="join-channel"
            onClick={() => join.mutate(channel.id)}
            className="rounded bg-neutral-900 px-2 py-1 text-xs text-white"
          >
            Join
          </button>
        )}
        {channel.joined && (
          <button
            type="button"
            data-testid="leave-channel"
            onClick={() => leave.mutate(channel.id)}
            className="rounded border border-neutral-300 px-2 py-1 text-xs"
          >
            Leave
          </button>
        )}
        {canAdminister && !channel.archivedAt && (
          <button
            type="button"
            data-testid="archive-channel"
            onClick={() => archive.mutate(channel.id)}
            className="rounded border border-neutral-300 px-2 py-1 text-xs"
          >
            Archive
          </button>
        )}
      </div>

      {/* Private channels have no invite of their own: someone inside adds you. */}
      {channel.kind === 'private' && channel.joined && !channel.archivedAt && (
        <form
          className="flex w-full gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!handle.trim()) return
            addMember.mutate(
              { ref: channel.id, handle: handle.trim().toLowerCase() },
              { onSuccess: () => setHandle('') },
            )
          }}
        >
          <input
            aria-label="Add member by handle"
            placeholder="handle"
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
            className="rounded border border-neutral-300 px-2 py-1 text-xs"
          />
          <button type="submit" className="rounded border border-neutral-300 px-2 py-1 text-xs">
            Add member
          </button>
          {addMember.error && (
            <span role="alert" className="text-xs text-red-600">
              {addMember.error instanceof ApiError ? addMember.error.message : 'Could not add'}
            </span>
          )}
        </form>
      )}
    </header>
  )
}

export function ChannelView({ channel, viewer }: { channel: Channel; viewer: SessionUser }) {
  const state = useMessageStore((s) => s.channels[channel.id]) ?? emptyChannel()
  const loading = useMessageStore((s) => s.loading[channel.id]) ?? false

  // The cold load. Nothing here depends on a socket having connected.
  useEffect(() => {
    if (!state.loaded && !loading) void loadChannel(channel.id)
  }, [channel.id, state.loaded, loading])

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <Header channel={channel} viewer={viewer} />

      {!state.loaded && loading ? (
        <p className="p-3 text-sm text-neutral-500">Loading messages…</p>
      ) : (
        <MessageList
          state={state}
          viewer={viewer}
          onLoadOlder={() => void loadOlder(channel.id)}
          onEdit={(id, body) => void api.editMessage(id, body)}
          onDelete={(id) => void api.deleteMessage(id)}
          // Retries reuse the original key, so a send whose response went missing is
          // recognised rather than duplicated.
          onRetry={(clientMsgId) => void retry(channel.id, clientMsgId)}
          onDiscard={(clientMsgId) => discardPending(channel.id, clientMsgId)}
        />
      )}

      {channel.joined && !channel.archivedAt ? (
        <Composer channel={channel} viewer={viewer} />
      ) : (
        <p className="border-t border-neutral-200 p-3 text-sm text-neutral-500">
          {channel.archivedAt
            ? 'This channel is archived.'
            : 'Join this channel to post in it.'}
        </p>
      )}
    </section>
  )
}
