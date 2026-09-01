import { z } from 'zod'

/**
 * Cloudflare's proxy caps request bodies — 100MB on the free plan — and a pre-signed
 * upload straight to storage would not escape it, because storage is behind the same
 * tunnel. So the cap lives here, well under the ceiling: big enough for a phone video,
 * small enough that the limit is ours and is reported properly rather than arriving as
 * an opaque Cloudflare error page.
 */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
export const MAX_EMOJI_BYTES = 256 * 1024
export const MAX_ATTACHMENTS_PER_MESSAGE = 10

export const attachmentSchema = z.object({
  id: z.string().uuid(),
  filename: z.string(),
  mime: z.string(),
  size: z.number().int().nonnegative(),
  /** Known for images whose header we could read; null for everything else. */
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  /** Signed and expiring — see the API's lib/file-urls.ts for why it is not a route. */
  url: z.string(),
})
export type Attachment = z.infer<typeof attachmentSchema>

export const uploadResponseSchema = z.object({ attachment: attachmentSchema })
export type UploadResponse = z.infer<typeof uploadResponseSchema>

/** What the client may preview inline. Everything else is offered as a download. */
export const isPreviewableImage = (mime: string): boolean =>
  ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'].includes(mime)

export const isPreviewableVideo = (mime: string): boolean =>
  ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'].includes(mime)

export const customEmojiSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  url: z.string(),
  createdByHandle: z.string(),
})
export type CustomEmoji = z.infer<typeof customEmojiSchema>

export const customEmojiListResponseSchema = z.object({ emoji: z.array(customEmojiSchema) })

/**
 * Lowercase, no colons — those are the delimiters when it is written in a message or
 * used as a reaction, so a name containing one could never be referred to.
 */
export const emojiNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(32)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'lowercase letters, digits, dash and underscore only')
