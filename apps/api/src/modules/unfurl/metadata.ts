import type { FetchedPage } from './fetch.js'

export type PageMetadata = {
  title: string | null
  description: string | null
  imageUrl: string | null
  siteName: string | null
}

const decodeEntities = (text: string): string =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&#x2F;/gi, '/')
    .replace(/&nbsp;/g, ' ')
    // Ampersand last, so &amp;lt; does not become a tag.
    .replace(/&amp;/g, '&')

const clean = (value: string | null, max = 300): string | null => {
  if (value === null) return null
  const text = decodeEntities(value).replace(/\s+/g, ' ').trim()
  return text.length === 0 ? null : text.slice(0, max)
}

/**
 * Extraction, not parsing: four values are pulled out of the head and everything else
 * is ignored. There is no DOM here and there never needs to be — what comes back is
 * rendered as text by the client, never as markup, so a malformed page is a bad preview
 * rather than a vulnerability.
 */
function metaContent(html: string, attribute: string, value: string): string | null {
  // Either attribute order, single or double quotes.
  const pattern = new RegExp(
    `<meta[^>]+${attribute}\\s*=\\s*["']${value}["'][^>]*>|<meta[^>]*content\\s*=\\s*["'][^"']*["'][^>]+${attribute}\\s*=\\s*["']${value}["'][^>]*>`,
    'i',
  )
  const tag = pattern.exec(html)?.[0]
  if (!tag) return null
  return /content\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? null
}

export function extractMetadata(page: FetchedPage): PageMetadata {
  // Only the head matters, and stopping there keeps a huge body out of the regexes.
  const head = page.body.slice(0, 64 * 1024)

  const title =
    clean(metaContent(head, 'property', 'og:title')) ??
    clean(metaContent(head, 'name', 'twitter:title')) ??
    clean(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? null)

  const description =
    clean(metaContent(head, 'property', 'og:description')) ??
    clean(metaContent(head, 'name', 'twitter:description')) ??
    clean(metaContent(head, 'name', 'description'))

  const rawImage =
    metaContent(head, 'property', 'og:image') ?? metaContent(head, 'name', 'twitter:image')

  let imageUrl: string | null = null
  if (rawImage) {
    try {
      const resolved = new URL(decodeEntities(rawImage).trim(), page.url)
      // A preview image is fetched by the viewer's browser, so anything that is not
      // plain http(s) — javascript:, data:, file: — has no business being handed over.
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
        imageUrl = resolved.toString().slice(0, 2000)
      }
    } catch {
      imageUrl = null
    }
  }

  return {
    title,
    description: description === null ? null : description.slice(0, 500),
    imageUrl,
    siteName: clean(metaContent(head, 'property', 'og:site_name'), 100),
  }
}

/**
 * The first http(s) link in a message, which is the one that gets unfurled. Markdown
 * link syntax is handled by the plain URL inside it matching too.
 */
export function firstLinkIn(body: string): string | null {
  const match = /https?:\/\/[^\s<>()[\]"']+/i.exec(body)
  if (!match) return null

  // Trailing punctuation is almost always sentence punctuation, not part of the link.
  const url = match[0].replace(/[.,;:!?]+$/, '')
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null
  } catch {
    return null
  }
}
