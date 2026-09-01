import { reactedBy, type CustomEmoji, type Reaction } from '@scromble/shared'

/** `:name:` is drawn as its image; anything else is already a character. */
export function EmojiGlyph({ emoji, custom }: { emoji: string; custom: Map<string, CustomEmoji> }) {
  const name = /^:([a-z0-9_-]+):$/.exec(emoji)?.[1]
  const found = name ? custom.get(name) : undefined

  if (found) {
    return <img src={found.url} alt={emoji} title={emoji} className="inline-block size-4 align-text-bottom" />
  }
  // A custom emoji that has since been removed falls back to its name, which is still
  // a readable thing to have reacted with.
  return <span>{emoji}</span>
}

/**
 * The reactor list is in the payload, so the tooltip needs no request and works on a
 * cold load — and whether *you* reacted is worked out here rather than sent, because
 * the message event goes to everyone.
 */
export function Reactions({
  reactions,
  viewerId,
  custom,
  onToggle,
  disabled,
}: {
  reactions: Reaction[]
  viewerId: string
  custom: Map<string, CustomEmoji>
  onToggle: (emoji: string) => void
  disabled: boolean
}) {
  if (reactions.length === 0) return null

  return (
    <div data-testid="reactions" className="mt-1 flex flex-wrap gap-1">
      {reactions.map((reaction) => {
        const mine = reactedBy(reaction, viewerId)
        const who = reaction.reactors.map((r) => r.displayName).join(', ')

        return (
          <button
            key={reaction.emoji}
            type="button"
            disabled={disabled}
            data-testid="reaction"
            data-emoji={reaction.emoji}
            data-mine={mine}
            title={`${who} reacted with ${reaction.emoji}`}
            onClick={() => onToggle(reaction.emoji)}
            className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs disabled:opacity-50 ${
              mine ? 'border-blue-400 bg-blue-50' : 'border-neutral-300 hover:bg-neutral-50'
            }`}
          >
            <EmojiGlyph emoji={reaction.emoji} custom={custom} />
            <span data-testid="reaction-count">{reaction.count}</span>
          </button>
        )
      })}
    </div>
  )
}

/** Enough to react with, plus whatever the workspace has added. */
export const QUICK_REACTIONS = ['👍', '🎉', '❤️', '😂', '👀', '🔥']

export function ReactionPicker({
  custom,
  onPick,
}: {
  custom: CustomEmoji[]
  onPick: (emoji: string) => void
}) {
  return (
    <div
      data-testid="reaction-picker"
      className="absolute z-10 mt-1 flex max-w-64 flex-wrap gap-1 rounded border border-neutral-200 bg-white p-2 shadow"
    >
      {QUICK_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          data-testid={`pick-${emoji}`}
          onClick={() => onPick(emoji)}
          className="rounded px-1 text-base hover:bg-neutral-100"
        >
          {emoji}
        </button>
      ))}
      {custom.map((emoji) => (
        <button
          key={emoji.id}
          type="button"
          data-testid={`pick-:${emoji.name}:`}
          title={`:${emoji.name}:`}
          onClick={() => onPick(`:${emoji.name}:`)}
          className="rounded p-1 hover:bg-neutral-100"
        >
          <img src={emoji.url} alt={`:${emoji.name}:`} className="size-4" />
        </button>
      ))}
    </div>
  )
}
