import { useEffect, useRef } from 'react'
import type { SessionUser } from '@scromble/shared'
import { renderable, type ChannelState, type Rendered } from './reducers.js'

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function Row({
  item,
  viewer,
  onEdit,
  onDelete,
  onRetry,
  onDiscard,
}: {
  item: Rendered
  viewer: SessionUser
  onEdit: (id: string, body: string) => void
  onDelete: (id: string) => void
  onRetry: (clientMsgId: string) => void
  onDiscard: (clientMsgId: string) => void
}) {
  if (item.kind === 'pending') {
    const { clientMsgId, body, failed } = item.message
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
      </li>
    )
  }

  const { message } = item
  const mine = message.authorId === viewer.id

  return (
    <li data-testid="message" data-seq={message.seq} className="group px-3 py-1 text-sm">
      <span className="font-medium">{message.authorDisplayName}</span>{' '}
      <span className="text-xs text-neutral-400">{time(message.createdAt)}</span>{' '}
      {message.deletedAt ? (
        <span className="italic text-neutral-400">message deleted</span>
      ) : (
        <>
          <span data-testid="message-body">{message.body}</span>
          {message.editedAt && <span className="text-xs text-neutral-400"> (edited)</span>}
          {mine && (
            <span className="ml-2 hidden text-xs group-hover:inline">
              <button
                type="button"
                className="underline"
                onClick={() => {
                  const next = window.prompt('Edit message', message.body ?? '')
                  if (next && next.trim()) onEdit(message.id, next.trim())
                }}
              >
                edit
              </button>{' '}
              <button type="button" className="underline" onClick={() => onDelete(message.id)}>
                delete
              </button>
            </span>
          )}
        </>
      )}
    </li>
  )
}

export function MessageList({
  state,
  viewer,
  onLoadOlder,
  ...handlers
}: {
  state: ChannelState
  viewer: SessionUser
  onLoadOlder: () => void
  onEdit: (id: string, body: string) => void
  onDelete: (id: string) => void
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
          <Row key={item.key} item={item} viewer={viewer} {...handlers} />
        ))}
      </ul>
      <div ref={bottom} />
    </div>
  )
}
