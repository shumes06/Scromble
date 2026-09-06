import { useEffect, useRef } from 'react'
import type { CustomEmoji, SessionUser } from '@scromble/shared'
import type { MentionContext } from './MarkdownBody.js'
import { MessageRow } from './MessageRow.js'
import { renderable, type ChannelState } from './reducers.js'

export function MessageList({
  state,
  viewer,
  channelId,
  customEmoji,
  mentions,
  canPost,
  onLoadOlder,
  onOpenThread,
  onRetry,
  onDiscard,
}: {
  state: ChannelState
  viewer: SessionUser
  channelId: string
  customEmoji: { list: CustomEmoji[]; byName: Map<string, CustomEmoji> }
  mentions: MentionContext
  canPost: boolean
  onLoadOlder: () => void
  onOpenThread: (parentId: string) => void
  onRetry: (clientMsgId: string) => void
  onDiscard: (clientMsgId: string) => void
}) {
  const items = renderable(state)
  const bottom = useRef<HTMLDivElement>(null)
  const count = items.length

  // Follow the conversation. A real "only if already at the bottom" check is Phase 9's
  // polish; jumping to the newest message is the behaviour that matters first.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [count])

  return (
    <div className="flex-1 overflow-y-auto">
      {state.hasMore && (
        <button
          type="button"
          onClick={onLoadOlder}
          data-testid="load-older"
          className="m-3 rounded border border-neutral-300 px-2 py-1 text-xs"
        >
          Load older messages
        </button>
      )}
      <ul data-testid="messages">
        {items.map((item) => (
          <MessageRow
            key={item.key}
            item={item}
            viewer={viewer}
            channelId={channelId}
            customEmoji={customEmoji}
            mentions={mentions}
            canPost={canPost}
            onOpenThread={onOpenThread}
            onRetry={onRetry}
            onDiscard={onDiscard}
          />
        ))}
      </ul>
      <div ref={bottom} />
    </div>
  )
}
