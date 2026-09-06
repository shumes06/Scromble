import { useEffect } from 'react'
import type { Channel, CustomEmoji, SessionUser } from '@scromble/shared'
import type { MentionContext } from './MarkdownBody.js'
import { Composer } from './Composer.js'
import { MessageRow } from './MessageRow.js'
import { emptyChannel, threadReplies } from './reducers.js'
import { discardPending, loadThread, retry, useMessageStore } from './store.js'

/**
 * A thread is a filter over the channel's own store, not a second copy of it. The
 * replies arrive in the same backfill as everything else, so a thread left open while
 * the socket was down catches up for exactly the same reason the channel does.
 */
export function ThreadPanel({
  channel,
  parentId,
  viewer,
  customEmoji,
  mentions,
  onClose,
}: {
  channel: Channel
  parentId: string
  viewer: SessionUser
  customEmoji: { list: CustomEmoji[]; byName: Map<string, CustomEmoji> }
  mentions: MentionContext
  onClose: () => void
}) {
  const state = useMessageStore((s) => s.channels[channel.id]) ?? emptyChannel()
  const parent = state.messages[parentId]
  const replies = threadReplies(state, parentId)
  const canPost = channel.joined && !channel.archivedAt

  // The channel page holds only the messages it shows, so the replies have to be
  // fetched the first time a thread is opened. After that the socket keeps it current.
  useEffect(() => {
    void loadThread(channel.id, parentId)
  }, [channel.id, parentId])

  return (
    <aside
      data-testid="thread-panel"
      className="flex w-96 shrink-0 flex-col border-l border-neutral-200"
    >
      <header className="flex items-center justify-between border-b border-neutral-200 p-3">
        <h2 className="text-sm font-semibold">Thread</h2>
        <button
          type="button"
          data-testid="close-thread"
          onClick={onClose}
          className="rounded border border-neutral-300 px-2 py-1 text-xs"
        >
          Close
        </button>
      </header>

      <div className="flex-1 overflow-y-auto">
        <ul data-testid="thread-parent" className="border-b border-neutral-200 pb-2">
          {parent && (
            <MessageRow
              item={{ kind: 'sent', key: parent.id, message: parent }}
              viewer={viewer}
              channelId={channel.id}
              customEmoji={customEmoji}
              mentions={mentions}
              canPost={canPost}
              onRetry={(id) => void retry(channel.id, id)}
              onDiscard={(id) => discardPending(channel.id, id)}
            />
          )}
        </ul>

        <ul data-testid="thread-replies">
          {replies.map((item) => (
            <MessageRow
              key={item.key}
              item={item}
              viewer={viewer}
              channelId={channel.id}
              customEmoji={customEmoji}
              mentions={mentions}
              canPost={canPost}
              onRetry={(id) => void retry(channel.id, id)}
              onDiscard={(id) => discardPending(channel.id, id)}
            />
          ))}
        </ul>
      </div>

      {canPost ? (
        <Composer
          channelId={channel.id}
          channelName={channel.name}
          viewer={viewer}
          parentId={parentId}
          autoFocus
        />
      ) : (
        <p className="border-t border-neutral-200 p-3 text-sm text-neutral-500">
          {channel.archivedAt ? 'This channel is archived.' : 'Join this channel to reply.'}
        </p>
      )}
    </aside>
  )
}
