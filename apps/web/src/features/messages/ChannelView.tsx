import { useEffect, useMemo, useState } from 'react'
import type { Channel, SessionUser } from '@scromble/shared'
import { channelLabel } from '@scromble/shared'
import { ApiError } from '../../lib/api.js'
import {
  useAddChannelMember,
  useArchiveChannel,
  useJoinChannel,
  useLeaveChannel,
} from '../channels/useChannels.js'
import { useCustomEmoji } from '../emoji/useCustomEmoji.js'
import { TypingIndicator } from '../presence/TypingIndicator.js'
import { useDirectory } from '../presence/usePresence.js'
import { useMuteChannel } from '../channels/useChannels.js'
import { Composer } from './Composer.js'
import { MessageList } from './MessageList.js'
import { ThreadPanel } from './ThreadPanel.js'
import { emptyChannel } from './reducers.js'
import {
  discardPending,
  loadChannel,
  loadOlder,
  markReadUpTo,
  retry,
  useMessageStore,
} from './store.js'

function Header({ channel, viewer }: { channel: Channel; viewer: SessionUser }) {
  const [handle, setHandle] = useState('')
  const join = useJoinChannel()
  const leave = useLeaveChannel()
  const archive = useArchiveChannel()
  const addMember = useAddChannelMember()
  const mute = useMuteChannel()

  const canAdminister = channel.role === 'owner' || viewer.role === 'admin'

  return (
    <header className="flex flex-wrap items-center gap-2 border-b border-neutral-200 p-3">
      <h1 className="text-sm font-semibold" data-testid="channel-name">
        {channel.dmMembers ? '@' : channel.kind === 'private' ? '🔒' : '#'}{' '}
        {channelLabel(channel, viewer.id)}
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
        {channel.joined && (
          <button
            type="button"
            data-testid="mute-channel"
            data-muted={channel.muted}
            title={channel.muted ? 'Mentions still get through' : 'Silence ordinary messages'}
            onClick={() => mute.mutate({ ref: channel.id, muted: !channel.muted })}
            className="rounded border border-neutral-300 px-2 py-1 text-xs"
          >
            {channel.muted ? 'Unmute' : 'Mute'}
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
  const customEmoji = useCustomEmoji()
  const directory = useDirectory()
  const [threadParentId, setThreadParentId] = useState<string | null>(null)

  const canPost = channel.joined && !channel.archivedAt

  /**
   * Highlighting is decided here rather than sent, because a message event goes to the
   * whole channel and "this mentions you" is not the same answer for everybody in it.
   */
  const mentions = useMemo(() => {
    const people = directory.data ?? []
    return {
      viewerHandle: viewer.handle,
      knownHandles: new Set(people.map((u) => u.handle.toLowerCase())),
      displayFor: (handle: string) =>
        people.find((u) => u.handle.toLowerCase() === handle)?.displayName ?? handle,
    }
  }, [directory.data, viewer.handle])

  // The cold load. Nothing here depends on a socket having connected.
  useEffect(() => {
    if (!state.loaded && !loading) void loadChannel(channel.id)
  }, [channel.id, state.loaded, loading])

  // A thread belongs to the channel it was opened from.
  useEffect(() => setThreadParentId(null), [channel.id])

  /**
   * Looking at a channel is what marks it read, and it is the only thing that does — the
   * counts are derived from that one cursor. Re-run as messages arrive, so a channel you
   * are watching does not accumulate a badge you have plainly already seen.
   */
  const newestSeq = state.loaded ? Math.max(0, ...Object.values(state.messages).map((m) => m.seq)) : 0
  useEffect(() => {
    if (!channel.joined || newestSeq === 0) return
    void markReadUpTo(channel.id)
  }, [channel.id, channel.joined, newestSeq])

  return (
    <div className="flex min-w-0 flex-1">
      <section className="flex min-w-0 flex-1 flex-col">
        <Header channel={channel} viewer={viewer} />

        {!state.loaded && loading ? (
          <p className="p-3 text-sm text-neutral-500">Loading messages…</p>
        ) : (
          <MessageList
            state={state}
            viewer={viewer}
            channelId={channel.id}
            customEmoji={customEmoji}
            mentions={mentions}
            canPost={canPost}
            onLoadOlder={() => void loadOlder(channel.id)}
            onOpenThread={setThreadParentId}
            // Retries reuse the original key, so a send whose response went missing is
            // recognised rather than duplicated.
            onRetry={(clientMsgId) => void retry(channel.id, clientMsgId)}
            onDiscard={(clientMsgId) => discardPending(channel.id, clientMsgId)}
          />
        )}

        <TypingIndicator channelId={channel.id} viewerId={viewer.id} />

        {canPost ? (
          <Composer
            channelId={channel.id}
            channelName={channelLabel(channel, viewer.id)}
            viewer={viewer}
          />
        ) : (
          <p className="border-t border-neutral-200 p-3 text-sm text-neutral-500">
            {channel.archivedAt ? 'This channel is archived.' : 'Join this channel to post in it.'}
          </p>
        )}
      </section>

      {threadParentId && (
        <ThreadPanel
          key={threadParentId}
          channel={channel}
          parentId={threadParentId}
          viewer={viewer}
          customEmoji={customEmoji}
          mentions={mentions}
          onClose={() => setThreadParentId(null)}
        />
      )}
    </div>
  )
}
