import { useRef, useState } from 'react'
import { MAX_ATTACHMENTS_PER_MESSAGE, type Attachment, type SessionUser } from '@scromble/shared'
import { ApiError, uploadAttachment } from '../../lib/api.js'
import { createTypingSignal } from '../presence/usePresence.js'
import { send } from './store.js'

/**
 * Uploads run as the file is chosen, not as the message is sent.
 *
 * By the time the send happens the attachment already exists and has an id, so the
 * optimistic copy on screen shows the real image immediately and the send itself stays
 * the same small, idempotent request it was in Phase 3.
 */
export function Composer({
  channelId,
  channelName,
  viewer,
  parentId,
  autoFocus,
}: {
  channelId: string
  channelName: string
  viewer: SessionUser
  parentId?: string
  autoFocus?: boolean
}) {
  const [body, setBody] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [alsoSend, setAlsoSend] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // Per composer, so the rate limit is not shared with another channel's.
  const signalTyping = useRef(createTypingSignal(channelId))

  const inThread = parentId !== undefined
  const canSend = (body.trim().length > 0 || attachments.length > 0) && !uploading

  async function attach(files: FileList): Promise<void> {
    setError(null)
    setUploading(true)
    try {
      const room = MAX_ATTACHMENTS_PER_MESSAGE - attachments.length
      for (const file of [...files].slice(0, room)) {
        const attachment = await uploadAttachment(file)
        setAttachments((prev) => [...prev, attachment])
      }
    } catch (err) {
      // The size cap in particular has to say so plainly — an opaque failure here reads
      // as the app being broken.
      setError(err instanceof ApiError ? err.message : 'That file could not be uploaded')
    } finally {
      setUploading(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  return (
    <form
      className="flex flex-col gap-2 border-t border-neutral-200 p-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (!canSend) return
        const text = body.trim()
        const files = attachments
        // Cleared before the request: the optimistic copy is already in the list, so an
        // empty box is the truthful state even before the server has answered.
        setBody('')
        setAttachments([])
        setAlsoSend(false)
        void send(channelId, text, viewer, {
          attachments: files,
          ...(parentId ? { parentId } : {}),
          ...(alsoSend ? { alsoSendToChannel: true } : {}),
        })
      }}
    >
      {attachments.length > 0 && (
        <ul data-testid="pending-attachments" className="flex flex-wrap gap-2">
          {attachments.map((attachment) => (
            <li
              key={attachment.id}
              className="flex items-center gap-1 rounded border border-neutral-200 px-2 py-1 text-xs"
            >
              <span className="max-w-40 truncate">{attachment.filename}</span>
              <button
                type="button"
                aria-label={`Remove ${attachment.filename}`}
                onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== attachment.id))}
                className="text-neutral-500 hover:text-neutral-900"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-2">
        <input
          aria-label={inThread ? 'Reply' : 'Message'}
          data-testid={inThread ? 'thread-composer' : 'composer'}
          autoFocus={autoFocus}
          placeholder={inThread ? 'Reply in thread' : `Message #${channelName}`}
          value={body}
          onChange={(e) => {
            setBody(e.target.value)
            // Rate-limited inside; typing expires on its own, so there is no stop to send.
            if (e.target.value.length > 0) signalTyping.current()
          }}
          className="flex-1 rounded border border-neutral-300 px-2 py-1.5 text-sm"
        />

        <input
          ref={fileInput}
          type="file"
          multiple
          aria-label="Attach files"
          data-testid={inThread ? 'thread-file-input' : 'file-input'}
          onChange={(e) => e.target.files && void attach(e.target.files)}
          className="hidden"
        />
        <button
          type="button"
          aria-label="Attach a file"
          onClick={() => fileInput.current?.click()}
          disabled={uploading}
          className="rounded border border-neutral-300 px-2 py-1.5 text-sm disabled:opacity-50"
        >
          {uploading ? '…' : '📎'}
        </button>

        <button
          type="submit"
          disabled={!canSend}
          className="rounded bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
        >
          Send
        </button>
      </div>

      {inThread && (
        <label className="flex items-center gap-1 text-xs text-neutral-600">
          <input
            type="checkbox"
            data-testid="also-send-to-channel"
            checked={alsoSend}
            onChange={(e) => setAlsoSend(e.target.checked)}
          />
          Also send to the channel
        </label>
      )}

      {error && (
        <p role="alert" data-testid="upload-error" className="text-xs text-red-600">
          {error}
        </p>
      )}
    </form>
  )
}
