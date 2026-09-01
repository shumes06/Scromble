import { z } from 'zod'

/**
 * A link preview. Every field is nullable because a page may offer none of them, and a
 * preview with only a URL is still worth showing.
 *
 * All of it is rendered as text by the client — never as markup — so a hostile page can
 * make an ugly preview and nothing more.
 */
export const unfurlSchema = z.object({
  url: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  imageUrl: z.string().nullable(),
  siteName: z.string().nullable(),
})
export type Unfurl = z.infer<typeof unfurlSchema>
