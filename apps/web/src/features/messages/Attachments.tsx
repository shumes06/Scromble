import { isPreviewableImage, isPreviewableVideo, type Attachment } from '@scromble/shared'

const humanSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * The dimensions come back with the attachment so the space is reserved before the
 * image arrives. Without that every image that loads shoves the conversation down the
 * page, which is at its worst exactly when you are reading.
 */
function Preview({ attachment }: { attachment: Attachment }) {
  const ratio =
    attachment.width && attachment.height ? `${attachment.width} / ${attachment.height}` : undefined

  if (isPreviewableImage(attachment.mime)) {
    return (
      <a href={attachment.url} target="_blank" rel="noopener noreferrer">
        <img
          src={attachment.url}
          alt={attachment.filename}
          loading="lazy"
          style={{ aspectRatio: ratio }}
          className="max-h-80 max-w-sm rounded border border-neutral-200 object-contain"
        />
      </a>
    )
  }

  return (
    <video
      src={attachment.url}
      controls
      preload="metadata"
      style={{ aspectRatio: ratio }}
      className="max-h-80 max-w-sm rounded border border-neutral-200"
    />
  )
}

export function Attachments({ attachments }: { attachments: Attachment[] }) {
  if (attachments.length === 0) return null

  return (
    <div data-testid="attachments" className="mt-1 flex flex-col gap-1">
      {attachments.map((attachment) => {
        const previewable =
          isPreviewableImage(attachment.mime) || isPreviewableVideo(attachment.mime)

        return (
          <div key={attachment.id} data-testid="attachment" data-mime={attachment.mime}>
            {previewable ? (
              <Preview attachment={attachment} />
            ) : (
              // Anything the server could not positively identify is offered as a file,
              // never rendered — see the API's uploads/mime.ts.
              <a
                href={attachment.url}
                download={attachment.filename}
                className="inline-flex items-center gap-2 rounded border border-neutral-200 px-2 py-1 text-sm hover:bg-neutral-50"
              >
                <span aria-hidden>📎</span>
                <span className="underline">{attachment.filename}</span>
                <span className="text-xs text-neutral-500">{humanSize(attachment.size)}</span>
              </a>
            )}
          </div>
        )
      })}
    </div>
  )
}
