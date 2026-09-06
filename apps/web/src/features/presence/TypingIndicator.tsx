import { useDirectory, usePresenceStore } from './usePresence.js'

/**
 * Reserves its line whether or not anyone is typing. Otherwise the message list jumps a
 * row every time somebody starts, which is at its worst while you are reading.
 */
export function TypingIndicator({
  channelId,
  viewerId,
}: {
  channelId: string
  viewerId: string
}) {
  const typing = usePresenceStore((s) => s.typing[channelId]) ?? []
  const directory = useDirectory()

  const others = typing.filter((id) => id !== viewerId)
  const names = others.map(
    (id) => directory.data?.find((u) => u.id === id)?.displayName ?? 'someone',
  )

  const text =
    names.length === 0
      ? ''
      : names.length === 1
        ? `${names[0]} is typing…`
        : names.length === 2
          ? `${names[0]} and ${names[1]} are typing…`
          : 'several people are typing…'

  return (
    <p data-testid="typing-indicator" className="h-4 px-3 text-xs italic text-neutral-500">
      {text}
    </p>
  )
}
