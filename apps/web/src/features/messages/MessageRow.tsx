import { useState } from 'react'
import type { CustomEmoji, SessionUser } from '@scromble/shared'
import type { MentionContext } from './MarkdownBody.js'
import * as api from '../../lib/api.js'
import { Attachments } from './Attachments.js'
import { MarkdownBody } from './MarkdownBody.js'
import { ReactionPicker, Reactions } from './Reactions.js'
import { Unfurl } from './Unfurl.js'
import { react } from './store.js'
import type { Rendered } from './reducers.js'

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/**
 * One message, wherever it appears — the channel, a thread, or an echoed reply. Using
 * the same component in all three is what keeps a reaction or an attachment from
 * looking different depending on where you are reading it.
 */
export function MessageRow({
  item,
  viewer,
  channelId,
  customEmoji,
  mentions,
  canPost,
  onOpenThread,
  onRetry,
  onDiscard,
}: {
  item: Rendered
  viewer: SessionUser
  channelId: string
  customEmoji: { list: CustomEmoji[]; byName: Map<string, CustomEmoji> }
  mentions: MentionContext
  canPost: boolean
  onOpenThread?: (parentId: string) => void
  onRetry: (clientMsgId: string) => void
  onDiscard: (clientMsgId: string) => void
}) {
  const [picking, setPicking] = useState(false)

  if (item.kind === 'pending') {
    const { clientMsgId, body, failed, attachments } = item.message
    return (
      <li data-testid="message" data-pending="true" className="px-3 py-1 text-sm">
        <span className="font-medium">{item.message.authorDisplayName}</span>{' '}
        <span className={failed ? 'text-red-600' : 'text-neutral-400'}>{body}</span>{' '}
        {failed ? (
          <span className="text-xs">
            <button type="button" className="underline" onClick={() => onRetry(clientMsgId)}>
              retry
            </button>{' '}
            <button type="button" className="underline" onClick={() => onDiscard(clientMsgId)}>
              discard
            </button>
          </span>
        ) : (
          <span className="text-xs text-neutral-400">sending…</span>
        )}
        <Attachments attachments={attachments} />
      </li>
    )
  }

  const { message } = item
  const mine = message.authorId === viewer.id

  return (
    <li
      data-testid="message"
      data-seq={message.seq}
      data-message-id={message.id}
      className="group relative px-3 py-1 text-sm"
    >
      <span className="font-medium">{message.authorDisplayName}</span>{' '}
      <span className="text-xs text-neutral-400">{time(message.createdAt)}</span>
      {message.parentId && message.alsoSendToChannel && (
        <span className="ml-1 text-xs text-neutral-400">(in a thread)</span>
      )}

      {message.deletedAt ? (
        <p className="italic text-neutral-400">message deleted</p>
      ) : (
        <>
          {message.body && (
            <div data-testid="message-body">
              <MarkdownBody source={message.body} mentions={mentions} />
            </div>
          )}
          {message.editedAt && <span className="text-xs text-neutral-400"> (edited)</span>}

          <Attachments attachments={message.attachments} />
          {message.unfurl && <Unfurl unfurl={message.unfurl} />}

          <Reactions
            reactions={message.reactions}
            viewerId={viewer.id}
            custom={customEmoji.byName}
            disabled={!canPost}
            onToggle={(emoji) => void react(channelId, message.id, emoji)}
          />

          {/* A reply count is the only thing that opens a thread from the channel. */}
          {onOpenThread && message.replyCount > 0 && (
            <button
              type="button"
              data-testid="open-thread"
              onClick={() => onOpenThread(message.id)}
              className="mt-1 text-xs text-blue-600 underline"
            >
              {message.replyCount} {message.replyCount === 1 ? 'reply' : 'replies'}
            </button>
          )}

          <span className="absolute right-2 top-1 hidden gap-2 text-xs group-hover:flex">
            {canPost && (
              <button
                type="button"
                data-testid="add-reaction"
                onClick={() => setPicking((open) => !open)}
                className="rounded border border-neutral-300 bg-white px-1"
              >
                🙂+
              </button>
            )}
            {canPost && onOpenThread && (
              <button
                type="button"
                data-testid="reply-in-thread"
                onClick={() => onOpenThread(message.id)}
                className="rounded border border-neutral-300 bg-white px-1"
              >
                Reply
              </button>
            )}
            {mine && (
              <>
                <button
                  type="button"
                  className="underline"
                  onClick={() => {
                    const next = window.prompt('Edit message', message.body ?? '')
                    if (next && next.trim()) void api.editMessage(message.id, next.trim())
                  }}
                >
                  edit
                </button>
                <button
                  type="button"
                  className="underline"
                  onClick={() => void api.deleteMessage(message.id)}
                >
                  delete
                </button>
              </>
            )}
          </span>

          {picking && (
            <ReactionPicker
              custom={customEmoji.list}
              onPick={(emoji) => {
                setPicking(false)
                void react(channelId, message.id, emoji)
              }}
            />
          )}
        </>
      )}
    </li>
  )
}
