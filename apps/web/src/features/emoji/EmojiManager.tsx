import { useRef, useState } from 'react'
import { ApiError } from '../../lib/api.js'
import { useCustomEmoji, useUploadCustomEmoji } from './useCustomEmoji.js'

/** Anyone may add one: it is a fifty-person group, not a brand. */
export function EmojiManager() {
  const [name, setName] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const { list } = useCustomEmoji()
  const upload = useUploadCustomEmoji()

  const message =
    upload.error instanceof ApiError ? upload.error.message : upload.error ? 'Upload failed' : null

  return (
    <div className="flex flex-col gap-2">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          const file = fileInput.current?.files?.[0]
          if (!file || !name.trim()) return
          upload.mutate(
            { name: name.trim().toLowerCase(), file },
            {
              onSuccess: () => {
                setName('')
                if (fileInput.current) fileInput.current.value = ''
              },
            },
          )
        }}
      >
        <input
          aria-label="Emoji name"
          placeholder="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-32 rounded border border-neutral-300 px-2 py-1 text-sm"
        />
        <input
          ref={fileInput}
          type="file"
          aria-label="Emoji image"
          accept="image/png,image/gif,image/webp"
          className="text-xs"
        />
        <button
          type="submit"
          disabled={upload.isPending}
          className="rounded bg-neutral-900 px-2 py-1 text-xs text-white disabled:opacity-50"
        >
          Add emoji
        </button>
      </form>

      {message && (
        <p role="alert" data-testid="emoji-error" className="text-xs text-red-600">
          {message}
        </p>
      )}

      <ul data-testid="emoji-list" className="flex flex-wrap gap-2">
        {list.map((emoji) => (
          <li key={emoji.id} title={`:${emoji.name}:`} className="flex items-center gap-1 text-xs">
            <img src={emoji.url} alt={`:${emoji.name}:`} className="size-5" />
            <span className="text-neutral-500">:{emoji.name}:</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
