import type { Unfurl as UnfurlData } from '@scromble/shared'

/**
 * Every field here came off a stranger's web page, so every field is rendered as text.
 * The image is the only thing the browser is asked to load, and only after the server
 * refused anything that was not plain http(s).
 */
export function Unfurl({ unfurl }: { unfurl: UnfurlData }) {
  return (
    <a
      href={unfurl.url}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="unfurl"
      className="mt-1 flex max-w-md gap-3 rounded border-l-4 border-neutral-300 bg-neutral-50 p-2 no-underline hover:bg-neutral-100"
    >
      {unfurl.imageUrl && (
        <img
          src={unfurl.imageUrl}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className="size-16 shrink-0 rounded object-cover"
        />
      )}
      <div className="min-w-0">
        {unfurl.siteName && (
          <p className="text-xs text-neutral-500">{unfurl.siteName}</p>
        )}
        {unfurl.title && (
          <p data-testid="unfurl-title" className="truncate text-sm font-medium text-neutral-900">
            {unfurl.title}
          </p>
        )}
        {unfurl.description && (
          <p className="line-clamp-2 text-xs text-neutral-600">{unfurl.description}</p>
        )}
      </div>
    </a>
  )
}
